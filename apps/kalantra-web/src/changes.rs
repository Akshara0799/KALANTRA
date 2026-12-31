//! `kalantra:changed` on `window`: tells page scripts (Tantra's panel) that the project changed,
//! so they need not poll. Sent after a frame in which the revision, the open document or the clip
//! selection changed, with `detail: {revision, documentEpoch, selection}`.

use kalantra_engine::Session;
use serde_json::json;

#[derive(Default)]
pub struct ChangeNotice {
    last: Option<(u64, u64, Vec<u64>)>,
}

impl ChangeNotice {
    pub fn tick(&mut self, session: &Session) {
        let now = (session.revision, session.document_epoch, session.state.selection.iter().map(|c| c.0).collect::<Vec<_>>());
        if self.last.as_ref() == Some(&now) {
            return;
        }
        let first = self.last.is_none();
        self.last = Some(now.clone());
        if first {
            return; // nothing has changed yet; scripts read the state when they start
        }
        let detail = json!({"revision": now.0, "documentEpoch": now.1, "selection": now.2});
        let Some(window) = web_sys::window() else { return };
        let init = web_sys::CustomEventInit::new();
        init.set_detail(&crate::api::to_js(&detail));
        if let Ok(event) = web_sys::CustomEvent::new_with_event_init_dict("kalantra:changed", &init) {
            let _ = window.dispatch_event(&event);
        }
    }
}
