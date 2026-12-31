//! Signing in to Kalantra Studio (backend-ts) once for the whole app: the Home and Settings
//! pages show this state and queue requests; the host app runs them over the network and keeps
//! the session (the desktop app: `apps/kalantra/src/studio.rs`, with the token in the OS
//! credential store, shared with Tantra's panel). A host that cannot sign in leaves
//! `configured` false, and the pages say so.

/// One sign-in for the editor's pages and Tantra's panel.
#[derive(Debug, Default)]
pub struct StudioAccount {
    /// The host can sign in to Kalantra Studio (it was given the backend's address).
    pub configured: bool,
    /// Kalantra Studio's address (for links people open, such as review links).
    pub base_url: String,
    pub state: StudioState,
    /// Asked by the pages, run by the host (each frame it takes them).
    pub requests: Vec<StudioRequest>,
    /// Why the last request failed while the account stayed as it was (a refused delete).
    pub notice: Option<String>,
    /// Media generated on Kalantra Studio from the Generative page, newest last.
    pub jobs: Vec<StudioJob>,
    /// The latest answer to each page's `Call` or `Upload`, by its tag.
    pub responses: std::collections::HashMap<String, StudioResponse>,
    /// The editing lock kept on the open project (Collab page): while on, it is renewed every
    /// `LOCK_RENEW`; it lapses on Kalantra Studio `LOCK_TTL_SECONDS` after the last renewal.
    pub editing: bool,
    last_lock_beat: Option<web_time::Instant>,
    /// Actions Tantra's panel started (`panels::kalantra::studio_actions`), by ticket.
    pub actions: std::collections::HashMap<String, crate::panels::kalantra::studio_actions::ActionState>,
    /// The last ticket number handed out.
    pub next_action: u64,
}

/// The editing lock's name on Kalantra Studio (one lock for the whole project).
pub const EDIT_LOCK_KEY: &str = "project";
/// The answer to the latest lock renewal ("Locked by …" when someone else holds it).
pub const EDIT_LOCK_TAG: &str = "collab.lock";
pub const LOCK_TTL_SECONDS: u64 = 180;
pub const LOCK_RENEW: std::time::Duration = std::time::Duration::from_secs(60);

/// An answer from Kalantra Studio to a page's request.
#[derive(Debug, Clone, PartialEq)]
pub enum StudioResponse {
    Pending,
    Ok(serde_json::Value),
    Failed(String),
}

/// A generation on Kalantra Studio (backend-ts media jobs), followed until its files are in the project.
#[derive(Debug, Clone, PartialEq)]
pub struct StudioJob {
    /// This app's number for it (the backend's job id comes later).
    pub id: u64,
    /// What was asked, for the list.
    pub label: String,
    pub state: StudioJobState,
    /// The backend's estimate, when it gave one.
    pub cost_usd: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum StudioJobState {
    /// Linking the project and sending the job.
    Sending,
    Running {
        progress: Option<f32>,
    },
    /// The files are being downloaded and imported.
    Fetching,
    /// Imported into the project (and placed on the timeline when asked).
    Done {
        files: usize,
    },
    Failed(String),
}

impl StudioJobState {
    pub fn finished(&self) -> bool {
        matches!(self, Self::Done { .. } | Self::Failed(_))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum StudioState {
    #[default]
    SignedOut,
    /// A request is on its way.
    Busy,
    SignedIn {
        name: String,
        email: String,
    },
    /// The last request failed: the backend's message, or why it could not be reached.
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StudioRequest {
    SignIn {
        email: String,
        password: String,
    },
    SignUp {
        name: String,
        email: String,
        password: String,
    },
    SignOut,
    /// Deleting the account asks for the password again.
    DeleteAccount {
        password: String,
    },
    /// A media job on Kalantra Studio (`kind` and `params` as in tantra-contracts' jobs): the
    /// open project is linked first; the files are imported, and placed at the playhead with `insert`.
    Generate {
        kind: String,
        params: serde_json::Value,
        label: String,
        insert: bool,
    },
    /// A backend request for a page (Review, Collab, Media, Settings), answered in `responses`
    /// under `tag`. `{project}` in `path` is the open project's linked backend project.
    Call {
        tag: String,
        method: String,
        path: String,
        body: Option<serde_json::Value>,
    },
    /// A file sent to the linked project's media library, with `tags` (e.g. "review") and the
    /// editor's content fingerprint of it (so teammates' copies are recognised by content).
    /// Resumable: a stopped upload continues where it stopped.
    Upload {
        tag: String,
        file: std::path::PathBuf,
        tags: Vec<String>,
        fingerprint: Option<String>,
    },
    /// A file sent as the request body to `path` (`POST`; `{project}` as in `Call`), such as a
    /// project file saved as a revision.
    SendFile {
        tag: String,
        file: std::path::PathBuf,
        path: String,
    },
    /// A file from `path` saved at `dest`; answered with `{"path": dest}`.
    Download {
        tag: String,
        path: String,
        dest: std::path::PathBuf,
    },
}

impl StudioAccount {
    pub fn signed_in(&self) -> Option<(&str, &str)> {
        match &self.state {
            StudioState::SignedIn { name, email } => Some((name, email)),
            _ => None,
        }
    }

    pub fn busy(&self) -> bool {
        self.state == StudioState::Busy
            || self
                .requests
                .iter()
                .any(|r| matches!(r, StudioRequest::SignIn { .. } | StudioRequest::SignUp { .. } | StudioRequest::SignOut | StudioRequest::DeleteAccount { .. }))
    }

    /// Queues `request` for the host, unless one is already on its way (generations run side by side).
    pub fn ask(&mut self, request: StudioRequest) {
        if let StudioRequest::Call { tag, .. } | StudioRequest::Upload { tag, .. } | StudioRequest::SendFile { tag, .. } | StudioRequest::Download { tag, .. } = &request {
            self.responses.insert(tag.clone(), StudioResponse::Pending);
            self.requests.push(request);
            return;
        }
        if matches!(request, StudioRequest::Generate { .. }) {
            self.requests.push(request);
            return;
        }
        if !self.busy() {
            self.notice = None;
            self.requests.push(request);
        }
    }

    /// Starts or ends the editing lock on the open project (released at once when ended).
    pub fn set_editing(&mut self, on: bool) {
        if on == self.editing {
            return;
        }
        self.editing = on;
        self.last_lock_beat = None;
        if !on {
            self.responses.remove(EDIT_LOCK_TAG);
            self.ask(StudioRequest::Call {
                tag: "collab.unlock".into(),
                method: "DELETE".into(),
                path: format!("/api/v1/projects/{{project}}/locks/{EDIT_LOCK_KEY}"),
                body: None,
            });
        }
    }

    /// Each frame: renews the editing lock when it is due (and the last renewal has answered).
    pub fn heartbeat(&mut self, now: web_time::Instant) {
        if !self.editing || !self.connected() || matches!(self.responses.get(EDIT_LOCK_TAG), Some(StudioResponse::Pending)) {
            return;
        }
        if self.last_lock_beat.is_some_and(|at| now.duration_since(at) < LOCK_RENEW) {
            return;
        }
        self.last_lock_beat = Some(now);
        self.ask(StudioRequest::Call {
            tag: EDIT_LOCK_TAG.into(),
            method: "POST".into(),
            path: "/api/v1/projects/{project}/locks".into(),
            body: Some(serde_json::json!({"resource_key": EDIT_LOCK_KEY, "ttl_seconds": LOCK_TTL_SECONDS})),
        });
    }

    /// What the account line says now.
    /// Whether pages can talk to Kalantra Studio now.
    pub fn connected(&self) -> bool {
        self.configured && self.signed_in().is_some()
    }

    /// The latest answer under `tag`.
    pub fn response(&self, tag: &str) -> Option<&StudioResponse> {
        self.responses.get(tag)
    }

    pub fn summary(&self) -> String {
        if !self.configured {
            return "Kalantra Studio is not set up in this app (no backend address). Sign in to it in the Tantra panel.".into();
        }
        if let Some(notice) = &self.notice {
            return notice.clone();
        }
        match &self.state {
            StudioState::SignedOut => "Not signed in to Kalantra Studio".into(),
            StudioState::Busy => "Talking to Kalantra Studio…".into(),
            StudioState::SignedIn { name, email } => format!("Signed in to Kalantra Studio as {name} ({email})"),
            StudioState::Failed(message) => message.clone(),
        }
    }
}

/// Where the pages keep files they fetch from Kalantra Studio (revisions, library media):
/// Documents/Kalantra on the desktop, `/studio` in the browser's file table on the web (the
/// engine's services say which).
pub fn files_dir(session: &kalantra_engine::Session) -> std::path::PathBuf {
    match session.services.documents_dir() {
        Some(documents) => std::path::PathBuf::from(documents).join("Kalantra"),
        None => std::path::PathBuf::from("/studio"),
    }
}

/// A scratch file for something sent to Kalantra Studio (a revision's project copy): the system's
/// temp folder on the desktop, `/studio/tmp` on the web (written there, never offered as a download).
pub fn scratch_file(name: &str) -> std::path::PathBuf {
    #[cfg(target_arch = "wasm32")]
    return std::path::PathBuf::from("/studio/tmp").join(name);
    #[cfg(not(target_arch = "wasm32"))]
    std::env::temp_dir().join(name)
}

/// The size of a file the editor can read (a disk file on the desktop, a browser file on the web).
pub fn file_size(session: &kalantra_engine::Session, path: &std::path::Path) -> Option<u64> {
    session.services.file_size(&path.to_string_lossy()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_once_while_a_request_is_on_its_way() {
        let mut account = StudioAccount { configured: true, ..Default::default() };
        account.ask(StudioRequest::SignOut);
        account.ask(StudioRequest::SignOut);
        assert_eq!(account.requests, vec![StudioRequest::SignOut]);
        account.requests.clear();
        account.state = StudioState::Busy;
        account.ask(StudioRequest::SignOut);
        assert!(account.requests.is_empty());
    }

    #[test]
    fn renews_the_editing_lock_when_due_and_releases_it() {
        let mut account = StudioAccount { configured: true, ..Default::default() };
        account.state = StudioState::SignedIn { name: "Maya".into(), email: "maya@studio.example".into() };
        let t0 = web_time::Instant::now();
        account.heartbeat(t0);
        assert!(account.requests.is_empty(), "nothing while editing is off");

        account.set_editing(true);
        account.heartbeat(t0);
        assert!(matches!(&account.requests[..], [StudioRequest::Call { method, .. }] if method == "POST"));
        account.heartbeat(t0 + LOCK_RENEW * 2);
        assert_eq!(account.requests.len(), 1, "not again while the renewal is unanswered");

        account.responses.insert(EDIT_LOCK_TAG.into(), StudioResponse::Ok(serde_json::Value::Null));
        account.heartbeat(t0 + LOCK_RENEW / 2);
        assert_eq!(account.requests.len(), 1, "not before it is due");
        account.heartbeat(t0 + LOCK_RENEW);
        assert_eq!(account.requests.len(), 2);

        account.set_editing(false);
        assert!(matches!(account.requests.last(), Some(StudioRequest::Call { method, path, .. }) if method == "DELETE" && path.ends_with("/locks/project")));
        assert!(account.response(EDIT_LOCK_TAG).is_none());
    }

    #[test]
    fn says_where_it_stands() {
        let mut account = StudioAccount::default();
        assert!(account.summary().starts_with("Kalantra Studio is not set up"));
        account.configured = true;
        account.state = StudioState::SignedIn { name: "Maya".into(), email: "maya@studio.example".into() };
        assert_eq!(account.summary(), "Signed in to Kalantra Studio as Maya (maya@studio.example)");
        assert_eq!(account.signed_in(), Some(("Maya", "maya@studio.example")));
    }
}
