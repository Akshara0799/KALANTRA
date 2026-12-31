//! The Collab page on Kalantra Studio (backend-ts): the editing lock, the team (invites with
//! roles, members, joining with a code, projects shared with you) and revisions that keep the
//! project file, which members open. Requests go through the app's Kalantra Studio connection
//! (`crate::studio`); the open project is linked to its backend project first.

use std::path::PathBuf;

use egui::{Color32, RichText};
use serde_json::{Value, json};

use crate::kalantraApp;
use crate::studio::{EDIT_LOCK_KEY, EDIT_LOCK_TAG, StudioRequest, StudioResponse};

const PROJECT: &str = "collab.project";
const MEMBERS: &str = "collab.members";
const LOCKS: &str = "collab.locks";
const REVISIONS: &str = "collab.revisions";
const SHARED: &str = "collab.shared";
const INVITE: &str = "collab.invite";
/// A finished invite, moved here from INVITE once the members list was asked again.
const INVITED: &str = "collab.invited";
const JOIN: &str = "collab.join";
const MEMBER_ACTION: &str = "collab.action.members";
const SAVE_REVISION: &str = "collab.saveRevision";
const OPEN_REVISION: &str = "collab.openRevision";

const MUTED: Color32 = Color32::from_rgb(150, 160, 178);
const ERROR: Color32 = Color32::from_rgb(255, 150, 150);
const GOOD: Color32 = Color32::from_rgb(138, 232, 180);
const GOLD: Color32 = Color32::from_rgb(236, 200, 110);

/// What is typed on the page, kept between frames.
#[derive(Clone, Default)]
struct Drafts {
    invite_name: String,
    invite_email: String,
    invite_editor: bool,
    join_code: String,
    revision_label: String,
}

fn drafts_id() -> egui::Id {
    egui::Id::unique("kalantra.collab.studio.drafts")
}

fn get(app: &mut kalantraApp, tag: &str, path: &str) {
    app.studio.ask(StudioRequest::Call { tag: tag.into(), method: "GET".into(), path: path.into(), body: None });
}

fn call(app: &mut kalantraApp, tag: &str, method: &str, path: String, body: Option<Value>) {
    app.studio.ask(StudioRequest::Call { tag: tag.into(), method: method.into(), path, body });
}

fn refresh(app: &mut kalantraApp) {
    get(app, PROJECT, "/api/v1/projects/{project}");
    get(app, MEMBERS, "/api/v1/projects/{project}/collaborators");
    get(app, LOCKS, "/api/v1/projects/{project}/locks");
    get(app, REVISIONS, "/api/v1/projects/{project}/revisions");
    get(app, SHARED, "/api/v1/shared-projects");
}

fn ok(app: &kalantraApp, tag: &str) -> Option<Value> {
    match app.studio.response(tag) {
        Some(StudioResponse::Ok(v)) => Some(v.clone()),
        _ => None,
    }
}

/// The list under `tag`, or what to say instead.
fn list(app: &kalantraApp, tag: &str) -> Result<Vec<Value>, String> {
    match app.studio.response(tag) {
        Some(StudioResponse::Ok(Value::Array(items))) => Ok(items.clone()),
        Some(StudioResponse::Ok(_)) => Ok(Vec::new()),
        Some(StudioResponse::Pending) | None => Err("Loading…".into()),
        Some(StudioResponse::Failed(m)) => Err(m.clone()),
    }
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn state_line(app: &kalantraApp, ui: &mut egui::Ui, tag: &str) {
    match app.studio.response(tag) {
        Some(StudioResponse::Pending) => {
            ui.label(RichText::new("Working…").small().color(MUTED));
        }
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m).small().color(ERROR));
        }
        _ => {}
    }
}

/// Reloads what an action changed once it has finished (asking at the same time could return
/// the list from before), and opens a downloaded revision.
fn follow_up(app: &mut kalantraApp) {
    if ok(app, MEMBER_ACTION).is_some() {
        app.studio.responses.remove(MEMBER_ACTION);
        get(app, MEMBERS, "/api/v1/projects/{project}/collaborators");
    }
    if let Some(invite) = ok(app, INVITE) {
        app.studio.responses.remove(INVITE);
        app.studio.responses.insert(INVITED.into(), StudioResponse::Ok(invite));
        get(app, MEMBERS, "/api/v1/projects/{project}/collaborators");
    }
    if let Some(joined) = ok(app, JOIN) {
        app.studio.responses.remove(JOIN);
        app.ui.status = format!("Joined “{}” as {}", s(&joined["project"], "name"), s(&joined, "role"));
        get(app, SHARED, "/api/v1/shared-projects");
    }
    if ok(app, SAVE_REVISION).is_some() {
        app.studio.responses.remove(SAVE_REVISION);
        app.ui.status = "Revision saved on Kalantra Studio".into();
        get(app, REVISIONS, "/api/v1/projects/{project}/revisions");
    }
    if let Some(done) = ok(app, OPEN_REVISION) {
        app.studio.responses.remove(OPEN_REVISION);
        let path = s(&done, "path").to_string();
        app.ui.status = match app.session.execute("file.open", json!({"path": path})) {
            Ok(_) => format!("Opened the revision, saved at {path}"),
            Err(e) => format!("Downloaded to {path}, but it was not opened: {e}"),
        };
    }
}

/// Where downloaded revisions are kept: Documents/Kalantra/Shared (on the web, the browser's
/// `/studio/Shared`).
fn shared_dir(app: &kalantraApp) -> PathBuf {
    crate::studio::files_dir(&app.session).join("Shared")
}

/// A file name from free text (project names and labels come from other people).
pub(super) fn safe_name(text: &str) -> String {
    let cleaned: String = text.chars().map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.') { c } else { '_' }).collect();
    let trimmed = cleaned.trim().trim_matches('.').chars().take(80).collect::<String>();
    if trimmed.is_empty() { "Project".into() } else { trimmed }
}

/// Percent-encoding for a query value.
pub(super) fn query_value(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn open_revision(app: &mut kalantraApp, project_id: &str, revision_id: &str, project_name: &str, label: &str) {
    if app.session.is_dirty() {
        app.ui.status = "Save or close the open project first: opening a revision replaces it".into();
        return;
    }
    let dest = shared_dir(app).join(format!("{} - {}.fcproj", safe_name(project_name), safe_name(label)));
    app.studio.ask(StudioRequest::Download {
        tag: OPEN_REVISION.into(),
        path: format!("/api/v1/projects/{project_id}/revisions/{revision_id}/file"),
        dest,
    });
}

/// The whole Studio side of the Collab page (left column).
pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    if !app.studio.connected() {
        ui.label(RichText::new(app.studio.summary()).size(10.5).color(MUTED));
        ui.label(
            RichText::new("Sign in (Settings, or the Tantra panel) to invite people, share revisions and take the editing lock on Kalantra Studio.")
                .size(10.5)
                .color(MUTED),
        );
        return;
    }
    if app.studio.response(PROJECT).is_none() {
        refresh(app);
    }
    follow_up(app);
    let mut drafts: Drafts = ui.ctx().data_mut(|d| d.get_temp(drafts_id())).unwrap_or_default();
    let project = ok(app, PROJECT);
    let role = project.as_ref().map(|p| s(p, "role").to_string()).unwrap_or_default();
    let owner = role == "owner";
    let can_edit = owner || role == "editor";

    ui.horizontal(|ui| {
        ui.label(RichText::new("On Kalantra Studio").strong().size(11.0));
        if !role.is_empty() {
            ui.label(RichText::new(format!("· you are {role}")).small().color(GOLD));
        }
        if ui.small_button("Refresh").clicked() {
            refresh(app);
        }
    });
    if let Some(StudioResponse::Failed(m)) = app.studio.response(PROJECT) {
        ui.label(RichText::new(m).small().color(ERROR));
    }
    ui.add_space(4.0);

    // --- Editing lock ---
    ui.label(RichText::new("Editing lock").strong().size(10.5));
    let mut editing = app.studio.editing;
    if ui
        .add_enabled(can_edit, egui::Checkbox::new(&mut editing, "I'm editing this project"))
        .on_hover_text("Holds the project's lock on Kalantra Studio while on, so teammates see who is editing. It lapses three minutes after this app stops renewing it.")
        .changed()
    {
        app.studio.set_editing(editing);
        get(app, LOCKS, "/api/v1/projects/{project}/locks");
    }
    match app.studio.response(EDIT_LOCK_TAG) {
        Some(StudioResponse::Ok(_)) if app.studio.editing => {
            ui.label(RichText::new("You hold the lock.").small().color(GOOD));
        }
        Some(StudioResponse::Failed(m)) if app.studio.editing => {
            ui.label(RichText::new(format!("{m}: trying again every minute.")).small().color(ERROR));
        }
        _ => {}
    }
    if let Ok(locks) = list(app, LOCKS) {
        for l in locks.iter().filter(|l| s(l, "resource_key") == EDIT_LOCK_KEY) {
            let until = s(l, "expires_at");
            ui.label(RichText::new(format!("Held by {} (until {} UTC)", s(l, "holder_name"), until.get(11..16).unwrap_or(until))).small().color(MUTED));
        }
    }
    ui.separator();

    // --- Team ---
    ui.label(RichText::new("Team").strong().size(10.5));
    match list(app, MEMBERS) {
        Ok(members) if members.is_empty() => {
            ui.label(RichText::new("Only you so far.").small().color(MUTED));
        }
        Ok(members) => {
            for m in &members {
                ui.horizontal_wrapped(|ui| {
                    let joined = m.get("joined").and_then(Value::as_bool).unwrap_or(false);
                    ui.label(RichText::new(s(m, "name")).small().strong());
                    ui.label(RichText::new(s(m, "email")).small().color(MUTED));
                    ui.label(RichText::new(s(m, "role")).small().color(GOLD));
                    if !joined {
                        ui.label(RichText::new("invited").small().color(MUTED));
                    }
                    if owner {
                        let other = if s(m, "role") == "editor" { "reviewer" } else { "editor" };
                        if ui.small_button(format!("Make {other}")).clicked() {
                            call(app, MEMBER_ACTION, "PATCH", format!("/api/v1/projects/{{project}}/collaborators/{}", s(m, "id")), Some(json!({"role": other})));
                        }
                        if ui.small_button("Remove").clicked() {
                            call(app, MEMBER_ACTION, "DELETE", format!("/api/v1/projects/{{project}}/collaborators/{}", s(m, "id")), None);
                        }
                    }
                });
            }
        }
        Err(m) => {
            ui.label(RichText::new(m).small().color(MUTED));
        }
    }
    state_line(app, ui, MEMBER_ACTION);
    if owner {
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            ui.add(egui::TextEdit::singleline(&mut drafts.invite_name).hint_text("Name").desired_width(90.0));
            ui.add(egui::TextEdit::singleline(&mut drafts.invite_email).hint_text("Email").desired_width(140.0));
        });
        ui.horizontal(|ui| {
            ui.radio_value(&mut drafts.invite_editor, false, "Reviewer (reads)");
            ui.radio_value(&mut drafts.invite_editor, true, "Editor");
            let ready = !drafts.invite_name.trim().is_empty() && drafts.invite_email.contains('@');
            if ui.add_enabled(ready, egui::Button::new("Invite")).clicked() {
                let body = json!({"name": drafts.invite_name.trim(), "email": drafts.invite_email.trim(), "role": if drafts.invite_editor { "editor" } else { "reviewer" }});
                call(app, INVITE, "POST", "/api/v1/projects/{project}/collaborators".into(), Some(body));
                drafts.invite_name.clear();
                drafts.invite_email.clear();
            }
        });
        state_line(app, ui, INVITE);
        // The code is shown until that person has joined (or was removed).
        let still_waiting = |app: &kalantraApp, invite: &Value| match list(app, MEMBERS) {
            Ok(members) => members.iter().any(|m| s(m, "id") == s(invite, "id") && !m.get("joined").and_then(Value::as_bool).unwrap_or(false)),
            Err(_) => true,
        };
        if let Some(invite) = ok(app, INVITED).filter(|i| still_waiting(app, i)) {
            let code = s(&invite, "invite_code").to_string();
            ui.label(RichText::new(format!("Invite code for {} (shown once, valid 7 days):", s(&invite, "name"))).small());
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(&code).small().monospace());
                if ui.small_button("Copy").clicked() {
                    ui.ctx().copy_text(code.clone());
                    app.ui.status = "Copied the invite code".into();
                }
            });
            ui.label(RichText::new("Send it to them yourself: they paste it under “Join a project” while signed in.").small().color(MUTED));
        }
    }
    ui.separator();

    // --- Joining, and projects shared with you ---
    ui.label(RichText::new("Join a project").strong().size(10.5));
    ui.horizontal(|ui| {
        ui.add(egui::TextEdit::singleline(&mut drafts.join_code).hint_text("Invite code").desired_width(170.0));
        if ui.add_enabled(drafts.join_code.trim().len() >= 16, egui::Button::new("Join")).clicked() {
            call(app, JOIN, "POST", "/api/v1/invites/accept".into(), Some(json!({"code": drafts.join_code.trim()})));
            drafts.join_code.clear();
        }
    });
    state_line(app, ui, JOIN);
    if let Ok(shared) = list(app, SHARED)
        && !shared.is_empty()
    {
        ui.label(RichText::new("Shared with you").small().strong());
        for p in &shared {
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(format!("{} · {} · {}", s(p, "name"), s(p, "owner_name"), s(p, "role"))).small());
                match p.get("latest_revision_id").and_then(Value::as_str) {
                    Some(rev) => {
                        let label = s(p, "latest_revision_label").to_string();
                        if ui.small_button(format!("Open “{label}”")).clicked() {
                            let (pid, rev, name) = (s(p, "id").to_string(), rev.to_string(), s(p, "name").to_string());
                            open_revision(app, &pid, &rev, &name, &label);
                        }
                    }
                    None => {
                        ui.label(RichText::new("no revision yet").small().color(MUTED));
                    }
                }
            });
        }
    }
    state_line(app, ui, OPEN_REVISION);
    ui.separator();

    // --- Revisions ---
    ui.label(RichText::new("Revisions").strong().size(10.5));
    let linked = app.session.project.studio.studio_links.contains_key(&app.studio.base_url);
    if can_edit {
        ui.horizontal(|ui| {
            ui.add(egui::TextEdit::singleline(&mut drafts.revision_label).hint_text("e.g. Picture lock v1").desired_width(150.0));
            let ready = linked && !drafts.revision_label.trim().is_empty() && !matches!(app.studio.response(SAVE_REVISION), Some(StudioResponse::Pending));
            if ui.add_enabled(ready, egui::Button::new("Save revision")).on_hover_text("Sends this project's file to Kalantra Studio, for the team to open").clicked() {
                let file = crate::studio::scratch_file("kalantra-revision.fcproj");
                match app.session.execute("file.saveCopy", json!({"path": file.to_string_lossy()})) {
                    Ok(_) => {
                        let label = drafts.revision_label.trim().to_string();
                        app.studio.ask(StudioRequest::SendFile {
                            tag: SAVE_REVISION.into(),
                            file,
                            path: format!("/api/v1/projects/{{project}}/revisions/file?label={}&branch=main", query_value(&label)),
                        });
                        drafts.revision_label.clear();
                    }
                    Err(e) => app.ui.status = format!("The project could not be saved for the revision: {e}"),
                }
            }
        });
        if !linked {
            ui.label(RichText::new("Linking this project to Kalantra Studio…").small().color(MUTED));
        }
        state_line(app, ui, SAVE_REVISION);
        ui.label(RichText::new("Media files are not in revisions: share them through the Media page's Kalantra Studio library, where “Check this project for missing media” fetches and relinks the ones a revision needs.").small().color(MUTED));
    }
    match list(app, REVISIONS) {
        Ok(revisions) => {
            let with_files: Vec<&Value> = revisions.iter().filter(|r| r.get("has_file").and_then(Value::as_bool).unwrap_or(false)).collect();
            if with_files.is_empty() {
                ui.label(RichText::new("No revisions on Kalantra Studio yet.").small().color(MUTED));
            }
            let pid = project.as_ref().map(|p| s(p, "id").to_string()).unwrap_or_default();
            let name = project.as_ref().map(|p| s(p, "name").to_string()).unwrap_or_default();
            for r in with_files.into_iter().take(10) {
                ui.horizontal_wrapped(|ui| {
                    let at = s(r, "created_at");
                    ui.label(
                        RichText::new(format!("{} · {} · {}", s(r, "label"), r.get("author_name").and_then(Value::as_str).unwrap_or("someone"), at.get(..16).unwrap_or(at).replace('T', " ")))
                            .small(),
                    );
                    if ui.small_button("Open").clicked() && !pid.is_empty() {
                        let (rid, label) = (s(r, "id").to_string(), s(r, "label").to_string());
                        open_revision(app, &pid, &rid, &name, &label);
                    }
                });
            }
        }
        Err(m) => {
            ui.label(RichText::new(m).small().color(MUTED));
        }
    }
    ui.ctx().data_mut(|d| d.insert_temp(drafts_id(), drafts));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_safe_file_names_and_query_values() {
        assert_eq!(safe_name("Ocean ../Cut: v2"), "Ocean .._Cut_ v2");
        assert_eq!(safe_name("..."), "Project");
        assert_eq!(query_value("Picture lock & v1/é"), "Picture%20lock%20%26%20v1%2F%C3%A9");
    }
}
