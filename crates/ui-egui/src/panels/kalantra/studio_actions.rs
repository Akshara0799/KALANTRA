//! Kalantra Studio actions that move files, as commands Tantra's panel can run (docs/PRODUCTION_V1.md
//! T-04): save the project as a revision, send a clip or the review copy, bring a library file
//! into the bin, take or release the editing lock. They do what the Collab, Review and Media pages'
//! buttons do, through the same Kalantra Studio connection (`crate::studio`), on desktop and web.
//!
//! Each command starts its work and answers at once with a ticket (`{"tag": …}`); uploads and
//! downloads take a while. `studio.actionStatus {tag}` answers `pending`, `done` with the result,
//! or `failed` with the reason. Work that needs more than one request (a library file is listed,
//! downloaded, then imported) is moved on by `tick`, which the hosts call every frame, so it
//! finishes whichever page is showing.
//!
//! Not here: opening a revision (it replaces the project under a running Tantra plan, as
//! `file.open` would) and fetching and relinking missing media (the Media page's guided steps).

use serde_json::{Value, json};

use super::page_collab_studio::query_value;
use super::page_media_studio::{bin_files, destination, media_dir};
use crate::kalantraApp;
use crate::studio::{EDIT_LOCK_TAG, StudioRequest, StudioResponse};

/// The commands this module answers.
pub const COMMANDS: &[&str] =
    &["studio.saveRevision", "studio.sendClip", "studio.sendReviewCopy", "studio.addToBin", "studio.setEditing", "studio.actionStatus"];

/// How an action stands. `Waiting` names the Kalantra Studio request it waits for.
#[derive(Debug, Clone, PartialEq)]
pub enum ActionState {
    Waiting(Stage),
    Done(Value),
    Failed(String),
}

/// What an action does once the request it waits for has answered.
#[derive(Debug, Clone, PartialEq)]
pub enum Stage {
    /// The answer is the result.
    Answer { tag: String },
    /// `studio.addToBin`: the project (for its folder name) and the library list.
    LibraryListed { project: String, library: String, file: String },
    /// `studio.addToBin`: the download, then the import.
    Downloaded { tag: String },
}

fn err<T>(message: impl Into<String>) -> Result<T, String> {
    Err(message.into())
}

/// Starts an action, or answers `studio.actionStatus`; `None` for any other command.
pub fn route(app: &mut kalantraApp, id: &str, params: &Value) -> Option<Result<Value, String>> {
    if !COMMANDS.contains(&id) {
        return None;
    }
    if id == "studio.actionStatus" {
        return Some(status(app, params));
    }
    Some(start(app, id, params))
}

fn status(app: &kalantraApp, params: &Value) -> Result<Value, String> {
    let tag = params.get("tag").and_then(Value::as_str).ok_or("studio.actionStatus needs a tag")?;
    match app.studio.actions.get(tag) {
        None => err(format!("no Kalantra Studio action {tag}")),
        Some(ActionState::Waiting(_)) => Ok(json!({"state": "pending"})),
        Some(ActionState::Done(result)) => Ok(json!({"state": "done", "result": result})),
        Some(ActionState::Failed(message)) => Ok(json!({"state": "failed", "message": message})),
    }
}

fn start(app: &mut kalantraApp, id: &str, params: &Value) -> Result<Value, String> {
    if !app.studio.connected() {
        return err("Sign in to Kalantra Studio first (Settings, or the Tantra panel).");
    }
    let linked = app.session.project.studio.studio_links.contains_key(&app.studio.base_url);
    app.studio.next_action += 1;
    let tag = format!("tantra.{}.{}", id.trim_start_matches("studio."), app.studio.next_action);
    let state = match id {
        "studio.saveRevision" => {
            let label = params.get("label").and_then(Value::as_str).map(str::trim).unwrap_or_default();
            if label.is_empty() || label.chars().count() > 120 {
                return err("A revision needs a label of 1 to 120 characters.");
            }
            if !linked {
                return err("This project is not linked to Kalantra Studio yet: open the Collab page once to link it.");
            }
            let file = crate::studio::scratch_file("kalantra-revision.fcproj");
            app.session
                .execute("file.saveCopy", json!({"path": file.to_string_lossy()}))
                .map_err(|e| format!("The project could not be saved for the revision: {e}"))?;
            app.studio.ask(StudioRequest::SendFile {
                tag: tag.clone(),
                file,
                path: format!("/api/v1/projects/{{project}}/revisions/file?label={}&branch=main", query_value(label)),
            });
            ActionState::Waiting(Stage::Answer { tag: tag.clone() })
        }
        "studio.sendClip" => {
            let item = params.get("item").and_then(Value::as_u64).ok_or("studio.sendClip needs the clip's bin item id")?;
            let Some(clip) = bin_files(app).into_iter().find(|f| f.id == item) else {
                return err("That clip is not a file on this computer, so it cannot be sent.");
            };
            if clip.size.is_none() {
                return err(format!("The file of “{}” cannot be read here, so it cannot be sent.", clip.name));
            }
            let tags: Vec<String> = clip.tags.iter().filter(|t| !t.trim().is_empty() && t.len() <= 64).cloned().collect();
            app.studio.ask(StudioRequest::Upload { tag: tag.clone(), file: clip.path, tags, fingerprint: clip.fingerprint });
            ActionState::Waiting(Stage::Answer { tag: tag.clone() })
        }
        "studio.sendReviewCopy" => {
            // As the Review page: the newest finished export the editor can read.
            let Some(path) = app
                .session
                .export_queue
                .items
                .iter()
                .filter(|i| i.status == kalantra_engine::export_tools::QueueStatus::Done)
                .map(|i| std::path::PathBuf::from(&i.settings.path))
                .filter(|p| crate::studio::file_size(&app.session, p).is_some())
                .last()
            else {
                return err("There is no finished export to send: export the cut first.");
            };
            app.studio.ask(StudioRequest::Upload { tag: tag.clone(), file: path, tags: vec!["review".into()], fingerprint: None });
            ActionState::Waiting(Stage::Answer { tag: tag.clone() })
        }
        "studio.addToBin" => {
            let file = params.get("file").and_then(Value::as_str).filter(|f| !f.is_empty() && f.len() <= 64).ok_or("studio.addToBin needs the library file's id")?;
            let project = format!("{tag}.project");
            let library = format!("{tag}.library");
            for (t, path) in [(&project, "/api/v1/projects/{project}"), (&library, "/api/v1/projects/{project}/media")] {
                app.studio.ask(StudioRequest::Call { tag: t.clone(), method: "GET".into(), path: path.into(), body: None });
            }
            ActionState::Waiting(Stage::LibraryListed { project, library, file: file.to_string() })
        }
        "studio.setEditing" => {
            let on = params.get("on").and_then(Value::as_bool).ok_or("studio.setEditing needs on: true or false")?;
            if on {
                // A fresh answer: the lock is asked for now (heartbeat) and its answer is the result.
                app.studio.responses.remove(EDIT_LOCK_TAG);
                app.studio.set_editing(true);
                app.studio.heartbeat(web_time::Instant::now());
                ActionState::Waiting(Stage::Answer { tag: EDIT_LOCK_TAG.into() })
            } else {
                app.studio.set_editing(false);
                ActionState::Done(json!({"editing": false}))
            }
        }
        _ => return err(format!("unknown Kalantra Studio action {id}")),
    };
    app.studio.actions.insert(tag.clone(), state);
    Ok(json!({"tag": tag}))
}

/// Moves each waiting action on once the request it waits for has answered. Called every frame.
pub fn tick(app: &mut kalantraApp) {
    let waiting: Vec<(String, Stage)> = app
        .studio
        .actions
        .iter()
        .filter_map(|(tag, state)| match state {
            ActionState::Waiting(stage) => Some((tag.clone(), stage.clone())),
            _ => None,
        })
        .collect();
    for (tag, stage) in waiting {
        if let Some(next) = advance(app, &stage) {
            app.studio.actions.insert(tag, next);
        }
    }
}

/// The answer under `tag` once it is in: `Ok` or `Err` with the reason.
fn answered(app: &kalantraApp, tag: &str) -> Option<Result<Value, String>> {
    match app.studio.response(tag)? {
        StudioResponse::Pending => None,
        StudioResponse::Ok(v) => Some(Ok(v.clone())),
        StudioResponse::Failed(m) => Some(Err(m.clone())),
    }
}

fn advance(app: &mut kalantraApp, stage: &Stage) -> Option<ActionState> {
    match stage {
        Stage::Answer { tag } => {
            let answer = answered(app, tag)?;
            if tag == EDIT_LOCK_TAG {
                // Asked by Tantra, a refused lock is not retried in the background (the Collab
                // page's checkbox does retry): the editing flag goes off again.
                if let Err(m) = answer {
                    app.studio.set_editing(false);
                    return Some(ActionState::Failed(format!("{m}. The lock was not taken.")));
                }
            } else {
                app.studio.responses.remove(tag);
            }
            Some(match answer {
                Ok(v) => ActionState::Done(v),
                Err(m) => ActionState::Failed(m),
            })
        }
        Stage::LibraryListed { project, library, file } => {
            let listed = answered(app, library)?;
            let named = answered(app, project)?;
            app.studio.responses.remove(library);
            app.studio.responses.remove(project);
            let items = match listed {
                Ok(Value::Array(items)) => items,
                Ok(_) => Vec::new(),
                Err(m) => return Some(ActionState::Failed(m)),
            };
            let Some(item) = items.iter().find(|i| i.get("id").and_then(Value::as_str) == Some(file.as_str())) else {
                return Some(ActionState::Failed(format!("There is no file {file} in the project's library.")));
            };
            let filename = item.get("filename").and_then(Value::as_str).unwrap_or("file").to_string();
            let size = item.get("size_bytes").and_then(Value::as_u64).unwrap_or(0);
            let project_name = named.ok().and_then(|p| p.get("name").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
            let size_of = |p: &std::path::Path| crate::studio::file_size(&app.session, p);
            let (dest, there) = destination(&media_dir(app, &project_name), &filename, size, &size_of);
            if there {
                return Some(import(app, &dest.to_string_lossy()));
            }
            let tag = format!("{library}.download");
            app.studio.ask(StudioRequest::Download { tag: tag.clone(), path: format!("/api/v1/projects/{{project}}/media/{file}/download"), dest });
            Some(ActionState::Waiting(Stage::Downloaded { tag }))
        }
        Stage::Downloaded { tag } => {
            let answer = answered(app, tag)?;
            app.studio.responses.remove(tag);
            Some(match answer {
                Ok(done) => import(app, done.get("path").and_then(Value::as_str).unwrap_or_default()),
                Err(m) => ActionState::Failed(m),
            })
        }
    }
}

fn import(app: &mut kalantraApp, path: &str) -> ActionState {
    match app.session.execute("file.import", json!({"paths": [path]})) {
        Ok(imported) => ActionState::Done(json!({"path": path, "imported": imported})),
        Err(e) => ActionState::Failed(format!("Downloaded to {path}, but it was not imported: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::StudioState;

    /// A signed-in app whose open project is linked to a Kalantra Studio project.
    fn app(linked: bool) -> kalantraApp {
        let mut app = kalantraApp::new(kalantra_engine::Session::default(), &egui::Context::default());
        app.studio.configured = true;
        app.studio.base_url = "https://studio.test".into();
        app.studio.state = StudioState::SignedIn { name: "Ada".into(), email: "ada@example.com".into() };
        if linked {
            std::sync::Arc::make_mut(&mut app.session.project).studio.studio_links.insert("https://studio.test".into(), "p1".into());
        }
        app
    }

    fn tag(reply: Result<Value, String>) -> String {
        reply.unwrap()["tag"].as_str().unwrap().to_string()
    }

    fn state(app: &kalantraApp, tag: &str) -> Value {
        status(app, &json!({"tag": tag})).unwrap()
    }

    #[test]
    fn answers_only_its_own_commands() {
        let mut app = app(true);
        assert!(route(&mut app, "timeline.razor", &json!({})).is_none());
        assert!(route(&mut app, "studio.actionStatus", &json!({"tag": "nope"})).unwrap().is_err());
    }

    #[test]
    fn refuses_when_signed_out_or_not_linked() {
        let mut signed_out = app(true);
        signed_out.studio.state = StudioState::SignedOut;
        let refused = route(&mut signed_out, "studio.saveRevision", &json!({"label": "v1"})).unwrap().unwrap_err();
        assert!(refused.contains("Sign in"));
        let mut unlinked = app(false);
        let refused = route(&mut unlinked, "studio.saveRevision", &json!({"label": "v1"})).unwrap().unwrap_err();
        assert!(refused.contains("not linked"));
        assert!(route(&mut app(true), "studio.saveRevision", &json!({"label": "  "})).unwrap().is_err());
    }

    #[test]
    fn a_review_copy_needs_a_finished_export() {
        let refused = route(&mut app(true), "studio.sendReviewCopy", &json!({})).unwrap().unwrap_err();
        assert!(refused.contains("export the cut first"));
        let refused = route(&mut app(true), "studio.sendClip", &json!({"item": 999})).unwrap().unwrap_err();
        assert!(refused.contains("not a file on this computer"));
    }

    #[test]
    fn a_library_file_is_listed_downloaded_then_imported_and_failures_are_reported() {
        let mut app = app(true);
        let t = tag(route(&mut app, "studio.addToBin", &json!({"file": "f1"})).unwrap());
        assert_eq!(state(&app, &t)["state"], "pending");
        assert_eq!(app.studio.requests.len(), 2, "the project and its library are asked for");
        let unique = format!("kalantra-test-{}", std::process::id());
        app.studio.responses.insert(format!("{t}.project"), StudioResponse::Ok(json!({"name": unique})));
        app.studio.responses.insert(format!("{t}.library"), StudioResponse::Ok(json!([{"id": "f1", "filename": "take.wav", "size_bytes": 3}])));
        tick(&mut app);
        assert!(matches!(app.studio.requests.last(), Some(StudioRequest::Download { path, .. }) if path.ends_with("/media/f1/download")));
        assert_eq!(state(&app, &t)["state"], "pending");
        // The download "finished" at a path that has no file: the import fails, and says so.
        app.studio.responses.insert(format!("{t}.library.download"), StudioResponse::Ok(json!({"path": "/nowhere/take.wav"})));
        tick(&mut app);
        let done = state(&app, &t);
        assert_eq!(done["state"], "failed");
        assert!(done["message"].as_str().unwrap().contains("not imported"));
    }

    #[test]
    fn a_file_missing_from_the_library_fails_clearly() {
        let mut app = app(true);
        let t = tag(route(&mut app, "studio.addToBin", &json!({"file": "zz"})).unwrap());
        app.studio.responses.insert(format!("{t}.project"), StudioResponse::Ok(json!({"name": "P"})));
        app.studio.responses.insert(format!("{t}.library"), StudioResponse::Ok(json!([])));
        tick(&mut app);
        assert!(state(&app, &t)["message"].as_str().unwrap().contains("no file zz"));
    }

    #[test]
    fn the_lock_is_asked_for_and_a_refusal_stops_the_retries() {
        let mut app = app(true);
        let t = tag(route(&mut app, "studio.setEditing", &json!({"on": true})).unwrap());
        assert!(app.studio.editing);
        assert!(app.studio.requests.iter().any(|r| matches!(r, StudioRequest::Call { tag, .. } if tag == EDIT_LOCK_TAG)));
        app.studio.responses.insert(EDIT_LOCK_TAG.into(), StudioResponse::Failed("Locked by Bo".into()));
        tick(&mut app);
        assert_eq!(state(&app, &t)["state"], "failed");
        assert!(!app.studio.editing, "not retried in the background");
        let off = tag(route(&mut app, "studio.setEditing", &json!({"on": false})).unwrap());
        assert_eq!(state(&app, &off)["state"], "done");
    }
}
