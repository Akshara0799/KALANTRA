//! Tantra, the AI editing assistant, in the desktop editor (docs/tantra/adr/0012-one-panel-web-and-desktop.md).
//!
//! The panel is the same TypeScript bundle the web app loads (`apps/tantra-kalantra`), shown in a
//! child web view; this is the one web view `AGENTS.md` allows. It is a dock panel of the editor
//! (`PanelKind::Tantra`, `kalantra_ui_egui::panels::tantra`, docs/tantra/PANEL_PLAN.md): after each
//! frame the web view is moved over the rectangle the dock gave the panel, and hidden while the
//! panel is closed, behind another tab, on another page, or covered by something egui drew (a
//! menu, popup, dialog, tooltip or floating window), since a web view is drawn above egui.
//!
//! The page reaches the editor through the web view's message channel
//! (`apps/tantra-kalantra/src/desktop-bridge.ts` is the other half):
//! - `{id, command, params}` from the page becomes an `engine.execute` control request, exactly as
//!   the web app's `window.kalantra.execute` and the control channel send it; the answer goes back
//!   as `window.__kalantraDesktop.reply(id, ok, value)`;
//! - `tantra.importFile {name, data}` (base64) writes the file under the data folder and imports it
//!   with `file.import` (generated media, test media);
//! - after a frame in which the revision, the document or the clip selection changed, the page gets
//!   `kalantra:changed`, as on the web;
//! - `GET /media/<item>` answers the file of that media item of the open project (and nothing
//!   else), so the panel can send a clip to the media service for clean-up or transcription.
//!
//! The panel bundle is built into the executable (build.rs, `tantra_panel`). The folder
//! `KALANTRA_TANTRA_PANEL` replaces it; a development build prefers `apps/tantra-kalantra/dist`
//! in the source tree, so a new panel build needs no relink; `tantra/` beside the executable is
//! the last place looked. Without any of them there is no panel.
//! `KALANTRA_TANTRA_MODEL=gateway` makes the panel use the model gateway instead of the demo model;
//! `KALANTRA_TANTRA_DEVTOOLS_PORT` opens the web view's DevTools protocol on that port, and
//! `KALANTRA_TANTRA_BROWSER_ARGS` adds Chromium switches (tests: a fake microphone for voice).
//!
//! Keyboard (AGENTS.md rule 21: the panel is reachable and never keeps the keyboard):
//! - Ctrl+Alt+Shift+T (Cmd on macOS) in the editor moves the keyboard to the panel's message box,
//!   opening the panel first (on the Edit page, its tab in front); in the panel it moves the
//!   keyboard back, as F6 and Shift+F6 there do (desktop-bridge.ts);
//! - Ctrl+Alt+Shift+H, in either, closes or opens the panel;
//! - a click in the editor takes the keyboard back (Windows leaves it in the web view otherwise).
//! Both chords are free in every editor shortcut preset (`kalantra_engine::shortcut_presets`).

use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use eframe::egui;
use kalantra_ui_egui::panels::tantra;
use kalantra_ui_egui::{ControlRequest, kalantraApp};

use crate::studio::{ProjectRef, StudioHost};
use serde_json::{Value, json};
use wry::dpi::{PhysicalPosition, PhysicalSize};
use wry::http::{Request, Response, header::CONTENT_TYPE};
use wry::raw_window_handle::HasWindowHandle;
use wry::{Rect, WebContext, WebView, WebViewBuilder};

const IMPORT_COMMAND: &str = "tantra.importFile";

/// The panel bundle built into the executable (`FILES`: name and bytes; empty when it was not built).
mod built {
    include!(concat!(env!("OUT_DIR"), "/tantra_panel.rs"));
}

/// The page the web view opens: the panel bundle's stylesheet and script.
const INDEX: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"dark\">\
<title>Tantra</title><link rel=\"stylesheet\" href=\"/tantra/tantra-panel.css\"></head>\
<body style=\"margin:0;background:#0c0e12\"><script type=\"module\" src=\"/tantra/tantra-panel.js\"></script></body></html>";

/// Where the panel's files come from.
enum Bundle {
    Folder(PathBuf),
    Built,
}

impl Bundle {
    fn read(&self, name: &str) -> Option<Cow<'static, [u8]>> {
        match self {
            Bundle::Folder(dir) => std::fs::read(dir.join(name)).ok().map(Cow::Owned),
            Bundle::Built => built::FILES.iter().find(|(n, _)| *n == name).map(|(_, bytes)| Cow::Borrowed(*bytes)),
        }
    }
}

/// The panel to show, if there is one.
fn bundle() -> Option<Bundle> {
    let has_panel = |d: &Path| d.join("tantra-panel.js").is_file();
    if let Some(dir) = std::env::var_os("KALANTRA_TANTRA_PANEL").map(PathBuf::from) {
        return has_panel(&dir).then_some(Bundle::Folder(dir));
    }
    let source_tree = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tantra-kalantra/dist");
    if cfg!(debug_assertions) && has_panel(&source_tree) {
        return Some(Bundle::Folder(source_tree));
    }
    if built::FILES.iter().any(|(name, _)| *name == "tantra-panel.js") {
        return Some(Bundle::Built);
    }
    let beside_exe = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|d| d.join("tantra")));
    [beside_exe, Some(source_tree)].into_iter().flatten().find(|d| has_panel(d)).map(Bundle::Folder)
}

/// Largest media file `/media/<item>` hands to the page, in bytes.
const MAX_MEDIA_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// The files of the open project's media items, by item id (`/media/<item>`).
type MediaFiles = Arc<Mutex<HashMap<u64, PathBuf>>>;

/// The type of a media file, for the page and the media service.
fn media_mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("m4a" | "aac") => "audio/mp4",
        Some("flac") => "audio/flac",
        Some("ogg") => "audio/ogg",
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("webm") => "video/webm",
        _ => "application/octet-stream",
    }
}

/// The custom protocol: the generated page, files of the bundle by name (no folders), and the
/// files of the open project's media items (`/media/<item>`).
fn serve(bundle: &Bundle, media: &MediaFiles, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path();
    let respond = |status: u16, mime: &str, body: Cow<'static, [u8]>| {
        Response::builder().status(status).header(CONTENT_TYPE, mime).body(body).unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
    };
    if path == "/" || path == "/index.html" {
        return respond(200, "text/html; charset=utf-8", Cow::Borrowed(INDEX.as_bytes()));
    }
    if let Some(item) = path.strip_prefix("/media/") {
        let file = item.parse::<u64>().ok().and_then(|id| media.lock().ok().and_then(|m| m.get(&id).cloned()));
        let Some(file) = file else { return respond(404, "text/plain; charset=utf-8", Cow::Borrowed(b"no such media item")) };
        if std::fs::metadata(&file).map(|m| m.len() > MAX_MEDIA_BYTES).unwrap_or(false) {
            return respond(413, "text/plain; charset=utf-8", Cow::Borrowed(b"the media file is too large to send"));
        }
        return match std::fs::read(&file) {
            Ok(bytes) => respond(200, media_mime(&file), Cow::Owned(bytes)),
            Err(e) => respond(404, "text/plain; charset=utf-8", Cow::Owned(format!("cannot read the media file: {e}").into_bytes())),
        };
    }
    let name = path.trim_start_matches('/').trim_start_matches("tantra/");
    let safe = !name.is_empty() && !name.contains(['/', '\\']) && !name.starts_with('.');
    let mime = match Path::new(name).extension().and_then(|e| e.to_str()) {
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("md") => "text/markdown; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    };
    match safe.then(|| bundle.read(name)).flatten() {
        Some(bytes) => respond(200, mime, bytes),
        None => respond(404, "text/plain; charset=utf-8", Cow::Borrowed(b"not found")),
    }
}

/// A call from the page waiting for the editor's answer.
struct Pending {
    id: Value,
    reply: Receiver<Value>,
    /// `tantra.importFile`: the file written, added to the answer.
    path: Option<String>,
}

pub struct TantraPanel {
    webview: WebView,
    _context: WebContext,
    inbox: Arc<Mutex<VecDeque<String>>>,
    media: MediaFiles,
    control: Sender<ControlRequest>,
    pending: Vec<Pending>,
    imports: PathBuf,
    /// The page asked to close or open the panel (its Ctrl+Alt+Shift+H), done by the app.
    toggle_pending: bool,
    last: Option<(u64, u64, Vec<u64>)>,
    bounds: Option<(i32, i32, u32, u32)>,
    imported: u64,
    /// The editor handed the panel the keyboard; done once the web view is shown.
    focus_pending: bool,
    /// Kalantra Studio sessions the page reported (it signed in, refreshed or signed out): for the app.
    studio_from_page: Vec<Option<String>>,
    /// The page's answers to `send_snapshot` (ticket, sent or why not).
    snapshots_sent: Vec<(u64, Result<(), String>)>,
}

impl TantraPanel {
    /// The panel in `window`, or None when the bundle is missing or the web view cannot start
    /// (logged; the editor runs without it).
    /// `studio`: Kalantra Studio's address and saved session (`studio::StudioHost::panel_setup`),
    /// handed to the page before it loads, so the panel uses the app's sign-in.
    pub fn new(
        window: &impl HasWindowHandle,
        ctx: &egui::Context,
        control: Sender<ControlRequest>,
        data_dir: Option<PathBuf>,
        studio: Option<Value>,
    ) -> Option<Self> {
        let Some(bundle) = bundle() else {
            log::info!("Tantra panel not built (pnpm --filter @kalantra/tantra-kalantra build): no panel");
            return None;
        };
        let base = data_dir.unwrap_or_else(std::env::temp_dir).join("tantra");
        let imports = base.join("imports");
        let mut context = WebContext::new(Some(base.join("webview")));
        let inbox = Arc::new(Mutex::new(VecDeque::new()));
        let media: MediaFiles = Arc::default();
        let served = media.clone();
        let (queue, wake) = (inbox.clone(), ctx.clone());
        let model = std::env::var("KALANTRA_TANTRA_MODEL").ok().filter(|m| m == "gateway").map(|_| "?tantraModel=gateway").unwrap_or("");
        let url =
            if cfg!(target_os = "windows") { format!("http://tantra.localhost/index.html{model}") } else { format!("tantra://localhost/index.html{model}") };
        #[allow(unused_mut)]
        let mut builder = WebViewBuilder::new_with_web_context(&mut context)
            .with_custom_protocol("tantra".into(), move |_, request| serve(&bundle, &served, &request))
            .with_ipc_handler(move |request: Request<String>| {
                if let Ok(mut q) = queue.lock() {
                    q.push_back(request.into_body());
                }
                wake.request_repaint();
            })
            .with_devtools(cfg!(debug_assertions))
            .with_bounds(Rect { position: PhysicalPosition::new(0, 0).into(), size: PhysicalSize::new(1u32, 1u32).into() })
            .with_url(url);
        if let Some(setup) = studio {
            builder = builder.with_initialization_script(format!("window.__kalantraStudio = {setup};"));
        }
        #[cfg(target_os = "windows")]
        {
            // Tests only: the DevTools port, and extra Chromium switches (a fake microphone that
            // plays a file, for the voice test). Unset, the web view keeps wry's defaults.
            let port = std::env::var("KALANTRA_TANTRA_DEVTOOLS_PORT").ok().and_then(|p| p.parse::<u16>().ok());
            let extra = std::env::var("KALANTRA_TANTRA_BROWSER_ARGS").ok().filter(|a| !a.trim().is_empty());
            if port.is_some() || extra.is_some() {
                use wry::WebViewBuilderExtWindows as _;
                let args = [port.map(|p| format!("--remote-debugging-port={p}")), extra].into_iter().flatten().collect::<Vec<_>>().join(" ");
                builder = builder.with_additional_browser_args(args);
            }
        }
        match builder.build_as_child(window) {
            Ok(webview) => Some(Self {
                webview,
                _context: context,
                inbox,
                media,
                control,
                pending: Vec::new(),
                imports,
                toggle_pending: false,
                last: None,
                // the web view starts as a 1 px child at the corner: hidden on the first frame
                bounds: Some((0, 0, 1, 1)),
                imported: 0,
                focus_pending: false,
                studio_from_page: Vec::new(),
                snapshots_sent: Vec::new(),
            }),
            Err(e) => {
                log::warn!("Tantra panel unavailable: the web view did not start: {e}");
                None
            }
        }
    }

    /// Gives the keyboard back to the editor's window. Windows does not move focus out of the web
    /// view when the user clicks the parent window, so the editor's shortcuts would stay dead.
    fn release_focus(&self) {
        if let Err(e) = self.webview.focus_parent() {
            log::debug!("tantra panel: could not return focus to the editor: {e}");
        }
    }

    /// Moves the web view over `rect` (the panel's body, in points), or hides it (`None`). A panel
    /// that is no longer open (`!open`) also gives the keyboard back, so the editor's shortcuts
    /// work; one only covered for a moment (a tooltip, a menu) keeps it.
    fn place(&mut self, rect: Option<egui::Rect>, pixels_per_point: f32, open: bool) {
        let px = |v: f32| (v * pixels_per_point).round();
        let bounds = rect.map(|r| (px(r.min.x) as i32, px(r.min.y) as i32, px(r.width()).max(1.0) as u32, px(r.height()).max(1.0) as u32));
        if self.bounds != bounds {
            log::debug!("tantra panel: {rect:?} pt at {pixels_per_point} px/pt -> {bounds:?} px");
            match bounds {
                Some((x, y, w, h)) => {
                    let _ = self.webview.set_bounds(Rect { position: PhysicalPosition::new(x, y).into(), size: PhysicalSize::new(w, h).into() });
                    let _ = self.webview.set_visible(true);
                }
                None => {
                    let _ = self.webview.set_visible(false);
                    if !open {
                        self.release_focus();
                    }
                }
            }
            self.bounds = bounds;
        }
        if self.focus_pending && bounds.is_some() {
            self.focus_pending = false;
            if let Err(e) = self.webview.focus() {
                log::debug!("tantra panel: could not take the keyboard: {e}");
            }
            let _ = self.webview.evaluate_script("window.__kalantraDesktop && window.__kalantraDesktop.focusPanel && window.__kalantraDesktop.focusPanel();");
        }
    }

    /// A key the page sent back to the editor (desktop-bridge.ts, `hostKeyAction`).
    fn host_action(&mut self, action: &str) {
        match action {
            "focusEditor" => self.release_focus(),
            "hidePanel" => self.toggle_pending = true,
            other => log::debug!("tantra panel: unknown host action {other:?}"),
        }
    }

    fn reply(&self, id: &Value, ok: bool, value: &Value) {
        let js = format!("window.__kalantraDesktop && window.__kalantraDesktop.reply({id}, {ok}, {value});");
        if let Err(e) = self.webview.evaluate_script(&js) {
            log::warn!("Tantra panel: could not answer the page: {e}");
        }
    }

    fn request(&mut self, id: Value, command: &str, params: Value, path: Option<String>) {
        let (req, reply) = ControlRequest::new("engine.execute", json!({"command": command, "params": params}));
        if self.control.send(req).is_err() {
            self.reply(&id, false, &json!("the editor is not taking requests"));
            return;
        }
        self.pending.push(Pending { id, reply, path });
    }

    /// `tantra.importFile`: writes the file and asks the editor to import it.
    fn import(&mut self, id: Value, params: &Value) {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("import.bin");
        let safe: String = name.chars().map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).collect();
        let bytes = params.get("data").and_then(Value::as_str).map(|d| base64::engine::general_purpose::STANDARD.decode(d));
        let Some(Ok(bytes)) = bytes else {
            self.reply(&id, false, &json!("invalid parameters for `tantra.importFile`: need `data` in base64"));
            return;
        };
        self.imported += 1;
        // A folder per import keeps the file's own name, which the bin shows.
        let folder = self.imports.join(format!("{}-{}", std::process::id(), self.imported));
        let file = folder.join(&safe);
        let written = std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&file, &bytes));
        if let Err(e) = written {
            self.reply(&id, false, &json!(format!("{}: {e}", file.display())));
            return;
        }
        let path = file.to_string_lossy().into_owned();
        self.request(id, "file.import", json!({"paths": [path.clone()]}), Some(path));
    }

    /// Which file each media item of the open project reads (the original, not a proxy).
    fn share_media_files(&self, app: &kalantraApp) {
        let files: HashMap<u64, PathBuf> = app
            .session
            .project
            .items
            .iter()
            .filter_map(|(id, item)| match &item.as_media()?.media {
                kalantra_project::MediaRef::File { path } => Some((id.0, PathBuf::from(path))),
                kalantra_project::MediaRef::Generator(_) => None,
            })
            .collect();
        if let Ok(mut shared) = self.media.lock() {
            *shared = files;
        }
    }

    /// Sessions the page reported since the last call (`None`: it signed out).
    pub fn take_studio_sessions(&mut self) -> Vec<Option<String>> {
        std::mem::take(&mut self.studio_from_page)
    }

    /// The Generative page's job needs the project on Kalantra Studio: the page sends its snapshot.
    pub fn send_snapshot(&self, ticket: u64, project_id: &str) -> Result<(), String> {
        let id = serde_json::to_string(project_id).unwrap_or_default();
        let js = format!(
            "if (window.__kalantraDesktop && window.__kalantraDesktop.sendSnapshot) window.__kalantraDesktop.sendSnapshot({id}, {ticket}); else window.ipc.postMessage(JSON.stringify({{host: 'snapshot', ticket: {ticket}, ok: false, error: 'Tantra\\'s panel has not connected media jobs to Kalantra Studio: sign in there, and check that Kalantra Studio runs media jobs (Settings, AI Provider Keys, shows what it runs)'}}));"
        );
        self.webview.evaluate_script(&js).map_err(|e| e.to_string())
    }

    /// The page's answers to `send_snapshot` since the last call.
    pub fn take_snapshot_answers(&mut self) -> Vec<(u64, Result<(), String>)> {
        std::mem::take(&mut self.snapshots_sent)
    }

    /// The app signed in or out (Home or Settings page): the panel follows.
    pub fn set_studio_session(&self, session: Option<&str>) {
        let arg = serde_json::to_string(&session).unwrap_or_else(|_| "null".into());
        let js = format!("window.__kalantraDesktop && window.__kalantraDesktop.studioSession && window.__kalantraDesktop.studioSession({arg});");
        if let Err(e) = self.webview.evaluate_script(&js) {
            log::warn!("tantra panel: could not hand over the Kalantra Studio session: {e}");
        }
    }

    /// Each frame: the page's calls go to the editor, answers go back, and the page hears of changes.
    pub fn pump(&mut self, app: &kalantraApp) {
        let messages: Vec<String> = self.inbox.lock().map(|mut q| q.drain(..).collect()).unwrap_or_default();
        for message in messages {
            let Ok(call) = serde_json::from_str::<Value>(&message) else { continue };
            if let Some(action) = call.get("host").and_then(Value::as_str) {
                if action == "studioSession" {
                    self.studio_from_page.push(call.get("session").and_then(Value::as_str).map(str::to_string));
                } else if action == "snapshot" {
                    let ticket = call.get("ticket").and_then(Value::as_u64).unwrap_or_default();
                    let ok = call.get("ok").and_then(Value::as_bool) == Some(true);
                    let why = call.get("error").and_then(Value::as_str).unwrap_or("the panel could not send the project").to_string();
                    self.snapshots_sent.push((ticket, if ok { Ok(()) } else { Err(why) }));
                } else {
                    self.host_action(action);
                }
                continue;
            }
            let id = call.get("id").cloned().unwrap_or(Value::Null);
            let command = call.get("command").and_then(Value::as_str).unwrap_or_default().to_string();
            let params = call.get("params").cloned().unwrap_or_else(|| json!({}));
            if command == IMPORT_COMMAND {
                self.import(id, &params);
            } else {
                self.request(id, &command, params, None);
            }
        }
        let mut waiting = Vec::new();
        for p in std::mem::take(&mut self.pending) {
            match p.reply.try_recv() {
                Ok(answer) => {
                    let ok = answer.get("ok").and_then(Value::as_bool) == Some(true);
                    let mut value =
                        if ok { answer.get("result").cloned().unwrap_or(Value::Null) } else { answer.get("error").cloned().unwrap_or(json!("error")) };
                    if let (true, Some(path)) = (ok, &p.path) {
                        // `file.import`'s answer, plus where the file went
                        value = match value {
                            Value::Object(mut m) => {
                                m.insert("path".into(), json!(path));
                                Value::Object(m)
                            }
                            other => json!({"result": other, "path": path}),
                        };
                    }
                    self.reply(&p.id, ok, &value);
                }
                Err(TryRecvError::Empty) => waiting.push(p),
                Err(TryRecvError::Disconnected) => self.reply(&p.id, false, &json!("the editor dropped the request")),
            }
        }
        self.pending = waiting;
        let s = &app.session;
        let now = (s.revision, s.document_epoch, s.state.selection.iter().map(|c| c.0).collect::<Vec<_>>());
        if self.last.as_ref() != Some(&now) {
            if self.last.is_some() {
                let detail = json!({"revision": now.0, "documentEpoch": now.1, "selection": now.2});
                let _ = self.webview.evaluate_script(&format!("window.dispatchEvent(new CustomEvent('kalantra:changed', {{detail: {detail}}}));"));
            }
            self.last = Some(now);
            self.share_media_files(app);
        }
    }
}

/// The open project as the Studio host links it: its name, path and saved link for `backend`.
fn project_ref(app: &mut kalantraApp, backend: &str) -> Option<ProjectRef> {
    if !app.project_open() {
        return None;
    }
    let inspect = app.session.execute("project.inspect", json!({})).ok()?;
    let name = inspect.get("name").and_then(Value::as_str).unwrap_or("Untitled");
    let path = inspect.get("path").and_then(Value::as_str);
    let saved = app.session.project.studio.studio_links.get(backend).cloned();
    Some(ProjectRef::new(name, path, saved))
}

/// Imports generated files into the project, and places them at the playhead when asked.
/// Returns how many files were imported.
fn import_generated(app: &mut kalantraApp, paths: &[std::path::PathBuf], insert: bool) -> Result<usize, String> {
    let paths: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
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

/// The desktop app: the editor, with Tantra's web view drawn in its dock panel when there is one.
pub struct DesktopApp {
    pub inner: kalantraApp,
    pub panel: Option<TantraPanel>,
    /// Kalantra Studio sign-in for the pages and the panel (with `KALANTRA_STUDIO_URL`).
    pub studio: Option<StudioHost>,
}

impl DesktopApp {
    pub fn new(mut inner: kalantraApp, panel: Option<TantraPanel>, studio: Option<StudioHost>) -> Self {
        inner.tantra_host = panel.is_some();
        if let Some(studio) = &studio {
            studio.start(&mut inner.studio);
        }
        Self { inner, panel, studio }
    }
}

impl eframe::App for DesktopApp {
    /// The panel's keys (module docs).
    fn raw_input_hook(&mut self, ctx: &egui::Context, raw_input: &mut egui::RawInput) {
        if let Some(panel) = &mut self.panel {
            let chord = |e: &egui::Event, wanted: egui::Key| matches!(e, egui::Event::Key { key, modifiers, .. } if *key == wanted && modifiers.command && modifiers.alt && modifiers.shift);
            let pressed = |key: egui::Key| raw_input.events.iter().any(|e| matches!(e, egui::Event::Key { pressed: true, .. }) && chord(e, key));
            let (enter, toggle) = (pressed(egui::Key::T), pressed(egui::Key::H));
            // The editor never sees these chords (or their key releases).
            raw_input.events.retain(|e| !chord(e, egui::Key::T) && !chord(e, egui::Key::H));
            if toggle {
                tantra::toggle(&mut self.inner);
                panel.focus_pending = false;
            }
            if enter {
                if tantra::open(&mut self.inner) {
                    panel.focus_pending = true;
                } else {
                    log::info!("Tantra panel: open a project first (Tantra is on the Edit page)");
                }
            }
            // The editor only gets presses outside the web view: one means the user is working there now.
            if raw_input.events.iter().any(|e| matches!(e, egui::Event::PointerButton { pressed: true, .. })) {
                panel.release_focus();
            }
        }
        self.inner.raw_input_hook(ctx, raw_input);
    }

    fn logic(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        self.inner.logic(ctx, frame);
        if let Some(panel) = &mut self.panel {
            panel.pump(&self.inner);
            if std::mem::take(&mut panel.toggle_pending) {
                tantra::toggle(&mut self.inner);
            }
        }
        // One sign-in: the panel's changes reach the pages, the pages' reach the panel.
        if let Some(studio) = &mut self.studio {
            if let Some(panel) = &mut self.panel {
                for session in panel.take_studio_sessions() {
                    studio.from_panel(session, &mut self.inner.studio);
                }
                for (ticket, result) in panel.take_snapshot_answers() {
                    studio.snapshot_answer(ticket, result);
                }
            }
            // The open project, for a generation asked on the Generative page (linked first).
            // The editing lock (Collab page) is renewed when due.
            self.inner.studio.heartbeat(std::time::Instant::now());
            // Tantra's Studio actions move on whichever page is showing.
            kalantra_ui_egui::panels::kalantra::studio_actions::tick(&mut self.inner);
            let wants_project = self.inner.studio.requests.iter().any(|r| {
                use kalantra_ui_egui::studio::StudioRequest as R;
                match r {
                    R::Generate { .. } | R::Upload { .. } => true,
                    R::Call { path, .. } | R::SendFile { path, .. } | R::Download { path, .. } => path.contains("{project}"),
                    _ => false,
                }
            });
            let project = wants_project.then(|| project_ref(&mut self.inner, studio.url())).flatten();
            let events = studio.pump(&mut self.inner.studio, project.as_ref());
            if let (Some(change), Some(panel)) = (events.panel_session, &self.panel) {
                panel.set_studio_session(change.as_deref());
            }
            for (ticket, project_id) in events.snapshot_requests {
                let sent = match &self.panel {
                    Some(panel) => panel.send_snapshot(ticket, &project_id),
                    None => Err("Tantra's panel is needed to send the project to Kalantra Studio".into()),
                };
                if let Err(e) = sent {
                    studio.snapshot_answer(ticket, Err(e));
                }
            }
            if let Some(link) = events.save_link
                && let Err(e) = self.inner.session.execute("kalantra.studio.setLink", json!({"backend": studio.url(), "projectId": link}))
            {
                log::warn!("Kalantra Studio: could not save the project link: {e}");
            }
            for files in events.imports {
                let result = import_generated(&mut self.inner, &files.paths, files.insert);
                if let Err(e) = &result {
                    self.inner.ui.status = format!("Generated media not imported: {e}");
                }
                StudioHost::imported(&mut self.inner.studio, files.job, result);
            }
            if studio.waiting() || StudioHost::generating(&self.inner.studio) {
                ctx.request_repaint_after(std::time::Duration::from_millis(200));
            }
        }
    }

    /// The editor draws (the dock gives Tantra's panel its place), then the web view follows it.
    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        self.inner.ui(ui, frame);
        if let Some(panel) = &mut self.panel {
            let ctx = ui.ctx().clone();
            let rect = tantra::visible_rect(&mut self.inner, &ctx);
            panel.place(rect, ctx.pixels_per_point(), tantra::is_shown(&self.inner));
        }
    }

    fn on_exit(&mut self) {
        self.inner.on_exit();
    }
}

/// One request queue for the editor, fed by the control server (when there is one) and by the
/// panel. Returns the server with that queue in place of its own, the panel's sender, and the
/// queue to attach when there is no server.
#[allow(clippy::type_complexity)]
pub fn share_control<L, D>(
    server: Option<(Receiver<ControlRequest>, L, D)>,
    ctx: &egui::Context,
) -> (Option<(Receiver<ControlRequest>, L, D)>, Sender<ControlRequest>, Option<Receiver<ControlRequest>>) {
    let (tx, rx) = std::sync::mpsc::channel();
    match server {
        Some((server_rx, listening, disabled)) => {
            let (forward, wake) = (tx.clone(), ctx.clone());
            let spawned = std::thread::Builder::new().name("tantra-control-forward".into()).spawn(move || {
                for request in server_rx {
                    if forward.send(request).is_err() {
                        break;
                    }
                    wake.request_repaint();
                }
            });
            if let Err(e) = spawned {
                log::warn!("control requests cannot be shared with the Tantra panel: {e}");
            }
            (Some((rx, listening, disabled)), tx, None)
        }
        None => (None, tx, Some(rx)),
    }
}
