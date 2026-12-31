//! Kalantra Studio sign-in for the whole desktop app (docs/studio/PAGE_AUDIT.md, F1).
//!
//! The Home and Settings pages queue requests (`kalantra_ui_egui::studio`); a worker thread runs
//! them against backend-ts (`KALANTRA_STUDIO_URL`), off the UI thread. The session is kept in the
//! OS credential store (Windows Credential Manager, macOS Keychain; elsewhere for this run only)
//! and shared with Tantra's panel, which gets it before its page loads and on every change, and
//! tells the app when it signs in or out itself: one sign-in for the editor and the panel.
//!
//! The session is the JSON Tantra's panel keeps (`apps/tantra-kalantra/src/backend.ts`, `Stored`):
//! `{ token, sessionId, expiresAt, user: { id, name, email } }`.

use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::time::Duration;

use kalantra_ui_egui::studio::{StudioAccount, StudioJob, StudioJobState, StudioRequest, StudioResponse, StudioState};
use serde_json::{Value, json};

/// Recorded with the session on the backend.
const DEVICE: &str = "kalantra-desktop";
/// The credential store entry: one per backend address.
const VAULT_SERVICE: &str = "Kalantra Studio";

/// A Kalantra Studio session, as the panel keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Session {
    pub token: String,
    pub session_id: String,
    pub expires_at: String,
    pub user_id: String,
    pub name: String,
    pub email: String,
}

impl Session {
    pub fn from_json(text: &str) -> Option<Self> {
        let v: Value = serde_json::from_str(text).ok()?;
        let user = v.get("user")?;
        Some(Self {
            token: v.get("token")?.as_str()?.to_string(),
            session_id: v.get("sessionId")?.as_str()?.to_string(),
            expires_at: v.get("expiresAt").and_then(Value::as_str).unwrap_or_default().to_string(),
            user_id: user.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
            name: user.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
            email: user.get("email").and_then(Value::as_str).unwrap_or_default().to_string(),
        })
    }

    pub fn to_json(&self) -> String {
        json!({
            "token": self.token,
            "sessionId": self.session_id,
            "expiresAt": self.expires_at,
            "user": {"id": self.user_id, "name": self.name, "email": self.email},
        })
        .to_string()
    }

    /// From the backend's sign-in or sign-up answer.
    fn from_answer(answer: &Value) -> Option<Self> {
        let user = answer.get("user")?;
        Some(Self {
            token: answer.get("access_token")?.as_str()?.to_string(),
            session_id: answer.get("session_id")?.as_str()?.to_string(),
            expires_at: answer.get("expires_at").and_then(Value::as_str).unwrap_or_default().to_string(),
            user_id: user.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
            name: user.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
            email: user.get("email").and_then(Value::as_str).unwrap_or_default().to_string(),
        })
    }

    fn with_user(mut self, user: &Value) -> Self {
        if let Some(name) = user.get("name").and_then(Value::as_str) {
            self.name = name.to_string();
        }
        if let Some(email) = user.get("email").and_then(Value::as_str) {
            self.email = email.to_string();
        }
        self
    }
}

/// Where the session is kept between runs.
pub trait Vault: Send {
    fn load(&self) -> Option<String>;
    fn save(&self, session: &str);
    fn clear(&self);
}

/// The OS credential store; without one (or if it refuses), the session lasts for this run.
pub struct OsVault {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    entry: Option<keyring::Entry>,
}

impl OsVault {
    pub fn new(url: &str) -> Self {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            let entry = keyring::Entry::new(VAULT_SERVICE, url).map_err(|e| log::warn!("Kalantra Studio: no credential store: {e}")).ok();
            Self { entry }
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            let _ = (url, VAULT_SERVICE);
            Self {}
        }
    }
}

impl Vault for OsVault {
    fn load(&self) -> Option<String> {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        if let Some(entry) = &self.entry {
            return entry.get_password().ok();
        }
        None
    }

    fn save(&self, session: &str) {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        if let Some(entry) = &self.entry
            && let Err(e) = entry.set_password(session)
        {
            log::warn!("Kalantra Studio: could not keep the session in the credential store: {e}");
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let _ = session;
    }

    fn clear(&self) {
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        if let Some(entry) = &self.entry {
            let _ = entry.delete_credential();
        }
    }
}

enum Job {
    /// A saved session: does the backend still take it?
    Check(Session),
    SignIn {
        email: String,
        password: String,
    },
    SignUp {
        name: String,
        email: String,
        password: String,
    },
    SignOut(Session),
    Delete {
        session: Session,
        password: String,
    },
}

enum Done {
    SignedIn(Session),
    SignedOut,
    /// The saved session could not be used (refused, or the backend could not be reached): signed
    /// out with this reason, as the panel does.
    Dropped(String),
    /// The request failed; nothing changed.
    Failed(String),
}

/// Runs the pages' requests against the backend and keeps the session; one per app.
pub struct StudioHost {
    url: String,
    jobs: Sender<Job>,
    done: Receiver<Done>,
    session: Option<Session>,
    vault: Box<dyn Vault>,
    waiting: bool,
    agent: ureq::Agent,
    /// Generations report here, each from its own thread.
    gen_tx: Sender<GenUpdate>,
    gen_rx: Receiver<GenUpdate>,
    next_job: u64,
    /// Where generated files are written before they are imported.
    generated: PathBuf,
    /// Jobs waiting for Tantra's panel to send the project snapshot, by ticket.
    snapshot_waiters: std::collections::HashMap<u64, Sender<Result<(), String>>>,
    next_ticket: u64,
}

/// The open editor project, for linking it to a backend project.
#[derive(Clone, Debug)]
pub struct ProjectRef {
    /// `kalantra:<path or name>`, as Tantra's panel names it (tantra-editor-kalantra, `kalantraProjectId`).
    pub editor_id: String,
    pub name: String,
    /// The link saved in the project file for this backend (F2).
    pub saved_link: Option<String>,
}

impl ProjectRef {
    pub fn new(name: &str, path: Option<&str>, saved_link: Option<String>) -> Self {
        let key: String = path.unwrap_or(name).chars().take(110).collect();
        Self { editor_id: format!("kalantra:{key}"), name: name.to_string(), saved_link }
    }
}

/// What the app does after a frame's pump: give the panel a session, save the project's link,
/// import generated files.
#[derive(Debug, Default)]
pub struct StudioEvents {
    /// `Some(None)`: the panel signs out.
    pub panel_session: Option<Option<String>>,
    /// The backend project the open project was linked to (`kalantra.studio.setLink`).
    pub save_link: Option<String>,
    pub imports: Vec<GeneratedFiles>,
    /// Ask Tantra's panel to send the project snapshot (ticket, backend project id), then answer
    /// with `snapshot_answer`.
    pub snapshot_requests: Vec<(u64, String)>,
}

#[derive(Debug, Clone)]
pub struct GeneratedFiles {
    pub job: u64,
    pub paths: Vec<PathBuf>,
    /// Place them at the playhead.
    pub insert: bool,
}

enum GenUpdate {
    Linked(String),
    /// A page's `Call` or `Upload` was answered.
    Response {
        tag: String,
        result: Result<Value, String>,
    },
    /// The media engine reads the project from its snapshot: the job waits until it is sent.
    NeedSnapshot {
        project_id: String,
        reply: Sender<Result<(), String>>,
    },
    State {
        job: u64,
        state: StudioJobState,
        cost_usd: Option<f64>,
    },
    Files(GeneratedFiles),
}

impl StudioHost {
    /// With `KALANTRA_STUDIO_URL` set (backend-ts, e.g. `http://127.0.0.1:8788`). Generated files go
    /// under `data_dir`.
    pub fn from_env(data_dir: Option<PathBuf>) -> Option<Self> {
        let url = std::env::var("KALANTRA_STUDIO_URL").ok()?.trim().trim_end_matches('/').to_string();
        if url.is_empty() {
            return None;
        }
        let vault = OsVault::new(&url);
        let generated = data_dir.unwrap_or_else(std::env::temp_dir).join("studio").join("generated");
        Some(Self::new(url, Box::new(vault), generated))
    }

    pub fn new(url: String, vault: Box<dyn Vault>, generated: PathBuf) -> Self {
        let (jobs, inbox) = channel::<Job>();
        let (outbox, done) = channel::<Done>();
        let base = url.clone();
        std::thread::Builder::new()
            .name("kalantra-studio".into())
            .spawn(move || {
                let agent = agent();
                for job in inbox {
                    if outbox.send(run(&agent, &base, job)).is_err() {
                        break;
                    }
                }
            })
            .expect("the Kalantra Studio thread starts");
        let (gen_tx, gen_rx) = channel();
        let mut host = Self {
            url,
            jobs,
            done,
            session: None,
            vault,
            waiting: false,
            agent: agent(),
            gen_tx,
            gen_rx,
            next_job: 0,
            generated,
            snapshot_waiters: Default::default(),
            next_ticket: 0,
        };
        if let Some(saved) = host.vault.load().as_deref().and_then(Session::from_json) {
            host.session = Some(saved.clone());
            host.send(Job::Check(saved));
        }
        host
    }

    /// A request is on its way (the app keeps drawing until it is answered).
    pub fn waiting(&self) -> bool {
        self.waiting
    }

    /// What Tantra's panel is given before its page loads: the address and the saved session.
    pub fn panel_setup(&self) -> Value {
        json!({"url": self.url, "session": self.session.as_ref().map(Session::to_json)})
    }

    /// The account the pages start with.
    pub fn start(&self, account: &mut StudioAccount) {
        account.configured = true;
        account.base_url = self.url.clone();
        account.state = if self.waiting { StudioState::Busy } else { StudioState::SignedOut };
    }

    fn send(&mut self, job: Job) {
        if self.jobs.send(job).is_ok() {
            self.waiting = true;
        }
    }

    /// The base address, for the project link kept per backend.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Each frame: the pages' requests go out, answers come back. `project` is the open project
    /// (needed only when a generation was asked).
    pub fn pump(&mut self, account: &mut StudioAccount, project: Option<&ProjectRef>) -> StudioEvents {
        let mut events = StudioEvents::default();
        for request in std::mem::take(&mut account.requests) {
            let job = match request {
                StudioRequest::Call { tag, method, path, body } => {
                    self.start_page_request(
                        account,
                        project,
                        tag,
                        move |agent, base, token, project_id| {
                            let path = match project_id {
                                Some(id) => path.replace("{project}", id),
                                None => path,
                            };
                            let (status, answer) = call(agent, &method, &format!("{base}{path}"), Some(token), body)?;
                            if (200..300).contains(&status) { Ok(answer) } else { Err(reason(status, &answer)) }
                        },
                        None,
                    );
                    continue;
                }
                StudioRequest::Upload { tag, file, tags, fingerprint } => {
                    self.start_page_request(
                        account,
                        project,
                        tag,
                        move |agent, base, token, project_id| {
                            let project_id = project_id.ok_or_else(|| "Open a project first".to_string())?;
                            upload(agent, base, token, project_id, &file, &tags, fingerprint.as_deref())
                        },
                        Some(()),
                    );
                    continue;
                }
                StudioRequest::SendFile { tag, file, path } => {
                    self.start_page_request(
                        account,
                        project,
                        tag,
                        move |agent, base, token, project_id| {
                            let path = match project_id {
                                Some(id) => path.replace("{project}", id),
                                None => path,
                            };
                            send_file(agent, &format!("{base}{path}"), token, &file)
                        },
                        None,
                    );
                    continue;
                }
                StudioRequest::Download { tag, path, dest } => {
                    self.start_page_request(
                        account,
                        project,
                        tag,
                        move |agent, base, token, project_id| {
                            let path = match project_id {
                                Some(id) => path.replace("{project}", id),
                                None => path,
                            };
                            download(agent, &format!("{base}{path}"), token, &dest)
                        },
                        None,
                    );
                    continue;
                }
                StudioRequest::Generate { kind, params, label, insert } => {
                    self.next_job += 1;
                    let id = self.next_job;
                    let state = match (&self.session, project) {
                        (None, _) => StudioJobState::Failed("Sign in to Kalantra Studio first (Settings or the Tantra panel)".into()),
                        (_, None) => StudioJobState::Failed("Open a project first".into()),
                        (Some(session), Some(project)) => {
                            self.start_generation(id, session.clone(), project.clone(), kind, params, insert);
                            StudioJobState::Sending
                        }
                    };
                    account.jobs.push(StudioJob { id, label, state, cost_usd: None });
                    continue;
                }
                StudioRequest::SignIn { email, password } => Job::SignIn { email, password },
                StudioRequest::SignUp { name, email, password } => Job::SignUp { name, email, password },
                StudioRequest::SignOut => match self.session.clone() {
                    Some(session) => Job::SignOut(session),
                    None => continue,
                },
                StudioRequest::DeleteAccount { password } => match self.session.clone() {
                    Some(session) => Job::Delete { session, password },
                    None => continue,
                },
            };
            self.send(job);
        }
        if self.waiting {
            account.state = StudioState::Busy;
        }
        match self.done.try_recv() {
            Ok(done) => {
                self.waiting = false;
                events.panel_session = self.finish(done, account);
            }
            Err(TryRecvError::Empty) => {}
            Err(TryRecvError::Disconnected) => {
                self.waiting = false;
                account.state = StudioState::Failed("Kalantra Studio sign-in stopped working; restart the app".into());
            }
        }
        while let Ok(update) = self.gen_rx.try_recv() {
            match update {
                GenUpdate::Linked(id) => events.save_link = Some(id),
                GenUpdate::Response { tag, result } => {
                    account.responses.insert(
                        tag,
                        match result {
                            Ok(v) => StudioResponse::Ok(v),
                            Err(m) => StudioResponse::Failed(m),
                        },
                    );
                }
                GenUpdate::NeedSnapshot { project_id, reply } => {
                    self.next_ticket += 1;
                    self.snapshot_waiters.insert(self.next_ticket, reply);
                    events.snapshot_requests.push((self.next_ticket, project_id));
                }
                GenUpdate::State { job, state, cost_usd } => {
                    if let Some(j) = account.jobs.iter_mut().find(|j| j.id == job) {
                        j.state = state;
                        if cost_usd.is_some() {
                            j.cost_usd = cost_usd;
                        }
                    }
                }
                GenUpdate::Files(files) => events.imports.push(files),
            }
        }
        events
    }

    /// Tantra's panel sent the snapshot (or could not): the job goes on, or fails with the reason.
    pub fn snapshot_answer(&mut self, ticket: u64, result: Result<(), String>) {
        if let Some(reply) = self.snapshot_waiters.remove(&ticket) {
            let _ = reply.send(result);
        }
    }

    /// A page's request on its own thread: linked first when it needs the project (`{project}`
    /// in a path, or `needs_project`), answered under `tag`.
    fn start_page_request<F>(&self, account: &mut StudioAccount, project: Option<&ProjectRef>, tag: String, run: F, needs_project: Option<()>)
    where
        F: FnOnce(&ureq::Agent, &str, &str, Option<&str>) -> Result<Value, String> + Send + 'static,
    {
        let Some(session) = self.session.clone() else {
            account.responses.insert(tag, StudioResponse::Failed("Sign in to Kalantra Studio first".into()));
            return;
        };
        let wants_project = needs_project.is_some() || project.is_some();
        let project = project.cloned();
        let (agent, base, tx) = (self.agent.clone(), self.url.clone(), self.gen_tx.clone());
        let thread_tag = tag.clone();
        let spawned = std::thread::Builder::new().name("kalantra-studio-call".into()).spawn(move || {
            let result = (|| {
                let project_id = match (&project, wants_project) {
                    (Some(p), true) => {
                        let id = link_project(&agent, &base, &session, p)?;
                        if p.saved_link.as_deref() != Some(id.as_str()) {
                            let _ = tx.send(GenUpdate::Linked(id.clone()));
                        }
                        Some(id)
                    }
                    _ => None,
                };
                run(&agent, &base, &session.token, project_id.as_deref())
            })();
            let _ = tx.send(GenUpdate::Response { tag: thread_tag, result });
        });
        if let Err(e) = spawned {
            account.responses.insert(tag, StudioResponse::Failed(format!("could not start: {e}")));
        }
    }

    /// Any generation still going (the app keeps drawing to show its progress).
    pub fn generating(account: &StudioAccount) -> bool {
        account.jobs.iter().any(|j| !j.state.finished())
    }

    /// After the app imported a generation's files.
    pub fn imported(account: &mut StudioAccount, job: u64, result: Result<usize, String>) {
        if let Some(j) = account.jobs.iter_mut().find(|j| j.id == job) {
            j.state = match result {
                Ok(files) => StudioJobState::Done { files },
                Err(message) => StudioJobState::Failed(format!("Generated, but not imported: {message}")),
            };
        }
    }

    fn start_generation(&self, id: u64, session: Session, project: ProjectRef, kind: String, params: Value, insert: bool) {
        let (agent, base, tx, dir) = (self.agent.clone(), self.url.clone(), self.gen_tx.clone(), self.generated.clone());
        let spawned = std::thread::Builder::new().name(format!("kalantra-studio-job-{id}")).spawn(move || {
            let report = |state: StudioJobState, cost_usd: Option<f64>| {
                let _ = tx.send(GenUpdate::State { job: id, state, cost_usd });
            };
            match generate(&agent, &base, &session, &project, &kind, &params, id, &dir, &tx, &report) {
                Ok(paths) => {
                    report(StudioJobState::Fetching, None);
                    let _ = tx.send(GenUpdate::Files(GeneratedFiles { job: id, paths, insert }));
                }
                Err(message) => report(StudioJobState::Failed(message), None),
            }
        });
        if let Err(e) = spawned {
            let _ = self.gen_tx.send(GenUpdate::State { job: id, state: StudioJobState::Failed(format!("could not start: {e}")), cost_usd: None });
        }
    }

    fn finish(&mut self, done: Done, account: &mut StudioAccount) -> Option<Option<String>> {
        match done {
            Done::SignedIn(session) => {
                let text = session.to_json();
                self.vault.save(&text);
                account.state = StudioState::SignedIn { name: session.name.clone(), email: session.email.clone() };
                let changed = self.session.as_ref() != Some(&session);
                self.session = Some(session);
                changed.then_some(Some(text))
            }
            Done::SignedOut | Done::Dropped(_) => {
                self.vault.clear();
                self.session = None;
                account.state = match done {
                    Done::Dropped(reason) => StudioState::Failed(reason),
                    _ => StudioState::SignedOut,
                };
                Some(None)
            }
            Done::Failed(message) => {
                match &self.session {
                    // Still signed in (a delete that was refused): keep the session, say why.
                    Some(s) => {
                        account.state = StudioState::SignedIn { name: s.name.clone(), email: s.email.clone() };
                        account.notice = Some(message);
                    }
                    None => account.state = StudioState::Failed(message),
                }
                None
            }
        }
    }

    /// The panel signed in, refreshed its token or signed out itself.
    pub fn from_panel(&mut self, session: Option<String>, account: &mut StudioAccount) {
        match session.as_deref().and_then(Session::from_json) {
            Some(s) => {
                self.vault.save(&s.to_json());
                account.state = StudioState::SignedIn { name: s.name.clone(), email: s.email.clone() };
                self.session = Some(s);
            }
            None => {
                self.vault.clear();
                self.session = None;
                if !self.waiting {
                    account.state = StudioState::SignedOut;
                }
            }
        }
    }
}

fn agent() -> ureq::Agent {
    let provider = std::sync::Arc::new(rustls_rustcrypto::provider());
    ureq::Agent::config_builder()
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .provider(ureq::tls::TlsProvider::Rustls)
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .unversioned_rustls_crypto_provider(provider)
                .build(),
        )
        .timeout_global(Some(Duration::from_secs(20)))
        // Errors come back as answers: their body says why (`{ error: { message } }`).
        .http_status_as_error(false)
        .build()
        .into()
}

/// One request; `Err` is the message to show.
fn call(agent: &ureq::Agent, method: &str, url: &str, token: Option<&str>, body: Option<Value>) -> Result<(u16, Value), String> {
    call_with(agent, method, url, token, &[], body)
}

fn call_with(agent: &ureq::Agent, method: &str, url: &str, token: Option<&str>, headers: &[(&str, &str)], body: Option<Value>) -> Result<(u16, Value), String> {
    let unreachable = |e: ureq::Error| format!("Kalantra Studio could not be reached: {e}");
    let auth = token.map(|t| format!("Bearer {t}"));
    let mut response = match (method, body) {
        ("GET", _) => {
            let mut r = agent.get(url);
            if let Some(a) = &auth {
                r = r.header("authorization", a);
            }
            for (k, v) in headers {
                r = r.header(*k, *v);
            }
            r.call().map_err(unreachable)?
        }
        (_, body) => {
            let mut r = match method {
                "DELETE" => agent.delete(url).force_send_body(),
                "PATCH" => agent.patch(url),
                "PUT" => agent.put(url),
                _ => agent.post(url),
            };
            if let Some(a) = &auth {
                r = r.header("authorization", a);
            }
            for (k, v) in headers {
                r = r.header(*k, *v);
            }
            r.send_json(body.unwrap_or_else(|| json!({}))).map_err(unreachable)?
        }
    };
    let status = response.status().as_u16();
    let value = response.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    Ok((status, value))
}

/// The backend's reason for a refusal.
fn reason(status: u16, body: &Value) -> String {
    body.pointer("/error/message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("Kalantra Studio answered {status}"))
}

/// The backend project for the open one: the saved link when this account may open it, else the
/// one whose `project_meta.kalantra_project` is the editor's id, else a new one (as Tantra's panel
/// links, `BackendSession.linkProject`).
fn link_project(agent: &ureq::Agent, base: &str, session: &Session, project: &ProjectRef) -> Result<String, String> {
    let token = Some(session.token.as_str());
    if let Some(saved) = &project.saved_link
        && let Ok((200, _)) = call(agent, "GET", &format!("{base}/api/v1/projects/{saved}"), token, None)
    {
        return Ok(saved.clone());
    }
    let (status, list) = call(agent, "GET", &format!("{base}/api/v1/projects"), token, None)?;
    if status != 200 {
        return Err(reason(status, &list));
    }
    if let Some(found) =
        list.as_array().into_iter().flatten().find(|p| p.pointer("/project_meta/kalantra_project").and_then(Value::as_str) == Some(project.editor_id.as_str()))
    {
        return found.get("id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "Kalantra Studio listed a project without an id".into());
    }
    let name: String = project.name.chars().take(120).collect();
    let body = json!({"name": if name.is_empty() { "Untitled".into() } else { name }, "project_meta": {"kalantra_project": project.editor_id}});
    let (status, created) = call(agent, "POST", &format!("{base}/api/v1/projects"), token, Some(body))?;
    if !(200..300).contains(&status) {
        return Err(reason(status, &created));
    }
    created.get("id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "Kalantra Studio made a project without an id".into())
}

/// One generation: link, submit, follow, download. Returns the files written.
#[allow(clippy::too_many_arguments)]
fn generate(
    agent: &ureq::Agent,
    base: &str,
    session: &Session,
    project: &ProjectRef,
    kind: &str,
    params: &Value,
    local: u64,
    dir: &std::path::Path,
    tx: &Sender<GenUpdate>,
    report: &dyn Fn(StudioJobState, Option<f64>),
) -> Result<Vec<PathBuf>, String> {
    let project_id = link_project(agent, base, session, project)?;
    if project.saved_link.as_deref() != Some(project_id.as_str()) {
        let _ = tx.send(GenUpdate::Linked(project_id.clone()));
    }
    // Before each job the media engine needs the project (frame rate, source assets): Tantra's
    // panel builds the snapshot from the editor and sends it.
    let (reply, answer) = channel();
    tx.send(GenUpdate::NeedSnapshot { project_id: project_id.clone(), reply }).map_err(|_| "the app closed".to_string())?;
    answer.recv_timeout(Duration::from_secs(60)).map_err(|_| "Tantra's panel did not send the project in time".to_string())??;
    let token = Some(session.token.as_str());
    let headers = [("x-kalantra-project-id", project_id.as_str())];
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
    let request = json!({"kind": kind, "params": params, "projectId": project_id, "idempotencyKey": format!("kalantra-desktop-{stamp}-{local}")});
    let (status, mut job) = call_with(agent, "POST", &format!("{base}/v1/jobs"), token, &headers, Some(request))?;
    if !(200..300).contains(&status) {
        return Err(reason(status, &job));
    }
    let job_id = job.get("jobId").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "Kalantra Studio did not say which job it started".to_string())?;
    // Followed for up to 20 minutes (a long video).
    for _ in 0..600 {
        let cost = job.get("estimatedCostUsd").and_then(Value::as_f64);
        match job.get("state").and_then(Value::as_str) {
            Some("succeeded") => break,
            Some("failed") => {
                return Err(job.pointer("/error/message").and_then(Value::as_str).unwrap_or("the job failed").to_string());
            }
            Some("cancelled") => return Err("the job was cancelled".into()),
            _ => report(StudioJobState::Running { progress: job.get("progress").and_then(Value::as_f64).map(|p| p as f32) }, cost),
        }
        std::thread::sleep(Duration::from_secs(2));
        let (status, next) = call_with(agent, "GET", &format!("{base}/v1/jobs/{job_id}"), token, &headers, None)?;
        if status != 200 {
            return Err(reason(status, &next));
        }
        job = next;
    }
    if job.get("state").and_then(Value::as_str) != Some("succeeded") {
        return Err("the job did not finish within 20 minutes".into());
    }
    let assets: Vec<String> =
        job.pointer("/result/assetIds").and_then(Value::as_array).into_iter().flatten().filter_map(|a| a.as_str().map(str::to_string)).collect();
    if assets.is_empty() {
        return Err("the job finished without any media".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut paths = Vec::new();
    for (i, asset) in assets.iter().enumerate() {
        let url = format!("{base}/v1/projects/{project_id}/assets/{asset}/file");
        let mut r = agent.get(&url);
        if let Some(t) = token {
            r = r.header("authorization", &format!("Bearer {t}"));
        }
        let mut response = r.header("x-kalantra-project-id", &project_id).call().map_err(|e| format!("Kalantra Studio could not be reached: {e}"))?;
        if response.status().as_u16() != 200 {
            return Err(format!("the generated file could not be downloaded ({})", response.status().as_u16()));
        }
        let ext = extension(response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or_default());
        let bytes = response.body_mut().with_config().limit(1 << 30).read_to_vec().map_err(|e| format!("download failed: {e}"))?;
        let file = dir.join(format!("{job_id}_{}.{ext}", i + 1));
        std::fs::write(&file, &bytes).map_err(|e| format!("{}: {e}", file.display()))?;
        paths.push(file);
    }
    Ok(paths)
}

/// A file extension the importer recognises, from the download's media type.
fn extension(content_type: &str) -> &'static str {
    match content_type.split(';').next().unwrap_or_default().trim() {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/ogg" => "ogg",
        "audio/mp4" | "audio/aac" => "m4a",
        _ => "bin",
    }
}

/// How long a file transfer may stall (nothing sent or received) before it is given up. A
/// transfer has no overall limit: large clips take as long as the connection needs.
const TRANSFER_STALL: Duration = Duration::from_secs(60);

/// A file as the body of a `POST` (a revision's project file, a clip for the media library),
/// streamed from disk.
fn send_file(agent: &ureq::Agent, url: &str, token: &str, file: &std::path::Path) -> Result<Value, String> {
    let body = std::fs::File::open(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let mut response = agent
        .post(url)
        .config()
        .timeout_global(None)
        .timeout_per_write(Some(TRANSFER_STALL))
        .timeout_recv_response(Some(TRANSFER_STALL))
        .build()
        .header("authorization", &format!("Bearer {token}"))
        .header("content-type", "application/octet-stream")
        .send(body)
        .map_err(|e| format!("Kalantra Studio could not be reached: {e}"))?;
    let status = response.status().as_u16();
    let answer = response.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if (200..300).contains(&status) { Ok(answer) } else { Err(reason(status, &answer)) }
}

/// The largest file `download` keeps (the backend's media library takes up to 8 GiB a file).
const MAX_DOWNLOAD_BYTES: u64 = 8 * 1024 * 1024 * 1024;

/// A file from Kalantra Studio, streamed to `<dest>.part` and moved to `dest` once complete. A
/// `.part` left by a stopped download is continued with a byte range (the backend answers 206);
/// if the server sends the whole file instead, it starts again.
fn download(agent: &ureq::Agent, url: &str, token: &str, dest: &std::path::Path) -> Result<Value, String> {
    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut partial_name = dest.as_os_str().to_owned();
    partial_name.push(".part");
    let partial = std::path::PathBuf::from(partial_name);
    let mut tag_name = partial.as_os_str().to_owned();
    tag_name.push(".etag");
    let tag_file = std::path::PathBuf::from(tag_name);
    // Continue only a part whose file is known (its ETag was kept); otherwise start again.
    let saved_tag = std::fs::read_to_string(&tag_file).ok().filter(|t| !t.trim().is_empty());
    let have = if saved_tag.is_some() { std::fs::metadata(&partial).map(|m| m.len()).unwrap_or(0) } else { 0 };
    let mut request =
        agent.get(url).config().timeout_global(None).timeout_per_read(Some(TRANSFER_STALL)).build().header("authorization", &format!("Bearer {token}"));
    if let (true, Some(tag)) = (have > 0, saved_tag.as_deref()) {
        request = request.header("range", &format!("bytes={have}-")).header("if-range", tag.trim());
    }
    let mut response = request.call().map_err(|e| format!("Kalantra Studio could not be reached: {e}"))?;
    let status = response.status().as_u16();
    if status == 416 && have > 0 {
        // The part is already the whole file (or the file changed): start again.
        let _ = std::fs::remove_file(&partial);
        let _ = std::fs::remove_file(&tag_file);
        return download(agent, url, token, dest);
    }
    if !(200..300).contains(&status) {
        let answer = response.body_mut().read_json::<Value>().unwrap_or(Value::Null);
        return Err(reason(status, &answer));
    }
    let resuming = status == 206 && have > 0;
    match response.headers().get("etag").and_then(|v| v.to_str().ok()) {
        Some(tag) => {
            let _ = std::fs::write(&tag_file, tag);
        }
        None => {
            let _ = std::fs::remove_file(&tag_file);
        }
    }
    let opened = if resuming { std::fs::OpenOptions::new().append(true).open(&partial) } else { std::fs::File::create(&partial) };
    let copied = opened.map_err(|e| format!("{}: {e}", partial.display())).and_then(|mut out| {
        let mut reader = response.body_mut().with_config().limit(MAX_DOWNLOAD_BYTES).reader();
        std::io::copy(&mut reader, &mut out).map_err(|e| format!("The download stopped (it continues from here next time): {e}"))
    });
    // A stopped download keeps its part, to continue next time.
    let added = copied?;
    std::fs::rename(&partial, dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    let _ = std::fs::remove_file(&tag_file);
    Ok(json!({"path": dest.to_string_lossy(), "bytes": if resuming { have + added } else { added }, "resumed": resuming}))
}

/// Percent-encoding for a query value.
fn query_value(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Where an unfinished upload's id is kept between tries (and app restarts): one small file per
/// (backend, project, file path, size, modification time) in the temp folder, so a changed file
/// starts a new upload.
fn upload_state_path(base: &str, project_id: &str, file: &std::path::Path, meta: &std::fs::Metadata) -> std::path::PathBuf {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (base, project_id, file, meta.len(), meta.modified().ok()).hash(&mut h);
    std::env::temp_dir().join("kalantra-uploads").join(format!("{:016x}.json", h.finish()))
}

/// The content type the library records for a file, by its extension.
fn media_type(file: &std::path::Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("mxf") => "application/mxf",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("aif" | "aiff") => "audio/aiff",
        Some("flac") => "audio/flac",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("tif" | "tiff") => "image/tiff",
        Some("exr") => "image/x-exr",
        _ => "application/octet-stream",
    }
}

/// A file into the project's media library, resumable: an upload is opened (with the tags and
/// the editor's content fingerprint), the bytes are sent from what already arrived, and a stopped
/// transfer continues from there on the next try.
fn upload(
    agent: &ureq::Agent,
    base: &str,
    token: &str,
    project_id: &str,
    file: &std::path::Path,
    tags: &[String],
    fingerprint: Option<&str>,
) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let meta = std::fs::metadata(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let size = meta.len();
    let name: String = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "upload.bin".into());
    let uploads = format!("{base}/api/v1/projects/{project_id}/media/uploads");
    let state = upload_state_path(base, project_id, file, &meta);

    // An upload this file already started, and how much of it arrived.
    let mut resume: Option<(String, u64)> = None;
    if let Some(id) = std::fs::read_to_string(&state).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        if let Ok((200, answer)) = call(agent, "GET", &format!("{uploads}/{id}"), Some(token), None) {
            resume = Some((id, answer.get("received").and_then(Value::as_u64).unwrap_or(0)));
        }
    }
    let (id, mut offset) = match resume {
        Some(found) => found,
        None => {
            let body = json!({"name": name, "type": media_type(file), "size": size, "tags": tags, "fingerprint": fingerprint});
            let (status, answer) = call(agent, "POST", &uploads, Some(token), Some(body))?;
            if !(200..300).contains(&status) {
                return Err(reason(status, &answer));
            }
            let id = answer.get("upload_id").and_then(Value::as_str).ok_or_else(|| "Kalantra Studio did not open the upload".to_string())?.to_string();
            if let Some(dir) = state.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(&state, &id);
            (id, 0)
        }
    };

    // At most two tries: the second after the backend says where it really stands (409).
    for _ in 0..2 {
        let mut source = std::fs::File::open(file).map_err(|e| format!("{}: {e}", file.display()))?;
        source.seek(SeekFrom::Start(offset)).map_err(|e| format!("{}: {e}", file.display()))?;
        let rest = source.take(size - offset);
        let mut response = agent
            .put(&format!("{uploads}/{id}?offset={offset}"))
            .config()
            .timeout_global(None)
            .timeout_per_write(Some(TRANSFER_STALL))
            .timeout_recv_response(Some(TRANSFER_STALL))
            .build()
            .header("authorization", &format!("Bearer {token}"))
            .header("content-type", "application/octet-stream")
            // An exact length (not chunked): the backend counts the bytes against the upload's size.
            .header("content-length", &(size - offset).to_string())
            .send(ureq::SendBody::from_owned_reader(rest))
            .map_err(|e| format!("The upload stopped (it continues from there next time): {e}"))?;
        let status = response.status().as_u16();
        let answer = response.body_mut().read_json::<Value>().unwrap_or(Value::Null);
        match status {
            201 => {
                let _ = std::fs::remove_file(&state);
                return Ok(answer);
            }
            409 => offset = answer.get("received").and_then(Value::as_u64).unwrap_or(offset),
            200 => {
                let got = answer.get("received").and_then(Value::as_u64).unwrap_or(offset);
                return Err(format!("The upload stopped at {got} of {size} bytes; send it again to continue"));
            }
            _ => return Err(reason(status, &answer)),
        }
    }
    Err("Kalantra Studio and this app disagree on how much of the file arrived; send it again".into())
}

fn run(agent: &ureq::Agent, base: &str, job: Job) -> Done {
    let at = |path: &str| format!("{base}{path}");
    let signed_in = |result: Result<(u16, Value), String>| match result {
        Ok((200 | 201, body)) => {
            Session::from_answer(&body).map(Done::SignedIn).unwrap_or_else(|| Done::Failed("Kalantra Studio sent an answer this app does not read".into()))
        }
        Ok((status, body)) => Done::Failed(reason(status, &body)),
        Err(message) => Done::Failed(message),
    };
    match job {
        Job::Check(session) => match call(agent, "GET", &at("/api/v1/auth/me"), Some(&session.token), None) {
            Ok((200, user)) => Done::SignedIn(session.with_user(&user)),
            Ok((401 | 403, _)) => Done::Dropped("Your Kalantra Studio session ran out. Sign in again.".into()),
            Ok((status, body)) => Done::Dropped(format!("Signed out: {}", reason(status, &body))),
            Err(message) => Done::Dropped(format!("Signed out: {message}")),
        },
        Job::SignIn { email, password } => {
            signed_in(call(agent, "POST", &at("/api/v1/auth/login"), None, Some(json!({"email": email, "password": password, "device": DEVICE}))))
        }
        Job::SignUp { name, email, password } => signed_in(call(
            agent,
            "POST",
            &at("/api/v1/auth/register"),
            None,
            Some(json!({"name": name, "email": email, "password": password, "device": DEVICE})),
        )),
        Job::SignOut(session) => {
            // Best effort: signed out here whatever the backend says.
            let _ = call(agent, "POST", &at(&format!("/api/v1/auth/sessions/{}/revoke", session.session_id)), Some(&session.token), None);
            Done::SignedOut
        }
        Job::Delete { session, password } => match call(agent, "DELETE", &at("/api/v1/auth/me"), Some(&session.token), Some(json!({"password": password}))) {
            Ok((200 | 204, _)) => Done::SignedOut,
            Ok((status, body)) => Done::Failed(reason(status, &body)),
            Err(message) => Done::Failed(message),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    /// A file server that answers byte ranges only for the ETag it gives, as backend-ts does.
    fn file_server(content: &'static [u8], etag: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/file", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut from, mut if_range) = (None::<usize>, None::<String>);
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).unwrap_or(0) == 0 {
                        break;
                    }
                    let header = header.trim_end();
                    if header.is_empty() {
                        break;
                    }
                    let (name, value) = header.split_once(':').unwrap_or((header, ""));
                    match name.to_ascii_lowercase().as_str() {
                        "range" => from = value.trim().trim_start_matches("bytes=").trim_end_matches('-').parse().ok(),
                        "if-range" => if_range = Some(value.trim().to_string()),
                        _ => {}
                    }
                }
                let ranged = from.filter(|_| if_range.as_deref().is_none_or(|t| t == etag));
                let (status, body) = match ranged {
                    Some(n) => ("206 Partial Content", &content[n..]),
                    None => ("200 OK", content),
                };
                let _ = write!(stream, "HTTP/1.1 {status}\r\netag: {etag}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                let _ = stream.write_all(body);
            }
        });
        url
    }

    #[test]
    fn continues_a_stopped_download_only_for_the_same_file() {
        let content: &'static [u8] = b"0123456789";
        let url = file_server(content, "\"a1-10\"");
        let dir = std::env::temp_dir().join(format!("kalantra-resume-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dest = dir.join("clip.mov");
        let part = dir.join("clip.mov.part");
        let tag = dir.join("clip.mov.part.etag");

        // The same file: the first four bytes are kept and the rest is fetched.
        std::fs::write(&part, b"0123").unwrap();
        std::fs::write(&tag, "\"a1-10\"").unwrap();
        let done = download(&agent(), &url, "t", &dest).unwrap();
        assert_eq!(done["resumed"], json!(true));
        assert_eq!(std::fs::read(&dest).unwrap(), content);
        assert!(!part.exists() && !tag.exists());

        // A part from another file (another ETag): the whole file again, not a mix.
        std::fs::write(&part, b"XXXX").unwrap();
        std::fs::write(&tag, "\"other\"").unwrap();
        let done = download(&agent(), &url, "t", &dest).unwrap();
        assert_eq!(done["resumed"], json!(false));
        assert_eq!(std::fs::read(&dest).unwrap(), content);

        // A part with no ETag kept is not trusted either.
        std::fs::write(&part, b"YYYY").unwrap();
        let done = download(&agent(), &url, "t", &dest).unwrap();
        assert_eq!(done["resumed"], json!(false));
        assert_eq!(std::fs::read(&dest).unwrap(), content);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn continues_a_stopped_upload_from_what_arrived() {
        let dir = std::env::temp_dir().join(format!("kalantra-upload-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("take.mov");
        std::fs::write(&file, b"0123456789").unwrap();
        let tries = Arc::new(Mutex::new(0));
        let count = tries.clone();
        let (url, seen) = backend(move |method, path, _, body| match (method, path) {
            ("POST", "/api/v1/projects/p1/media/uploads") => {
                assert_eq!(body["size"], json!(10));
                assert_eq!(body["fingerprint"], json!("00ff"));
                (201, json!({"upload_id": "u1", "received": 0}))
            }
            ("PUT", p) if p.starts_with("/api/v1/projects/p1/media/uploads/u1?offset=") => {
                let mut n = count.lock().unwrap();
                *n += 1;
                if *n == 1 { (200, json!({"received": 4, "size": 10})) } else { (201, json!({"id": "a1", "complete": true})) }
            }
            ("GET", "/api/v1/projects/p1/media/uploads/u1") => (200, json!({"received": 4, "size": 10})),
            _ => (404, json!({})),
        });
        // The first try stops after four bytes.
        let first = upload(&agent(), &url, "t", "p1", &file, &[], Some("00ff"));
        assert!(first.unwrap_err().contains("stopped at 4 of 10"));
        // The next try asks how far it got and sends the rest from there.
        let second = upload(&agent(), &url, "t", "p1", &file, &[], Some("00ff")).unwrap();
        assert_eq!(second["id"], json!("a1"));
        let log = seen.lock().unwrap().clone();
        assert_eq!(log.iter().filter(|l| l.starts_with("POST")).count(), 1, "one upload, continued: {log:?}");
        assert!(log.contains(&"PUT /api/v1/projects/p1/media/uploads/u1?offset=4".to_string()), "{log:?}");
        let state = upload_state_path(&url, "p1", &file, &std::fs::metadata(&file).unwrap());
        assert!(!state.exists(), "the finished upload forgets its id");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn encodes_query_values() {
        assert_eq!(query_value("Cut v2 (final).mp4"), "Cut%20v2%20%28final%29.mp4");
        assert_eq!(query_value("video/mp4"), "video%2Fmp4");
    }
    use std::sync::{Arc, Mutex};

    /// A stand-in for backend-ts: answers each request with `route(method, path, auth, body)`.
    fn backend(route: impl Fn(&str, &str, Option<&str>, &Value) -> (u16, Value) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let mut parts = line.split_whitespace();
                let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
                let (mut length, mut auth) = (0usize, None::<String>);
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    let header = header.trim_end();
                    if header.is_empty() {
                        break;
                    }
                    let (name, value) = header.split_once(':').unwrap_or((header, ""));
                    match name.to_ascii_lowercase().as_str() {
                        "content-length" => length = value.trim().parse().unwrap_or(0),
                        "authorization" => auth = Some(value.trim().to_string()),
                        _ => {}
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                log.lock().unwrap().push(format!("{method} {path}"));
                let (status, answer) = route(&method, &path, auth.as_deref(), &body);
                // {"raw": text, "type": media type}: a file, not JSON.
                let (kind, text) = match (answer.get("raw").and_then(Value::as_str), answer.get("type").and_then(Value::as_str)) {
                    (Some(raw), Some(kind)) => (kind.to_string(), raw.to_string()),
                    _ => ("application/json".to_string(), answer.to_string()),
                };
                let _ = write!(stream, "HTTP/1.1 {status} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len());
            }
        });
        (url, seen)
    }

    #[derive(Default, Clone)]
    struct Memory(Arc<Mutex<Option<String>>>);
    impl Vault for Memory {
        fn load(&self) -> Option<String> {
            self.0.lock().unwrap().clone()
        }
        fn save(&self, session: &str) {
            *self.0.lock().unwrap() = Some(session.to_string());
        }
        fn clear(&self) {
            *self.0.lock().unwrap() = None;
        }
    }

    fn answer(token: &str) -> Value {
        json!({"access_token": token, "session_id": "s1", "expires_at": "2099-01-01T00:00:00Z", "user": {"id": "u1", "name": "Maya", "email": "maya@studio.example"}})
    }

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kalantra-studio-test-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    /// Pumps until the worker answered.
    fn settle(host: &mut StudioHost, account: &mut StudioAccount) -> Option<Option<String>> {
        for _ in 0..500 {
            if let Some(change) = host.pump(account, None).panel_session {
                return Some(change);
            }
            if !host.waiting {
                return None;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("no answer from the worker");
    }

    #[test]
    fn signs_in_keeps_the_session_and_tells_the_panel() {
        let (url, _) = backend(|_, path, _, body| match (path, body["password"].as_str()) {
            ("/api/v1/auth/login", Some("right passphrase")) => (200, answer("t1")),
            ("/api/v1/auth/login", _) => (401, json!({"error": {"code": "PERMISSION_DENIED", "message": "Invalid email or password"}})),
            _ => (404, json!({})),
        });
        let vault = Memory::default();
        let mut host = StudioHost::new(url, Box::new(vault.clone()), scratch());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        assert!(account.configured);

        account.ask(StudioRequest::SignIn { email: "maya@studio.example".into(), password: "wrong".into() });
        assert_eq!(settle(&mut host, &mut account), None);
        assert_eq!(account.state, StudioState::Failed("Invalid email or password".into()));
        assert_eq!(vault.load(), None);

        account.ask(StudioRequest::SignIn { email: "maya@studio.example".into(), password: "right passphrase".into() });
        let for_panel = settle(&mut host, &mut account).expect("the panel is told").expect("a session");
        assert_eq!(account.signed_in(), Some(("Maya", "maya@studio.example")));
        // One format for the app's credential store and the panel.
        assert_eq!(vault.load().as_deref(), Some(for_panel.as_str()));
        let session = Session::from_json(&for_panel).unwrap();
        assert_eq!((session.token.as_str(), session.session_id.as_str()), ("t1", "s1"));
    }

    #[test]
    fn checks_a_saved_session_at_start_and_drops_one_the_backend_refuses() {
        let saved = Session::from_answer(&answer("old")).unwrap().to_json();
        let (url, seen) = backend(|_, _, auth, _| match auth {
            Some("Bearer good") => (200, json!({"id": "u1", "name": "Maya Lin", "email": "maya@studio.example"})),
            _ => (401, json!({"error": {"code": "PERMISSION_DENIED", "message": "Session expired"}})),
        });
        let vault = Memory::default();
        vault.save(&saved);
        let mut host = StudioHost::new(url.clone(), Box::new(vault.clone()), scratch());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        assert_eq!(account.state, StudioState::Busy);
        assert_eq!(host.panel_setup()["session"].as_str(), Some(saved.as_str()));
        assert_eq!(settle(&mut host, &mut account), Some(None), "the panel is signed out too");
        assert!(matches!(account.state, StudioState::Failed(ref m) if m.contains("ran out")));
        assert_eq!(vault.load(), None);
        assert_eq!(seen.lock().unwrap().as_slice(), ["GET /api/v1/auth/me"]);

        // A session the backend still takes: signed in, with the name it has now.
        let good = Session { token: "good".into(), ..Session::from_answer(&answer("good")).unwrap() };
        vault.save(&good.to_json());
        let mut host = StudioHost::new(url, Box::new(vault.clone()), scratch());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        settle(&mut host, &mut account);
        assert_eq!(account.signed_in(), Some(("Maya Lin", "maya@studio.example")));
    }

    #[test]
    fn signs_out_and_deletes_with_the_password_and_follows_the_panel() {
        let (url, seen) = backend(|method, path, _, body| match (method, path) {
            ("POST", "/api/v1/auth/register") => (201, answer("t2")),
            ("DELETE", "/api/v1/auth/me") if body["password"] == "right passphrase" => (200, json!({"ok": true})),
            ("DELETE", "/api/v1/auth/me") => (403, json!({"error": {"code": "PERMISSION_DENIED", "message": "The password is not right"}})),
            _ => (200, json!({"ok": true})),
        });
        let vault = Memory::default();
        let mut host = StudioHost::new(url, Box::new(vault.clone()), scratch());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        account.ask(StudioRequest::SignUp { name: "Maya".into(), email: "maya@studio.example".into(), password: "right passphrase".into() });
        settle(&mut host, &mut account);
        assert!(account.signed_in().is_some());

        account.ask(StudioRequest::DeleteAccount { password: "wrong".into() });
        assert_eq!(settle(&mut host, &mut account), None);
        assert!(account.signed_in().is_some(), "still signed in");
        assert_eq!(account.summary(), "The password is not right");
        assert!(vault.load().is_some());

        account.ask(StudioRequest::DeleteAccount { password: "right passphrase".into() });
        assert_eq!(settle(&mut host, &mut account), Some(None));
        assert_eq!(account.state, StudioState::SignedOut);
        assert_eq!(vault.load(), None);

        // The panel signs in by itself: the pages and the credential store follow, and nothing is sent.
        let from_panel = Session::from_answer(&answer("t3")).unwrap().to_json();
        host.from_panel(Some(from_panel.clone()), &mut account);
        assert_eq!(account.signed_in(), Some(("Maya", "maya@studio.example")));
        assert_eq!(vault.load().as_deref(), Some(from_panel.as_str()));
        account.ask(StudioRequest::SignOut);
        assert_eq!(settle(&mut host, &mut account), Some(None));
        assert_eq!(account.state, StudioState::SignedOut);
        let calls = seen.lock().unwrap().clone();
        assert_eq!(calls.last().map(String::as_str), Some("POST /api/v1/auth/sessions/s1/revoke"));
    }

    #[test]
    fn says_when_the_backend_cannot_be_reached() {
        let mut host = StudioHost::new("http://127.0.0.1:9".into(), Box::new(Memory::default()), scratch());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        account.ask(StudioRequest::SignIn { email: "maya@studio.example".into(), password: "x".into() });
        settle(&mut host, &mut account);
        assert!(matches!(account.state, StudioState::Failed(ref m) if m.starts_with("Kalantra Studio could not be reached")), "{:?}", account.state);
    }

    #[test]
    fn generates_on_the_linked_project_and_hands_back_the_files() {
        let (url, seen) = backend(|method, path, _, body| match (method, path) {
            ("GET", "/api/v1/projects") => (200, json!([])),
            ("POST", "/api/v1/projects") => {
                assert_eq!(body["project_meta"]["kalantra_project"], "kalantra:C:/films/trailer.kalantra");
                (201, json!({"id": "p1"}))
            }
            ("POST", "/v1/jobs") => {
                assert_eq!((body["kind"].as_str(), body["projectId"].as_str()), (Some("image.generate"), Some("p1")));
                (202, json!({"jobId": "j1", "state": "queued", "estimatedCostUsd": 0.04}))
            }
            ("GET", "/v1/jobs/j1") => (200, json!({"jobId": "j1", "state": "succeeded", "result": {"assetIds": ["a1"]}})),
            ("GET", "/v1/projects/p1/assets/a1/file") => (200, json!({"raw": "PNGDATA", "type": "image/png"})),
            _ => (404, json!({"error": {"message": "no route"}})),
        });
        let dir = scratch();
        let mut host = StudioHost::new(url, Box::new(Memory::default()), dir.clone());
        let mut account = StudioAccount::default();
        host.start(&mut account);
        // Not signed in: the job says so, nothing is sent.
        account.ask(StudioRequest::Generate {
            kind: "image.generate".into(),
            params: json!({"prompt": "a lighthouse at dusk"}),
            label: "Image".into(),
            insert: true,
        });
        host.pump(&mut account, None);
        assert!(matches!(account.jobs[0].state, StudioJobState::Failed(ref m) if m.starts_with("Sign in")));

        host.from_panel(Some(Session::from_answer(&answer("t1")).unwrap().to_json()), &mut account);
        let project = ProjectRef::new("trailer", Some("C:/films/trailer.kalantra"), None);
        account.ask(StudioRequest::Generate {
            kind: "image.generate".into(),
            params: json!({"prompt": "a lighthouse at dusk"}),
            label: "Image".into(),
            insert: true,
        });
        let (mut link, mut files) = (None, Vec::new());
        for _ in 0..1000 {
            let events = host.pump(&mut account, Some(&project));
            for (ticket, project_id) in events.snapshot_requests {
                assert_eq!(project_id, "p1");
                host.snapshot_answer(ticket, Ok(()));
            }
            link = link.or(events.save_link);
            files.extend(events.imports);
            if !files.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(link.as_deref(), Some("p1"), "the link is saved with the project");
        assert_eq!(files.len(), 1);
        assert!(files[0].insert);
        assert_eq!(files[0].paths, vec![dir.join("j1_1.png")]);
        assert_eq!(std::fs::read(&files[0].paths[0]).unwrap(), b"PNGDATA");
        assert_eq!(account.jobs[1].state, StudioJobState::Fetching);
        StudioHost::imported(&mut account, files[0].job, Ok(1));
        assert_eq!(account.jobs[1].state, StudioJobState::Done { files: 1 });
        assert!(seen.lock().unwrap().iter().any(|c| c == "POST /v1/jobs"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
