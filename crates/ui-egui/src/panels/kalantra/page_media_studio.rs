//! The Media page on Kalantra Studio (backend-ts): the project's shared media library. Editors
//! send clips from the bin to it; every member can bring a library file into their bin (it is
//! downloaded to Documents/Kalantra/Media/<project> and imported). Requests go through the app's
//! Kalantra Studio connection (`crate::studio`); the open project is linked to its backend
//! project first.

use std::path::{Path, PathBuf};

use egui::{Color32, RichText};
use kalantra_project::{ItemKind, MediaRef};
use serde_json::{Value, json};

use super::page_collab_studio::safe_name;
use crate::kalantraApp;
use crate::studio::{StudioRequest, StudioResponse};

const PROJECT: &str = "media.project";
const LIBRARY: &str = "media.library";
const SEND: &str = "media.send";
const FETCH: &str = "media.fetch";
const REMOVE: &str = "media.action.remove";
/// One download of "Fetch and relink" (missing media the library has).
const RELINK_FETCH: &str = "media.relink.fetch";

/// "Fetch and relink": the library files still to download, and the folder they go to.
#[derive(Clone, Default)]
struct Relink {
    /// Offline clips, from the last check (None: not checked yet).
    missing: Option<Vec<MissingClip>>,
    /// Downloads still to make: which library file, for which clip.
    queue: Vec<Fetch>,
    /// The download under way.
    current: Option<Fetch>,
    folder: Option<PathBuf>,
    fetched: usize,
}

fn relink_id() -> egui::Id {
    egui::Id::unique("kalantra.media.studio.relink")
}

/// An offline clip: its bin item, file name and recorded content fingerprint.
#[derive(Clone, Debug, PartialEq)]
struct MissingClip {
    item: u64,
    file_name: String,
    fingerprint: Option<String>,
}

/// One "Fetch and relink" download: a library file for an offline clip.
#[derive(Clone, Debug, PartialEq)]
struct Fetch {
    asset: String,
    filename: String,
    item: u64,
}

/// The project's offline clips (file gone, or made offline).
fn missing_clips(app: &mut kalantraApp) -> Vec<MissingClip> {
    let Ok(found) = app.session.execute("media.findMissing", json!({})) else { return Vec::new() };
    let list = found.get("missing").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .filter(|m| matches!(m.get("status").and_then(Value::as_str), Some("missing" | "offline")))
        .filter_map(|m| {
            let item = m.get("item").and_then(Value::as_u64)?;
            let fingerprint = app.session.project.items.iter().find(|(id, _)| id.0 == item).and_then(|(_, it)| match &it.kind {
                ItemKind::Media(media) => media.identity.map(|i| format!("{:016x}", i.fingerprint)),
                _ => None,
            });
            Some(MissingClip { item, file_name: m.get("fileName").and_then(Value::as_str).unwrap_or_default().to_string(), fingerprint })
        })
        .collect()
}

/// The library file for each offline clip: the same content fingerprint first, else the same
/// file name.
fn matches_in_library(library: &[Value], missing: &[MissingClip]) -> Vec<Fetch> {
    let mut out = Vec::new();
    for clip in missing {
        let by_content = clip.fingerprint.as_deref().and_then(|fp| library.iter().find(|i| library_fingerprint(i) == Some(fp)));
        let found = by_content.or_else(|| library.iter().find(|i| !clip.file_name.is_empty() && s(i, "filename").eq_ignore_ascii_case(&clip.file_name)));
        if let Some(item) = found {
            out.push(Fetch { asset: s(item, "id").to_string(), filename: s(item, "filename").to_string(), item: clip.item });
        }
    }
    out
}

/// Missing media from the library: a check, then one download at a time into
/// Documents/Kalantra/Media/<project>/relink, then a relink of that folder by file name.
fn relink_section(app: &mut kalantraApp, ui: &mut egui::Ui, library: &[Value], project_name: &str) {
    let mut st: Relink = ui.ctx().data_mut(|d| d.get_temp(relink_id())).unwrap_or_default();
    // Advance the queue: a finished download makes room for the next; the last one relinks.
    match app.studio.response(RELINK_FETCH).cloned() {
        Some(StudioResponse::Ok(done)) => {
            app.studio.responses.remove(RELINK_FETCH);
            if let Some(fetch) = st.current.take() {
                // Relink this clip to the file, whatever its name: the editor still checks the
                // clip's identity (its content fingerprint).
                let path = s(&done, "path").to_string();
                match app.session.execute("media.relink", json!({"item": fetch.item, "path": path, "match": {"fileName": false, "extension": false}})) {
                    Ok(_) => st.fetched += 1,
                    Err(e) => app.ui.status = format!("“{}” was fetched but not relinked: {e}", fetch.filename),
                }
            }
            if st.queue.is_empty() && st.folder.take().is_some() {
                if st.fetched > 0 {
                    app.ui.status = format!("Fetched and relinked {} clip(s) from the library", st.fetched);
                }
                st.missing = Some(missing_clips(app));
            }
        }
        Some(StudioResponse::Failed(m)) => {
            app.studio.responses.remove(RELINK_FETCH);
            app.ui.status = format!("Fetching from the library stopped: {m}");
            st.queue.clear();
            st.current = None;
            st.folder = None;
        }
        _ => {}
    }
    if !pending(app, RELINK_FETCH)
        && st.current.is_none()
        && let Some(folder) = st.folder.clone()
        && !st.queue.is_empty()
    {
        let fetch = st.queue.remove(0);
        let dest = folder.join(safe_name(&fetch.filename));
        app.studio.ask(StudioRequest::Download { tag: RELINK_FETCH.into(), path: format!("/api/v1/projects/{{project}}/media/{}/download", fetch.asset), dest });
        st.current = Some(fetch);
    }

    ui.horizontal_wrapped(|ui| {
        if ui.small_button("Check this project for missing media").on_hover_text("Finds offline clips the library has a file for (same file name)").clicked() {
            st.missing = Some(missing_clips(app));
        }
        match &st.missing {
            None => {}
            Some(missing) if missing.is_empty() => {
                ui.label(RichText::new("No clip is offline.").small().color(GOOD));
            }
            Some(missing) => {
                let found = matches_in_library(library, missing);
                ui.label(RichText::new(format!("{} clip(s) offline; {} in the library.", missing.len(), found.len())).small().color(WARN));
                let busy = st.folder.is_some();
                if !found.is_empty() && ui.add_enabled(!busy, egui::Button::new(format!("Fetch and relink {}", found.len())).small()).clicked() {
                    st.folder = Some(media_dir(app, project_name).join("relink"));
                    st.queue = found;
                    st.fetched = 0;
                }
            }
        }
    });
    if st.folder.is_some() {
        ui.label(RichText::new(format!("Fetching from the library… {} done, {} to go (keep this page open)", st.fetched, st.queue.len() + usize::from(st.current.is_some()))).small().color(MUTED));
    }
    ui.ctx().data_mut(|d| d.insert_temp(relink_id(), st));
}

const MUTED: Color32 = Color32::from_rgb(150, 160, 178);
const ERROR: Color32 = Color32::from_rgb(255, 150, 150);
const GOOD: Color32 = Color32::from_rgb(138, 232, 180);
const WARN: Color32 = Color32::from_rgb(240, 200, 120);
const GOLD: Color32 = Color32::from_rgb(236, 200, 110);

/// A clip in the bin that is a file on disk: what the library is compared with and sent from.
pub struct BinFile {
    /// The bin item's id.
    pub id: u64,
    pub name: String,
    pub path: PathBuf,
    pub tags: Vec<String>,
    /// The editor's content fingerprint of the file (size plus first and last MiB), hex, when known.
    pub fingerprint: Option<String>,
    /// The file's size when the editor can read it (a disk file, or a browser file on the web).
    pub size: Option<u64>,
}

fn get(app: &mut kalantraApp, tag: &str, path: &str) {
    app.studio.ask(StudioRequest::Call { tag: tag.into(), method: "GET".into(), path: path.into(), body: None });
}

fn refresh(app: &mut kalantraApp) {
    get(app, PROJECT, "/api/v1/projects/{project}");
    get(app, LIBRARY, "/api/v1/projects/{project}/media");
}

fn ok(app: &kalantraApp, tag: &str) -> Option<Value> {
    match app.studio.response(tag) {
        Some(StudioResponse::Ok(v)) => Some(v.clone()),
        _ => None,
    }
}

fn pending(app: &kalantraApp, tag: &str) -> bool {
    matches!(app.studio.response(tag), Some(StudioResponse::Pending))
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn state_line(app: &kalantraApp, ui: &mut egui::Ui, tag: &str, working: &str) {
    match app.studio.response(tag) {
        Some(StudioResponse::Pending) => {
            ui.label(RichText::new(working).small().color(MUTED));
        }
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m).small().color(ERROR));
        }
        _ => {}
    }
}

/// The bin's clips that are files on disk.
pub fn bin_files(app: &kalantraApp) -> Vec<BinFile> {
    let mut files = Vec::new();
    for (id, item) in &app.session.project.items {
        if let ItemKind::Media(m) = &item.kind
            && let MediaRef::File { path } = &m.media
        {
            let tags = app.session.project.studio.media_tags.get(&id.0).cloned().unwrap_or_default();
            let fingerprint = m.identity.map(|i| format!("{:016x}", i.fingerprint));
            let size = crate::studio::file_size(&app.session, std::path::Path::new(path));
            files.push(BinFile { id: id.0, name: item.name.clone(), path: PathBuf::from(path), tags, fingerprint, size });
        }
    }
    files
}

/// How many files the library holds, once listed; signed in, the first call asks for the list,
/// so the Media page's count fills in without opening the library first.
pub fn library_count(app: &mut kalantraApp) -> Option<usize> {
    if app.studio.connected() && app.studio.response(LIBRARY).is_none() {
        get(app, LIBRARY, "/api/v1/projects/{project}/media");
    }
    match app.studio.response(LIBRARY) {
        Some(StudioResponse::Ok(Value::Array(items))) => Some(items.len()),
        Some(StudioResponse::Ok(_)) => Some(0),
        _ => None,
    }
}

/// Whether a library file is already in the bin: a clip with the same file name and size.
/// The library file's recorded content fingerprint (sent with the file), if any.
fn library_fingerprint(item: &Value) -> Option<&str> {
    item.get("prod_meta").and_then(|m| m.get("fingerprint")).and_then(Value::as_str)
}

/// Whether a library file is in the bin: a clip with the same content fingerprint (any name), or,
/// for files sent without one, the same file name and size.
fn in_bin(files: &[BinFile], item: &Value) -> bool {
    let size = item.get("size_bytes").and_then(Value::as_u64).unwrap_or(0);
    if let Some(fp) = library_fingerprint(item) {
        return files.iter().any(|f| f.fingerprint.as_deref() == Some(fp) && f.size.is_some());
    }
    let filename = s(item, "filename");
    files.iter().any(|f| {
        f.path.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(filename))
            && f.size == Some(size)
    })
}

/// Whether the library already has this file: one with the same name and size.
fn in_library(library: &[Value], clip: &BinFile) -> bool {
    if let Some(fp) = clip.fingerprint.as_deref()
        && library.iter().any(|item| library_fingerprint(item) == Some(fp))
    {
        return true;
    }
    let Some(name) = clip.path.file_name().map(|n| n.to_string_lossy().into_owned()) else { return false };
    let Some(size) = clip.size else { return false };
    library.iter().any(|item| s(item, "filename").eq_ignore_ascii_case(&name) && item.get("size_bytes").and_then(Value::as_u64) == Some(size))
}

/// Where library files are kept on this computer: Documents/Kalantra/Media/<project>.
pub(super) fn media_dir(app: &kalantraApp, project_name: &str) -> PathBuf {
    crate::studio::files_dir(&app.session).join("Media").join(safe_name(project_name))
}

/// Where a library file goes in `dir`, and whether that file is already there (same size). A
/// different file of the same name is kept: the new one gets " (2)", " (3)"… before its extension.
pub(super) fn destination(dir: &Path, filename: &str, size: u64, size_of: &dyn Fn(&Path) -> Option<u64>) -> (PathBuf, bool) {
    let name = safe_name(filename);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    for n in 1.. {
        let candidate = if n == 1 { dir.join(&name) } else { dir.join(format!("{stem} ({n}){ext}")) };
        match size_of(&candidate) {
            Some(n) if n == size => return (candidate, true),
            Some(_) => continue,
            None => return (candidate, false),
        }
    }
    unreachable!()
}


fn import(app: &mut kalantraApp, path: &str) {
    app.ui.status = match app.session.execute("file.import", json!({"paths": [path]})) {
        Ok(_) => format!("Added {path} to the bin"),
        Err(e) => format!("Downloaded to {path}, but it was not imported: {e}"),
    };
}

/// Reloads the library once an action has finished, and imports a downloaded file.
fn follow_up(app: &mut kalantraApp) {
    if let Some(sent) = ok(app, SEND) {
        app.studio.responses.remove(SEND);
        app.ui.status = format!("Sent “{}” to the Kalantra Studio library", s(&sent, "filename"));
        get(app, LIBRARY, "/api/v1/projects/{project}/media");
    }
    if ok(app, REMOVE).is_some() {
        app.studio.responses.remove(REMOVE);
        get(app, LIBRARY, "/api/v1/projects/{project}/media");
    }
    if let Some(done) = ok(app, FETCH) {
        app.studio.responses.remove(FETCH);
        let path = s(&done, "path").to_string();
        import(app, &path);
    }
}

fn size_text(bytes: u64) -> String {
    match bytes {
        b if b >= 1 << 30 => format!("{:.1} GB", b as f64 / (1u64 << 30) as f64),
        b if b >= 1 << 20 => format!("{:.1} MB", b as f64 / (1u64 << 20) as f64),
        b => format!("{:.0} KB", (b as f64 / 1024.0).max(1.0)),
    }
}

/// The library view in the Media page's browser column. `selected` is the clip selected in the
/// bin, which editors can send.
pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, selected: Option<&BinFile>) {
    ui.label(RichText::new("Kalantra Studio library").strong().size(12.0));
    if !app.studio.connected() {
        ui.label(RichText::new(app.studio.summary()).size(10.5).color(MUTED));
        ui.label(
            RichText::new("Sign in (Settings, or the Tantra panel) to share this project's media with your team on Kalantra Studio.")
                .size(10.5)
                .color(MUTED),
        );
        return;
    }
    if app.studio.response(PROJECT).is_none() {
        refresh(app);
    }
    follow_up(app);
    let project = ok(app, PROJECT);
    let role = project.as_ref().map(|p| s(p, "role").to_string()).unwrap_or_default();
    let can_edit = role == "owner" || role == "editor";
    let project_name = project.as_ref().map(|p| s(p, "name").to_string()).unwrap_or_default();
    let linked = app.session.project.studio.studio_links.contains_key(&app.studio.base_url);

    ui.horizontal(|ui| {
        if !role.is_empty() {
            ui.label(RichText::new(format!("You are {role}")).small().color(GOLD));
        }
        if ui.small_button("Refresh").clicked() {
            refresh(app);
        }
    });
    if let Some(StudioResponse::Failed(m)) = app.studio.response(PROJECT) {
        ui.label(RichText::new(m).small().color(ERROR));
    }
    ui.add_space(4.0);

    // --- Sending the selected clip ---
    let library: Vec<Value> = match app.studio.response(LIBRARY) {
        Some(StudioResponse::Ok(Value::Array(items))) => items.clone(),
        _ => Vec::new(),
    };
    if can_edit {
        match selected {
            Some(clip) if in_library(&library, clip) => {
                ui.label(RichText::new(format!("“{}” is in the library.", clip.name)).small().color(GOOD));
            }
            Some(clip) if clip.size.is_some() => {
                let busy = pending(app, SEND);
                let button = egui::Button::new(format!("Send “{}” to the library", clip.name));
                if ui.add_enabled(linked && !busy, button).on_hover_text("Uploads the clip's file, with its tags, for the team").clicked() {
                    let tags: Vec<String> = clip.tags.iter().filter(|t| !t.trim().is_empty() && t.len() <= 64).cloned().collect();
                    app.studio.ask(StudioRequest::Upload { tag: SEND.into(), file: clip.path.clone(), tags, fingerprint: clip.fingerprint.clone() });
                }
            }
            Some(clip) => {
                ui.label(RichText::new(format!("“{}” is not a file on this computer, so it cannot be sent.", clip.name)).small().color(MUTED));
            }
            None => {
                ui.label(RichText::new("Select a clip in All Media, then come back here to send it to the library.").small().color(MUTED));
            }
        }
        if !linked {
            ui.label(RichText::new("Linking this project to Kalantra Studio…").small().color(MUTED));
        }
        state_line(app, ui, SEND, "Sending… (large files take a while)");
        ui.separator();
    }

    // --- The library ---
    let items = match app.studio.response(LIBRARY) {
        Some(StudioResponse::Ok(Value::Array(items))) => items.clone(),
        Some(StudioResponse::Ok(_)) => Vec::new(),
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m).small().color(ERROR));
            return;
        }
        Some(StudioResponse::Pending) | None => {
            ui.label(RichText::new("Loading…").small().color(MUTED));
            return;
        }
    };
    if items.is_empty() {
        ui.label(RichText::new("The library is empty.").small().color(MUTED));
    } else {
        relink_section(app, ui, &items, &project_name);
        ui.separator();
    }
    let files = bin_files(app);
    let fetching = pending(app, FETCH);
    egui::ScrollArea::vertical().id_salt("p3.studio.library").show(ui, |ui| {
        for item in &items {
            let filename = s(item, "filename").to_string();
            let size = item.get("size_bytes").and_then(Value::as_u64).unwrap_or(0);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(&filename).small().strong());
                ui.label(RichText::new(size_text(size)).small().color(MUTED));
                let tags: Vec<&str> = item.get("tags").and_then(Value::as_array).map(|t| t.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                if !tags.is_empty() {
                    ui.label(RichText::new(tags.iter().map(|t| format!("#{t}")).collect::<Vec<_>>().join(" ")).small().color(GOLD));
                }
                if in_bin(&files, item) {
                    ui.label(RichText::new("in your bin").small().color(GOOD));
                } else if ui.add_enabled(!fetching, egui::Button::new("Add to bin").small()).on_hover_text("Downloads the file to Documents/Kalantra/Media and imports it").clicked() {
                    let size_of = |p: &Path| crate::studio::file_size(&app.session, p);
                    let (dest, there) = destination(&media_dir(app, &project_name), &filename, size, &size_of);
                    if there {
                        import(app, &dest.to_string_lossy());
                    } else {
                        app.studio.ask(StudioRequest::Download {
                            tag: FETCH.into(),
                            path: format!("/api/v1/projects/{{project}}/media/{}/download", s(item, "id")),
                            dest,
                        });
                    }
                }
                if can_edit && ui.small_button("Remove").on_hover_text("Removes the file from the library (copies in bins stay)").clicked() {
                    app.studio.ask(StudioRequest::Call {
                        tag: REMOVE.into(),
                        method: "DELETE".into(),
                        path: format!("/api/v1/projects/{{project}}/media/{}", s(item, "id")),
                        body: None,
                    });
                }
            });
        }
    });
    state_line(app, ui, FETCH, "Downloading…");
    state_line(app, ui, REMOVE, "Removing…");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_missing_clips_by_content_then_by_name() {
        let library = vec![
            json!({"id": "a1", "filename": "Take 1.mov"}),
            json!({"id": "a2", "filename": "renamed.mov", "prod_meta": {"fingerprint": "00000000000000ff"}}),
        ];
        let clip = |item, name: &str, fp: Option<&str>| MissingClip { item, file_name: name.into(), fingerprint: fp.map(str::to_string) };
        let missing = vec![clip(1, "take 1.MOV", None), clip(2, "original name.mov", Some("00000000000000ff")), clip(3, "other.mp4", Some("0000000000000001"))];
        assert_eq!(
            matches_in_library(&library, &missing),
            vec![
                Fetch { asset: "a1".into(), filename: "Take 1.mov".into(), item: 1 },
                Fetch { asset: "a2".into(), filename: "renamed.mov".into(), item: 2 },
            ]
        );
    }

    #[test]
    fn keeps_a_different_file_of_the_same_name_and_reuses_the_same_one() {
        let dir = std::env::temp_dir().join(format!("kalantra-media-dest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let size_of = |p: &Path| std::fs::metadata(p).ok().map(|m| m.len());
        let (first, there) = destination(&dir, "Take 1.mov", 3, &size_of);
        assert_eq!((first.file_name().unwrap().to_str().unwrap(), there), ("Take 1.mov", false));
        std::fs::write(&first, [1, 2, 3]).unwrap();
        assert_eq!(destination(&dir, "Take 1.mov", 3, &size_of), (first.clone(), true));
        let (second, there) = destination(&dir, "Take 1.mov", 4, &size_of);
        assert_eq!((second.file_name().unwrap().to_str().unwrap(), there), ("Take 1 (2).mov", false));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names_sizes_and_types() {
        assert_eq!(size_text(1536), "2 KB");
        assert_eq!(size_text(5 << 20), "5.0 MB");
    }
}
