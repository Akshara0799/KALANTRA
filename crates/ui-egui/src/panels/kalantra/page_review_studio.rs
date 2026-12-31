//! The Review page's Studio tab: review on Kalantra Studio (backend-ts). Share a review link that
//! people open without an account, send one of your finished exports as the review copy they
//! watch, bring their comments into the project (as markers), resolve them, and see approvals.
//! Requests go through the app's Kalantra Studio connection (`crate::studio`); the open project
//! is linked to its backend project first.

use egui::{Color32, RichText};
use serde_json::{Value, json};

use crate::kalantraApp;
use crate::studio::{StudioRequest, StudioResponse};

const LINKS: &str = "review.links";
const COMMENTS: &str = "review.comments";
const APPROVALS: &str = "review.approvals";
const CREATE: &str = "review.create";
const UPLOAD: &str = "review.upload";
/// A finished link creation, moved here from CREATE once the links list was asked again.
const CREATED: &str = "review.created";
/// Actions that change a list: when one finishes, that list is asked again (asking at the same
/// time could return the list from before the change).
const LINK_ACTION: &str = "review.action.links";
const COMMENT_ACTION: &str = "review.action.comments";

/// Editor time units per second (`kalantra_time`), as review comments carry them.
const TICKS_PER_SECOND: f64 = 254_016_000_000.0;

const MUTED: Color32 = Color32::from_rgb(150, 160, 178);
const ERROR: Color32 = Color32::from_rgb(255, 150, 150);
const GOOD: Color32 = Color32::from_rgb(138, 232, 180);

fn get(app: &mut kalantraApp, tag: &str, path: &str) {
    app.studio.ask(StudioRequest::Call { tag: tag.into(), method: "GET".into(), path: path.into(), body: None });
}

/// Reloads a list once the action that changed it has finished, and keeps a new link's address.
fn follow_up(app: &mut kalantraApp) {
    for (action, list, path) in [
        (LINK_ACTION, LINKS, "/api/v1/projects/{project}/review/links"),
        (COMMENT_ACTION, COMMENTS, "/api/v1/projects/{project}/review/comments"),
    ] {
        if matches!(app.studio.response(action), Some(StudioResponse::Ok(_))) {
            app.studio.responses.remove(action);
            get(app, list, path);
        }
    }
    if let Some(StudioResponse::Ok(link)) = app.studio.response(CREATE).cloned() {
        app.studio.responses.remove(CREATE);
        app.studio.responses.insert(CREATED.into(), StudioResponse::Ok(link));
        get(app, LINKS, "/api/v1/projects/{project}/review/links");
    }
}

fn refresh(app: &mut kalantraApp) {
    get(app, LINKS, "/api/v1/projects/{project}/review/links");
    get(app, COMMENTS, "/api/v1/projects/{project}/review/comments");
    get(app, APPROVALS, "/api/v1/projects/{project}/review/approvals");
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

/// A yes/no column, which the backend stores as 0/1.
fn flag(v: &Value, key: &str) -> bool {
    match v.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(n) => n.as_i64().unwrap_or(0) != 0,
        None => false,
    }
}

/// A comment's place in the cut, in editor time units.
fn ticks(c: &Value) -> i64 {
    let frame = c.get("frame").and_then(Value::as_i64);
    let (num, den) = (c.get("fps_num").and_then(Value::as_i64), c.get("fps_den").and_then(Value::as_i64).unwrap_or(1));
    match (frame, num) {
        (Some(f), Some(n)) if n > 0 => ((f * den) as f64 / n as f64 * TICKS_PER_SECOND).round() as i64,
        _ => c.get("time_ticks").and_then(Value::as_i64).unwrap_or(0),
    }
}

fn clock(t: i64) -> String {
    let s = (t as f64 / TICKS_PER_SECOND).max(0.0);
    format!("{}:{:02}", (s / 60.0).floor() as i64, (s % 60.0).floor() as i64)
}

fn state_line(app: &kalantraApp, ui: &mut egui::Ui, tag: &str, done: &str) {
    match app.studio.response(tag) {
        Some(StudioResponse::Pending) => {
            ui.label(RichText::new("Working…").small().color(MUTED));
        }
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m).small().color(ERROR));
        }
        Some(StudioResponse::Ok(_)) if !done.is_empty() => {
            ui.label(RichText::new(done).small().color(GOOD));
        }
        _ => {}
    }
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    if !app.studio.connected() {
        ui.label(RichText::new(app.studio.summary()).size(10.5).color(MUTED));
        ui.label(RichText::new("Sign in (Settings, or the Tantra panel) to share this cut for review on Kalantra Studio.").size(10.5).color(MUTED));
        return;
    }
    if app.studio.response(LINKS).is_none() {
        refresh(app);
    }
    follow_up(app);
    ui.horizontal(|ui| {
        ui.label(RichText::new("Review on Kalantra Studio").strong().size(11.0));
        if ui.small_button("Refresh").clicked() {
            refresh(app);
        }
    });
    ui.add_space(4.0);

    // Share: a link people open without an account (/review/<token>), for the chosen number of
    // days, with or without a download of the review copy.
    let options_id = egui::Id::unique("kalantra.review.studio.link_options");
    let (mut days, mut allow_download, mut watermark): (u32, bool, bool) = ui.ctx().data_mut(|d| d.get_temp(options_id)).unwrap_or((7, false, true));
    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("Link lasts").small());
        egui::ComboBox::from_id_salt("review.link.days").width(80.0).selected_text(if days == 1 { "1 day".to_string() } else { format!("{days} days") }).show_ui(ui, |ui| {
            for d in [1u32, 3, 7, 14, 30, 90] {
                ui.selectable_value(&mut days, d, if d == 1 { "1 day".to_string() } else { format!("{d} days") });
            }
        });
        ui.checkbox(&mut allow_download, "Reviewers may download the copy");
        ui.checkbox(&mut watermark, "Watermark the player")
            .on_hover_text("Shows “REVIEW COPY · project name” over the reviewer's player (not burned into the file)");
    });
    ui.ctx().data_mut(|d| d.insert_temp(options_id, (days, allow_download, watermark)));
    if ui.button("Create review link").clicked() {
        let label: String = app.session.project.name.chars().take(80).collect();
        app.studio.ask(StudioRequest::Call {
            tag: CREATE.into(),
            method: "POST".into(),
            path: "/api/v1/projects/{project}/review/links".into(),
            body: Some(json!({"label": label, "allow_download": allow_download, "watermark": watermark, "expires_hours": days * 24})),
        });
    }
    // The new link's address, until it is revoked (the token is only returned when it is made).
    let created = match (app.studio.response(CREATED), list(app, LINKS)) {
        (Some(StudioResponse::Ok(link)), Ok(links)) => {
            let id = link.get("id").and_then(Value::as_str);
            links.iter().any(|l| l.get("id").and_then(Value::as_str) == id && !flag(l, "revoked")).then(|| link.clone())
        }
        _ => None,
    };
    match created {
        Some(link) => {
            let url = format!("{}{}", app.studio.base_url, link.get("share_path").and_then(Value::as_str).unwrap_or_default());
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(&url).small().monospace());
                if ui.small_button("Copy").clicked() {
                    ui.ctx().copy_text(url.clone());
                    app.ui.status = "Copied the review link".into();
                }
            });
            ui.label(RichText::new("The link is shown once: copy it now. Anyone with it can watch and comment.").small().color(MUTED));
        }
        None => state_line(app, ui, CREATE, ""),
    }
    match list(app, LINKS) {
        Ok(links) => {
            for l in links.iter().filter(|l| !flag(l, "revoked")) {
                ui.horizontal(|ui| {
                    let until = l.get("expires_at").and_then(Value::as_str).unwrap_or_default();
                    ui.label(RichText::new(format!("• {} (until {})", l.get("label").and_then(Value::as_str).unwrap_or("Review"), until.get(..10).unwrap_or(until))).small());
                    if ui.small_button("Revoke").clicked()
                        && let Some(id) = l.get("id").and_then(Value::as_str)
                    {
                        app.studio.ask(StudioRequest::Call {
                            tag: LINK_ACTION.into(),
                            method: "POST".into(),
                            path: format!("/api/v1/projects/{{project}}/review/links/{id}/revoke"),
                            body: None,
                        });
                    }
                });
            }
        }
        Err(m) => {
            ui.label(RichText::new(m).small().color(MUTED));
        }
    }
    ui.separator();

    // The review copy: one of this session's finished exports.
    ui.label(RichText::new("Review copy").strong().size(10.5));
    let exports: Vec<std::path::PathBuf> = app
        .session
        .export_queue
        .items
        .iter()
        .filter(|i| i.status == kalantra_engine::export_tools::QueueStatus::Done)
        .map(|i| std::path::PathBuf::from(&i.settings.path))
        // A file the editor can read: on the disk, or (web) the export kept in the browser.
        .filter(|p| crate::studio::file_size(&app.session, p).is_some())
        .collect();
    if exports.is_empty() {
        ui.label(RichText::new("Export the cut (Export mode), then send it here as the review copy.").small().color(MUTED));
    }
    for path in exports.iter().rev().take(4) {
        ui.horizontal(|ui| {
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            ui.label(RichText::new(&name).small());
            if ui.small_button("Send as review copy").clicked() {
                app.studio.ask(StudioRequest::Upload { tag: UPLOAD.into(), file: path.clone(), tags: vec!["review".into()], fingerprint: None });
            }
        });
    }
    state_line(app, ui, UPLOAD, "Sent: reviewers now watch this copy.");
    ui.separator();

    // Reviewers' comments.
    ui.horizontal(|ui| {
        ui.label(RichText::new("Comments from reviewers").strong().size(10.5));
        if let Ok(comments) = list(app, COMMENTS)
            && comments.iter().any(|c| !flag(c, "resolved"))
            && ui.small_button("Add as markers").clicked()
        {
            let (mut added, mut already) = (0, 0);
            for c in comments.iter().filter(|c| !flag(c, "resolved")) {
                let author = c.get("author_name").and_then(Value::as_str).unwrap_or("Reviewer");
                let body = c.get("body").and_then(Value::as_str).unwrap_or_default();
                let at = ticks(c);
                let exists = app.session.active_sequence().is_some_and(|q| q.markers.iter().any(|m| m.start.0 == at && m.comment == body));
                if exists {
                    already += 1;
                } else if app.session.execute("markers.add", json!({"target": "program", "time": at, "name": author, "comment": body, "author": author})).is_ok() {
                    added += 1;
                }
            }
            app.ui.status = match already {
                0 => format!("Added {added} reviewer comment(s) as markers"),
                n => format!("Added {added} reviewer comment(s) as markers ({n} already marked)"),
            };
        }
    });
    match list(app, COMMENTS) {
        Ok(comments) if comments.is_empty() => {
            ui.label(RichText::new("No comments yet.").small().color(MUTED));
        }
        Ok(comments) => {
            for c in &comments {
                let resolved = flag(c, "resolved");
                ui.horizontal_wrapped(|ui| {
                    let t = ticks(c);
                    if ui.small_button(clock(t)).on_hover_text("Go to this time").clicked() {
                        let _ = app.session.execute("playhead.set", json!({"time": t}));
                    }
                    let who = c.get("author_name").and_then(Value::as_str).unwrap_or("Reviewer");
                    let body = c.get("body").and_then(Value::as_str).unwrap_or_default();
                    ui.label(RichText::new(format!("{who}: {body}")).small().color(if resolved { MUTED } else { Color32::WHITE }));
                    if resolved {
                        ui.label(RichText::new("resolved").small().color(GOOD));
                    } else if ui.small_button("Resolve").clicked()
                        && let Some(id) = c.get("id").and_then(Value::as_str)
                    {
                        app.studio.ask(StudioRequest::Call {
                            tag: COMMENT_ACTION.into(),
                            method: "POST".into(),
                            path: format!("/api/v1/projects/{{project}}/review/comments/{id}/resolve"),
                            body: None,
                        });
                    }
                });
            }
        }
        Err(m) => {
            ui.label(RichText::new(m).small().color(MUTED));
        }
    }
    ui.separator();

    // Approvals.
    ui.label(RichText::new("Approvals").strong().size(10.5));
    match list(app, APPROVALS) {
        Ok(approvals) if approvals.is_empty() => {
            ui.label(RichText::new("None yet.").small().color(MUTED));
        }
        Ok(approvals) => {
            for a in approvals.iter().take(8) {
                let status = a.get("status").and_then(Value::as_str).unwrap_or_default();
                let color = if status == "approved" { GOOD } else { ERROR };
                ui.label(
                    RichText::new(format!(
                        "{} — {}{}",
                        a.get("reviewer_name").and_then(Value::as_str).unwrap_or("Reviewer"),
                        if status == "approved" { "approved" } else { "changes requested" },
                        a.get("note").and_then(Value::as_str).filter(|n| !n.is_empty()).map(|n| format!(": {n}")).unwrap_or_default()
                    ))
                    .small()
                    .color(color),
                );
            }
        }
        Err(m) => {
            ui.label(RichText::new(m).small().color(MUTED));
        }
    }
    state_line(app, ui, LINK_ACTION, "");
    state_line(app, ui, COMMENT_ACTION, "");
}
