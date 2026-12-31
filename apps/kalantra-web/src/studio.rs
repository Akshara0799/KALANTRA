//! Kalantra Studio for the web build: the pages' requests (`kalantra_ui_egui::studio`) run here
//! with the browser's `fetch`, as the desktop app runs them on threads (`apps/kalantra/src/studio.rs`).
//! The same routes, the same project link, the same answers: the pages cannot tell the two apart.
//!
//! - **Address:** `?studio=<url>`, else the one Tantra's panel was built with (it publishes
//!   `window.__kalantraWebStudio = { url }`), else `<meta name="kalantra-studio-url">`. Without
//!   one the pages say Kalantra Studio is not set up, as on a desktop without `KALANTRA_STUDIO_URL`.
//! - **One sign-in with the panel:** the session is the panel's own (`localStorage`,
//!   `tantra.backend.session`, the same JSON as the desktop's). A sign-in here is written there and
//!   announced with a `kalantra:studio-session` event, which the panel answers by reloading it; the
//!   panel's own sign-ins are read back from there every half second.
//! - **Files:** what is uploaded comes from the browser's file table (`fs`): opened media are
//!   Blobs, saved copies are in memory. What is downloaded is registered there as `/files/<name>`,
//!   like a file the user opened, so the editor imports it and recovery keeps it.
//! - **Generation:** before a media job the panel sends the project snapshot
//!   (`window.__kalantraWeb.sendSnapshot`), as it does for the desktop app.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use kalantra_ui_egui::kalantraApp;
use kalantra_ui_egui::studio::{StudioAccount, StudioJob, StudioJobState, StudioRequest, StudioResponse, StudioState};
use serde_json::{Value, json};
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::{JsFuture, spawn_local};

/// Recorded with the session on the backend.
const DEVICE: &str = "kalantra-web";
/// Where Tantra's panel keeps the session (apps/tantra-kalantra/src/App.tsx, `SESSION_KEY`).
const SESSION_KEY: &str = "tantra.backend.session";
/// Sent on `window` after this host changed the session, so the panel reloads it.
const SESSION_EVENT: &str = "kalantra:studio-session";
/// Frames between looks for an address (until one is found) and for the panel's session changes.
const PROBE_FRAMES: u64 = 120;
const SYNC_FRAMES: u64 = 30;

/// A Kalantra Studio session, as the panel keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Session {
    token: String,
    session_id: String,
    expires_at: String,
    user_id: String,
    name: String,
    email: String,
}

impl Session {
    fn from_json(text: &str) -> Option<Self> {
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

    fn to_json(&self) -> String {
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

/// The open editor project, for linking it to a backend project (as the desktop host does).
#[derive(Clone, Debug)]
struct ProjectRef {
    /// `kalantra:<path or name>`, as Tantra's panel names it.
    editor_id: String,
    name: String,
    saved_link: Option<String>,
}

enum Done {
    SignedIn(Session),
    SignedOut,
    /// The saved session could not be used: signed out with this reason.
    Dropped(String),
    /// The request failed; nothing changed.
    Failed(String),
}

enum Update {
    Account(Done),
    Response { tag: String, result: Result<Value, String> },
    Linked(String),
    Job { id: u64, state: StudioJobState, cost: Option<f64> },
    Files { id: u64, paths: Vec<String>, insert: bool },
}

type Inbox = Rc<RefCell<VecDeque<Update>>>;

fn post(inbox: &Inbox, update: Update) {
    inbox.borrow_mut().push_back(update);
    crate::repaint();
}

/// The web app's Kalantra Studio connection: found once an address is known.
#[derive(Default)]
pub struct WebStudio {
    host: Option<Host>,
    frame: u64,
    next_probe: u64,
}

struct Host {
    url: String,
    session: Option<Session>,
    inbox: Inbox,
    /// Account requests on their way (sign-in, sign-out…).
    waiting: usize,
    next_job: u64,
    /// The session text last seen in (or written to) the panel's store.
    seen: Option<String>,
}

impl WebStudio {
    /// Each frame, from the app's logic pass: finds the address, runs the pages' requests and
    /// applies the answers.
    pub fn pump(&mut self, app: &mut kalantraApp, ctx: &egui::Context) {
        self.frame += 1;
        if self.host.is_none() {
            if self.frame < self.next_probe {
                return;
            }
            self.next_probe = self.frame + PROBE_FRAMES;
            let Some(url) = discover() else { return };
            log::info!("Kalantra Studio: {url}");
            self.host = Some(Host::new(url, &mut app.studio));
        }
        let Some(host) = &mut self.host else { return };
        if self.frame % SYNC_FRAMES == 0 {
            host.sync_from_panel(&mut app.studio);
        }
        app.studio.heartbeat(web_time::Instant::now());
        // Tantra's Studio actions move on whichever page is showing.
        kalantra_ui_egui::panels::kalantra::studio_actions::tick(app);
        let wants_project = app.studio.requests.iter().any(|r| match r {
            StudioRequest::Generate { .. } | StudioRequest::Upload { .. } => true,
            StudioRequest::Call { path, .. } | StudioRequest::SendFile { path, .. } | StudioRequest::Download { path, .. } => path.contains("{project}"),
            _ => false,
        });
        let project = if wants_project { project_ref(app, &host.url) } else { None };
        host.send_requests(&mut app.studio, project);
        host.apply(app);
        if host.waiting > 0 || app.studio.jobs.iter().any(|j| !j.state.finished()) {
            ctx.request_repaint_after(std::time::Duration::from_millis(200));
        }
    }
}

impl Host {
    fn new(url: String, account: &mut StudioAccount) -> Self {
        account.configured = true;
        account.base_url = url.clone();
        account.state = StudioState::SignedOut;
        let mut host = Self { url, session: None, inbox: Rc::default(), waiting: 0, next_job: 0, seen: None };
        let saved = store_get(SESSION_KEY);
        host.seen = saved.clone();
        if let Some(session) = saved.as_deref().and_then(Session::from_json) {
            host.session = Some(session.clone());
            account.state = StudioState::Busy;
            host.account_job(Job::Check(session));
        }
        host
    }

    /// The panel signed in, refreshed its token or signed out itself.
    fn sync_from_panel(&mut self, account: &mut StudioAccount) {
        let now = store_get(SESSION_KEY);
        if now == self.seen {
            return;
        }
        self.seen = now.clone();
        match now.as_deref().and_then(Session::from_json) {
            Some(s) => {
                account.state = StudioState::SignedIn { name: s.name.clone(), email: s.email.clone() };
                self.session = Some(s);
            }
            None => {
                self.session = None;
                if self.waiting == 0 {
                    account.state = StudioState::SignedOut;
                }
            }
        }
    }

    /// This host changed the session: the panel's store, and the event it reloads on.
    fn share_with_panel(&mut self) {
        let text = self.session.as_ref().map(Session::to_json);
        match &text {
            Some(t) => store_set(SESSION_KEY, t),
            None => store_remove(SESSION_KEY),
        }
        self.seen = text;
        if let Some(w) = web_sys::window()
            && let Ok(event) = web_sys::Event::new(SESSION_EVENT)
        {
            let _ = w.dispatch_event(&event);
        }
    }

    fn account_job(&mut self, job: Job) {
        self.waiting += 1;
        let (base, inbox) = (self.url.clone(), self.inbox.clone());
        spawn_local(async move {
            let done = run_account(&base, job).await;
            post(&inbox, Update::Account(done));
        });
    }

    fn send_requests(&mut self, account: &mut StudioAccount, project: Option<ProjectRef>) {
        for request in std::mem::take(&mut account.requests) {
            match request {
                StudioRequest::SignIn { email, password } => self.account_job(Job::SignIn { email, password }),
                StudioRequest::SignUp { name, email, password } => self.account_job(Job::SignUp { name, email, password }),
                StudioRequest::SignOut => {
                    if let Some(session) = self.session.clone() {
                        self.account_job(Job::SignOut(session));
                    }
                }
                StudioRequest::DeleteAccount { password } => {
                    if let Some(session) = self.session.clone() {
                        self.account_job(Job::Delete { session, password });
                    }
                }
                StudioRequest::Generate { kind, params, label, insert } => {
                    self.next_job += 1;
                    let id = self.next_job;
                    let state = match (&self.session, &project) {
                        (None, _) => StudioJobState::Failed("Sign in to Kalantra Studio first (Settings or the Tantra panel)".into()),
                        (_, None) => StudioJobState::Failed("Open a project first".into()),
                        (Some(session), Some(project)) => {
                            let (base, inbox, session, project) = (self.url.clone(), self.inbox.clone(), session.clone(), project.clone());
                            spawn_local(async move {
                                let report = |state: StudioJobState, cost: Option<f64>| post(&inbox, Update::Job { id, state, cost });
                                match generate(&base, &session, &project, &kind, &params, id, &inbox, &report).await {
                                    Ok(paths) => {
                                        report(StudioJobState::Fetching, None);
                                        post(&inbox, Update::Files { id, paths, insert });
                                    }
                                    Err(message) => report(StudioJobState::Failed(message), None),
                                }
                            });
                            StudioJobState::Sending
                        }
                    };
                    account.jobs.push(StudioJob { id, label, state, cost_usd: None });
                }
                StudioRequest::Call { tag, method, path, body } => self.page_request(account, &project, tag, false, move |base, token, pid| {
                    Box::pin(async move {
                        let path = with_project(&path, pid.as_deref());
                        let (status, answer) = call(&method, &format!("{base}{path}"), Some(&token), &[], body).await?;
                        if (200..300).contains(&status) { Ok(answer) } else { Err(reason(status, &answer)) }
                    })
                }),
                StudioRequest::Upload { tag, file, tags, fingerprint } => self.page_request(account, &project, tag, true, move |base, token, pid| {
                    Box::pin(async move {
                        let pid = pid.ok_or_else(|| "Open a project first".to_string())?;
                        upload(&base, &token, &pid, &file.to_string_lossy(), &tags, fingerprint.as_deref()).await
                    })
                }),
                StudioRequest::SendFile { tag, file, path } => self.page_request(account, &project, tag, false, move |base, token, pid| {
                    Box::pin(async move {
                        let path = with_project(&path, pid.as_deref());
                        let blob = file_blob(&file.to_string_lossy())?;
                        let response = http("POST", &format!("{base}{path}"), Some(&token), &[], Body::Blob(blob)).await?;
                        let (status, answer) = read_json(response).await?;
                        if (200..300).contains(&status) { Ok(answer) } else { Err(reason(status, &answer)) }
                    })
                }),
                StudioRequest::Download { tag, path, dest } => self.page_request(account, &project, tag, false, move |base, token, pid| {
                    Box::pin(async move {
                        let path = with_project(&path, pid.as_deref());
                        let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "download".into());
                        download(&format!("{base}{path}"), &token, &[], &name).await
                    })
                }),
            }
        }
        if self.waiting > 0 {
            account.state = StudioState::Busy;
        }
    }

    /// A page's request: linked first when it needs the project, answered under `tag`.
    fn page_request<F>(&mut self, account: &mut StudioAccount, project: &Option<ProjectRef>, tag: String, needs_project: bool, run: F)
    where
        F: FnOnce(String, String, Option<String>) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>>>> + 'static,
    {
        let Some(session) = self.session.clone() else {
            account.responses.insert(tag, StudioResponse::Failed("Sign in to Kalantra Studio first".into()));
            return;
        };
        let project = if needs_project || project.is_some() { project.clone() } else { None };
        let (base, inbox) = (self.url.clone(), self.inbox.clone());
        spawn_local(async move {
            let result = async {
                let pid = match &project {
                    Some(p) => {
                        let id = link_project(&base, &session, p).await?;
                        if p.saved_link.as_deref() != Some(id.as_str()) {
                            post(&inbox, Update::Linked(id.clone()));
                        }
                        Some(id)
                    }
                    None => None,
                };
                run(base.clone(), session.token.clone(), pid).await
            }
            .await;
            post(&inbox, Update::Response { tag, result });
        });
    }

    /// Applies what came back since the last frame.
    fn apply(&mut self, app: &mut kalantraApp) {
        loop {
            let next = self.inbox.borrow_mut().pop_front();
            let Some(update) = next else { break };
            match update {
                Update::Account(done) => {
                    self.waiting = self.waiting.saturating_sub(1);
                    self.finish(done, &mut app.studio);
                }
                Update::Response { tag, result } => {
                    app.studio.responses.insert(
                        tag,
                        match result {
                            Ok(v) => StudioResponse::Ok(v),
                            Err(m) => StudioResponse::Failed(m),
                        },
                    );
                }
                Update::Linked(id) => {
                    if let Err(e) = app.session.execute("kalantra.studio.setLink", json!({"backend": self.url, "projectId": id})) {
                        log::warn!("Kalantra Studio: could not save the project link: {e}");
                    }
                }
                Update::Job { id, state, cost } => {
                    if let Some(j) = app.studio.jobs.iter_mut().find(|j| j.id == id) {
                        j.state = state;
                        if cost.is_some() {
                            j.cost_usd = cost;
                        }
                    }
                }
                Update::Files { id, paths, insert } => {
                    let result = import_generated(app, &paths, insert);
                    if let Some(j) = app.studio.jobs.iter_mut().find(|j| j.id == id) {
                        j.state = match result {
                            Ok(files) => StudioJobState::Done { files },
                            Err(message) => StudioJobState::Failed(format!("Generated, but not imported: {message}")),
                        };
                    }
                }
            }
        }
        if self.waiting == 0
            && matches!(app.studio.state, StudioState::Busy)
            && let Some(s) = &self.session
        {
            app.studio.state = StudioState::SignedIn { name: s.name.clone(), email: s.email.clone() };
        }
    }

    fn finish(&mut self, done: Done, account: &mut StudioAccount) {
        match done {
            Done::SignedIn(session) => {
                account.state = StudioState::SignedIn { name: session.name.clone(), email: session.email.clone() };
                let changed = self.session.as_ref() != Some(&session);
                self.session = Some(session);
                if changed {
                    self.share_with_panel();
                }
            }
            Done::SignedOut | Done::Dropped(_) => {
                self.session = None;
                account.state = match done {
                    Done::Dropped(reason) => StudioState::Failed(reason),
                    _ => StudioState::SignedOut,
                };
                self.share_with_panel();
            }
            Done::Failed(message) => match &self.session {
                Some(s) => {
                    account.state = StudioState::SignedIn { name: s.name.clone(), email: s.email.clone() };
                    account.notice = Some(message);
                }
                None => account.state = StudioState::Failed(message),
            },
        }
    }
}

enum Job {
    Check(Session),
    SignIn { email: String, password: String },
    SignUp { name: String, email: String, password: String },
    SignOut(Session),
    Delete { session: Session, password: String },
}

async fn run_account(base: &str, job: Job) -> Done {
    let at = |path: &str| format!("{base}{path}");
    let signed_in = |result: Result<(u16, Value), String>| match result {
        Ok((200 | 201, body)) => {
            Session::from_answer(&body).map(Done::SignedIn).unwrap_or_else(|| Done::Failed("Kalantra Studio sent an answer this app does not read".into()))
        }
        Ok((status, body)) => Done::Failed(reason(status, &body)),
        Err(message) => Done::Failed(message),
    };
    match job {
        Job::Check(session) => match call("GET", &at("/api/v1/auth/me"), Some(&session.token), &[], None).await {
            Ok((200, user)) => Done::SignedIn(session.with_user(&user)),
            Ok((401 | 403, _)) => Done::Dropped("Your Kalantra Studio session ran out. Sign in again.".into()),
            Ok((status, body)) => Done::Dropped(format!("Signed out: {}", reason(status, &body))),
            Err(message) => Done::Dropped(format!("Signed out: {message}")),
        },
        Job::SignIn { email, password } => {
            signed_in(call("POST", &at("/api/v1/auth/login"), None, &[], Some(json!({"email": email, "password": password, "device": DEVICE}))).await)
        }
        Job::SignUp { name, email, password } => signed_in(
            call("POST", &at("/api/v1/auth/register"), None, &[], Some(json!({"name": name, "email": email, "password": password, "device": DEVICE}))).await,
        ),
        Job::SignOut(session) => {
            // Best effort: signed out here whatever the backend says.
            let _ = call("POST", &at(&format!("/api/v1/auth/sessions/{}/revoke", session.session_id)), Some(&session.token), &[], None).await;
            Done::SignedOut
        }
        Job::Delete { session, password } => match call("DELETE", &at("/api/v1/auth/me"), Some(&session.token), &[], Some(json!({"password": password}))).await {
            Ok((200 | 204, _)) => Done::SignedOut,
            Ok((status, body)) => Done::Failed(reason(status, &body)),
            Err(message) => Done::Failed(message),
        },
    }
}

// --- The address, the store, the project ---

/// Kalantra Studio's address for this page, if it has one.
fn discover() -> Option<String> {
    let window = web_sys::window()?;
    let clean = |url: String| {
        let url = url.trim().trim_end_matches('/').to_string();
        (url.starts_with("http://") || url.starts_with("https://")).then_some(url)
    };
    if let Ok(search) = window.location().search()
        && let Ok(params) = web_sys::UrlSearchParams::new_with_str(&search)
        && let Some(url) = params.get("studio").and_then(clean)
    {
        return Some(url);
    }
    if let Ok(setup) = js_sys::Reflect::get(&window, &"__kalantraWebStudio".into())
        && !setup.is_undefined()
        && let Some(url) = js_sys::Reflect::get(&setup, &"url".into()).ok().and_then(|u| u.as_string()).and_then(clean)
    {
        return Some(url);
    }
    let meta = window.document()?.query_selector("meta[name='kalantra-studio-url']").ok()??;
    meta.get_attribute("content").and_then(clean)
}

fn store() -> Option<web_sys::Storage> {
    web_sys::window()?.local_storage().ok()?
}
fn store_get(key: &str) -> Option<String> {
    store()?.get_item(key).ok()?
}
fn store_set(key: &str, value: &str) {
    if let Some(s) = store() {
        let _ = s.set_item(key, value);
    }
}
fn store_remove(key: &str) {
    if let Some(s) = store() {
        let _ = s.remove_item(key);
    }
}

fn project_ref(app: &mut kalantraApp, backend: &str) -> Option<ProjectRef> {
    if !app.project_open() {
        return None;
    }
    let inspect = app.session.execute("project.inspect", json!({})).ok()?;
    let name = inspect.get("name").and_then(Value::as_str).unwrap_or("Untitled").to_string();
    let path = inspect.get("path").and_then(Value::as_str);
    let key: String = path.unwrap_or(&name).chars().take(110).collect();
    let saved_link = app.session.project.studio.studio_links.get(backend).cloned();
    Some(ProjectRef { editor_id: format!("kalantra:{key}"), name, saved_link })
}

fn with_project(path: &str, project: Option<&str>) -> String {
    match project {
        Some(id) => path.replace("{project}", id),
        None => path.to_string(),
    }
}

/// Imports generated files and places them at the playhead when asked; how many were imported.
fn import_generated(app: &mut kalantraApp, paths: &[String], insert: bool) -> Result<usize, String> {
    let result = app.session.execute("file.import", json!({"paths": paths})).map_err(|e| e.to_string())?;
    let items: Vec<u64> = result
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|i| i.as_u64().or_else(|| i.get("id").and_then(Value::as_u64)))
        .collect();
    if items.is_empty() {
        return Err("the importer took none of the files".into());
    }
    if insert && app.session.active_sequence().is_some() {
        for item in &items {
            if let Err(e) = app.session.execute("timeline.place", json!({"item": item})) {
                app.ui.status = format!("Imported, but not placed on the timeline: {e}");
            }
        }
    }
    app.ui.status = format!("Imported {} generated file(s) from Kalantra Studio", items.len());
    Ok(items.len())
}

// --- fetch ---

enum Body {
    Empty,
    Json(Value),
    Blob(web_sys::Blob),
}

fn js_text(e: &JsValue) -> String {
    e.as_string().or_else(|| e.dyn_ref::<js_sys::Error>().map(|e| String::from(e.message()))).unwrap_or_else(|| format!("{e:?}"))
}

async fn http(method: &str, url: &str, token: Option<&str>, headers: &[(&str, &str)], body: Body) -> Result<web_sys::Response, String> {
    let window = web_sys::window().ok_or_else(|| "no window".to_string())?;
    let init = web_sys::RequestInit::new();
    init.set_method(method);
    let h = web_sys::Headers::new().map_err(|e| js_text(&e))?;
    if let Some(t) = token {
        h.set("authorization", &format!("Bearer {t}")).map_err(|e| js_text(&e))?;
    }
    for (k, v) in headers {
        h.set(k, v).map_err(|e| js_text(&e))?;
    }
    match body {
        Body::Empty => {}
        Body::Json(v) => {
            h.set("content-type", "application/json").map_err(|e| js_text(&e))?;
            init.set_body(&JsValue::from_str(&v.to_string()));
        }
        Body::Blob(b) => {
            h.set("content-type", "application/octet-stream").map_err(|e| js_text(&e))?;
            init.set_body(&b);
        }
    }
    init.set_headers(&h);
    let answer = JsFuture::from(window.fetch_with_str_and_init(url, &init)).await.map_err(|e| format!("Kalantra Studio could not be reached: {}", js_text(&e)))?;
    answer.dyn_into::<web_sys::Response>().map_err(|_| "Kalantra Studio sent something that is not an answer".to_string())
}

async fn read_json(response: web_sys::Response) -> Result<(u16, Value), String> {
    let status = response.status();
    let text = JsFuture::from(response.text().map_err(|e| js_text(&e))?).await.map_err(|e| js_text(&e))?;
    Ok((status, serde_json::from_str(&text.as_string().unwrap_or_default()).unwrap_or(Value::Null)))
}

/// One JSON request; `Err` is the message to show.
async fn call(method: &str, url: &str, token: Option<&str>, headers: &[(&str, &str)], body: Option<Value>) -> Result<(u16, Value), String> {
    let body = match (method, body) {
        ("GET", _) => Body::Empty,
        (_, Some(v)) => Body::Json(v),
        (_, None) => Body::Json(json!({})),
    };
    read_json(http(method, url, token, headers, body).await?).await
}

/// The backend's reason for a refusal.
fn reason(status: u16, body: &Value) -> String {
    body.pointer("/error/message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("Kalantra Studio answered {status}"))
}

async fn sleep(ms: i32) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        if let Some(w) = web_sys::window() {
            let _ = w.set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
        }
    });
    let _ = JsFuture::from(promise).await;
}

/// The backend project for the open one, as the desktop host links it.
async fn link_project(base: &str, session: &Session, project: &ProjectRef) -> Result<String, String> {
    let token = Some(session.token.as_str());
    if let Some(saved) = &project.saved_link
        && let Ok((200, _)) = call("GET", &format!("{base}/api/v1/projects/{saved}"), token, &[], None).await
    {
        return Ok(saved.clone());
    }
    let (status, list) = call("GET", &format!("{base}/api/v1/projects"), token, &[], None).await?;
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
    let (status, created) = call("POST", &format!("{base}/api/v1/projects"), token, &[], Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(reason(status, &created));
    }
    created.get("id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "Kalantra Studio made a project without an id".into())
}

// --- files ---

/// The browser file behind an editor path (opened media, or a copy the app wrote).
fn file_blob(path: &str) -> Result<web_sys::Blob, String> {
    crate::fs::blob(path).ok_or_else(|| format!("{path} is not a file this page can read"))
}

/// A file from Kalantra Studio, registered as `/files/<name>`: `{"path", "bytes"}`.
async fn download(url: &str, token: &str, headers: &[(&str, &str)], name: &str) -> Result<Value, String> {
    let response = http("GET", url, Some(token), headers, Body::Empty).await?;
    let status = response.status();
    if !(200..300).contains(&status) {
        let (_, answer) = read_json(response).await?;
        return Err(reason(status, &answer));
    }
    let blob: web_sys::Blob = JsFuture::from(response.blob().map_err(|e| js_text(&e))?)
        .await
        .map_err(|e| format!("The download stopped: {}", js_text(&e)))?
        .dyn_into()
        .map_err(|_| "The download is not a file".to_string())?;
    let bytes = blob.size() as u64;
    let path = keep(name, blob).await?;
    crate::repaint();
    Ok(json!({"path": path, "bytes": bytes}))
}

/// A downloaded file in the browser's file table: in memory when small enough (read at once, so
/// a project opens and a clip relinks straight away), else as a Blob read in chunks.
async fn keep(name: &str, blob: web_sys::Blob) -> Result<String, String> {
    let path = if blob.size() as u64 > crate::fs::KEEP_IN_MEMORY_MAX {
        crate::fs::register_blob(name, blob.clone())
    } else {
        let buffer = JsFuture::from(blob.array_buffer()).await.map_err(|e| format!("The download could not be read: {}", js_text(&e)))?;
        crate::fs::register_bytes(name, js_sys::Uint8Array::new(&buffer).to_vec())
    };
    // Kept for refresh recovery, as files the user opens are.
    crate::recovery::keep_blob(&path, blob);
    Ok(path)
}

/// The content type the library records for a file, by its extension.
fn media_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "mxf" => "application/mxf",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "aif" | "aiff" => "audio/aiff",
        "flac" => "audio/flac",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "tif" | "tiff" => "image/tiff",
        "exr" => "image/x-exr",
        _ => "application/octet-stream",
    }
}

/// A file into the project's media library, resumable as on the desktop: the upload's id is kept
/// in localStorage (per backend, project, file and size), and a stopped transfer continues from
/// what arrived.
async fn upload(base: &str, token: &str, project_id: &str, path: &str, tags: &[String], fingerprint: Option<&str>) -> Result<Value, String> {
    use std::hash::{Hash, Hasher};
    let blob = file_blob(path)?;
    let size = blob.size() as u64;
    let name = path.rsplit('/').next().unwrap_or("upload.bin").to_string();
    let uploads = format!("{base}/api/v1/projects/{project_id}/media/uploads");
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (base, project_id, path, size).hash(&mut h);
    let state = format!("kalantra.studio.upload.{:016x}", h.finish());

    let mut resume: Option<(String, u64)> = None;
    if let Some(id) = store_get(&state).filter(|s| !s.is_empty())
        && let Ok((200, answer)) = call("GET", &format!("{uploads}/{id}"), Some(token), &[], None).await
    {
        resume = Some((id, answer.get("received").and_then(Value::as_u64).unwrap_or(0)));
    }
    let (id, mut offset) = match resume {
        Some(found) => found,
        None => {
            let body = json!({"name": name, "type": media_type(path), "size": size, "tags": tags, "fingerprint": fingerprint});
            let (status, answer) = call("POST", &uploads, Some(token), &[], Some(body)).await?;
            if !(200..300).contains(&status) {
                return Err(reason(status, &answer));
            }
            let id = answer.get("upload_id").and_then(Value::as_str).ok_or_else(|| "Kalantra Studio did not open the upload".to_string())?.to_string();
            store_set(&state, &id);
            (id, 0)
        }
    };
    for _ in 0..2 {
        let rest = blob.slice_with_f64_and_f64(offset as f64, size as f64).map_err(|e| js_text(&e))?;
        let response = http("PUT", &format!("{uploads}/{id}?offset={offset}"), Some(token), &[], Body::Blob(rest))
            .await
            .map_err(|e| format!("The upload stopped (it continues from there next time): {e}"))?;
        let (status, answer) = read_json(response).await?;
        match status {
            201 => {
                store_remove(&state);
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
    Err("Kalantra Studio and this page disagree on how much of the file arrived; send it again".into())
}

// --- generation ---

/// Asks Tantra's panel to send the project snapshot to Kalantra Studio, and waits for it.
async fn send_snapshot(project_id: &str) -> Result<(), String> {
    let window = web_sys::window().ok_or_else(|| "no window".to_string())?;
    let web = js_sys::Reflect::get(&window, &"__kalantraWeb".into()).map_err(|e| js_text(&e))?;
    let send = js_sys::Reflect::get(&web, &"sendSnapshot".into())
        .ok()
        .and_then(|f| f.dyn_into::<js_sys::Function>().ok())
        // The panel sets the sender up once it is signed in and Kalantra Studio runs media jobs.
        .ok_or_else(|| "Tantra's panel has not connected media jobs to Kalantra Studio: sign in there, and check that Kalantra Studio runs media jobs (Settings, AI Provider Keys, shows what it runs)".to_string())?;
    let promise: js_sys::Promise = send.call1(&web, &JsValue::from_str(project_id)).map_err(|e| js_text(&e))?.dyn_into().map_err(|_| "the panel did not answer".to_string())?;
    JsFuture::from(promise).await.map(|_| ()).map_err(|e| format!("The project could not be sent: {}", js_text(&e)))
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

/// One generation: link, snapshot, submit, follow, download. Returns the files registered.
#[allow(clippy::too_many_arguments)]
async fn generate(
    base: &str,
    session: &Session,
    project: &ProjectRef,
    kind: &str,
    params: &Value,
    local: u64,
    inbox: &Inbox,
    report: &dyn Fn(StudioJobState, Option<f64>),
) -> Result<Vec<String>, String> {
    let project_id = link_project(base, session, project).await?;
    if project.saved_link.as_deref() != Some(project_id.as_str()) {
        post(inbox, Update::Linked(project_id.clone()));
    }
    send_snapshot(&project_id).await?;
    let token = Some(session.token.as_str());
    let headers = [("x-kalantra-project-id", project_id.as_str())];
    let stamp = js_sys::Date::now() as u64;
    let submit = json!({"kind": kind, "params": params, "projectId": project_id, "idempotencyKey": format!("kalantra-web-{stamp}-{local}")});
    let (status, mut job) = call("POST", &format!("{base}/v1/jobs"), token, &headers, Some(submit)).await?;
    if !(200..300).contains(&status) {
        return Err(reason(status, &job));
    }
    let job_id = job.get("jobId").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "Kalantra Studio did not say which job it started".to_string())?;
    // Followed for up to 20 minutes (a long video).
    for _ in 0..600 {
        let cost = job.get("estimatedCostUsd").and_then(Value::as_f64);
        match job.get("state").and_then(Value::as_str) {
            Some("succeeded") => break,
            Some("failed") => return Err(job.pointer("/error/message").and_then(Value::as_str).unwrap_or("the job failed").to_string()),
            Some("cancelled") => return Err("the job was cancelled".into()),
            _ => report(StudioJobState::Running { progress: job.get("progress").and_then(Value::as_f64).map(|p| p as f32) }, cost),
        }
        sleep(2000).await;
        let (status, next) = call("GET", &format!("{base}/v1/jobs/{job_id}"), token, &headers, None).await?;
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
    let mut paths = Vec::new();
    for (i, asset) in assets.iter().enumerate() {
        let url = format!("{base}/v1/projects/{project_id}/assets/{asset}/file");
        let response = http("GET", &url, token, &headers, Body::Empty).await?;
        if response.status() != 200 {
            return Err(format!("the generated file could not be downloaded ({})", response.status()));
        }
        let content_type = response.headers().get("content-type").ok().flatten().unwrap_or_default();
        let blob: web_sys::Blob = JsFuture::from(response.blob().map_err(|e| js_text(&e))?)
            .await
            .map_err(|e| format!("download failed: {}", js_text(&e)))?
            .dyn_into()
            .map_err(|_| "the generated file is not a file".to_string())?;
        paths.push(keep(&format!("{job_id}_{}.{}", i + 1, extension(&content_type)), blob).await?);
    }
    crate::repaint();
    Ok(paths)
}
