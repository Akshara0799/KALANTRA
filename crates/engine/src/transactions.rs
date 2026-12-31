//! Edit transactions for agents (Tantra): several commands as one undo step, with savepoints.
//!
//! `history.begin {label}` opens a transaction; every edit made while it is open is kept as usual,
//! and `history.commit` folds them into one undo step called `label` (as [`Session::edit_group`]
//! does for code). `history.rollback` takes them all back and leaves the history as it was;
//! `history.rollback {to}` takes back only the edits made since `history.savepoint` returned `to`
//! and keeps the transaction open, so one failed command can be undone on its own.
//!
//! While a transaction is open, Undo and Redo are not available (the steps inside it are not the
//! user's to take back one by one), and the history keeps every step whatever its limit. Opening
//! another project ends the transaction: its checkpoints belong to the old document.

use serde_json::{Value, json};

use crate::commands::{CommandSpec, bad, str_p};
use crate::{Checkpoint, Result, Session};

/// An open `history.begin`.
pub(crate) struct OpenTransaction {
    label: String,
    /// The document it was opened on (`Session::document_epoch`).
    epoch: u64,
    /// The history limit to restore when it closes.
    limit: usize,
    start: Checkpoint,
    savepoints: Vec<Checkpoint>,
}

impl Session {
    /// The open transaction's label, if one is open on the current document.
    pub fn transaction_label(&self) -> Option<&str> {
        self.transaction.as_ref().filter(|t| t.epoch == self.document_epoch).map(|t| t.label.as_str())
    }

    /// Ends a transaction left over from another document: its checkpoints no longer apply.
    fn drop_stale_transaction(&mut self) {
        if let Some(t) = &self.transaction
            && t.epoch != self.document_epoch
        {
            self.history.limit = t.limit;
            self.transaction = None;
        }
    }

    fn close_transaction(&mut self) -> Option<OpenTransaction> {
        let t = self.transaction.take()?;
        self.history.limit = t.limit;
        Some(t)
    }
}

const NOT_OPEN: &str = "no transaction is open (history.begin)";

fn begin(s: &mut Session, p: &Value) -> Result<Value> {
    s.drop_stale_transaction();
    if let Some(label) = s.transaction_label() {
        return Err(bad("history.begin", format!("a transaction is already open: {label}")));
    }
    let label = str_p(p, "label").filter(|l| !l.trim().is_empty()).unwrap_or("Transaction").to_string();
    let start = s.checkpoint();
    let limit = s.history.limit;
    // every step must stay until the transaction ends, or rollback could not find its start
    s.history.limit = usize::MAX;
    s.history.merge_key = None;
    s.transaction = Some(OpenTransaction { label: label.clone(), epoch: s.document_epoch, limit, start, savepoints: Vec::new() });
    Ok(json!({"label": label, "revision": s.revision}))
}

fn savepoint(s: &mut Session, _p: &Value) -> Result<Value> {
    s.drop_stale_transaction();
    let cp = s.checkpoint();
    let t = s.transaction.as_mut().ok_or_else(|| bad("history.savepoint", NOT_OPEN))?;
    t.savepoints.push(cp);
    Ok(json!({"savepoint": t.savepoints.len() - 1}))
}

fn rollback(s: &mut Session, p: &Value) -> Result<Value> {
    s.drop_stale_transaction();
    let Some(t) = s.transaction.as_mut() else { return Err(bad("history.rollback", NOT_OPEN)) };
    if let Some(to) = p.get("to").filter(|v| !v.is_null()) {
        let i = to.as_u64().map(|i| i as usize).filter(|i| *i < t.savepoints.len());
        let i = i.ok_or_else(|| bad("history.rollback", "`to` is not a savepoint of this transaction"))?;
        let cp = t.savepoints.drain(i..).next().expect("the savepoint exists");
        s.roll_back(cp);
        return Ok(json!({"rolledBackTo": i, "open": true, "revision": s.revision}));
    }
    let t = s.close_transaction().expect("checked above");
    s.roll_back(t.start);
    Ok(json!({"open": false, "revision": s.revision}))
}

fn commit(s: &mut Session, _p: &Value) -> Result<Value> {
    s.drop_stale_transaction();
    let t = s.close_transaction().ok_or_else(|| bad("history.commit", NOT_OPEN))?;
    let steps = s.history.undo.len().saturating_sub(t.start.undo);
    if steps > 0 {
        // the project from before the first edit, under the transaction's label
        let (_, first, origin, _) = s.history.undo[t.start.undo].clone();
        s.history.undo.truncate(t.start.undo);
        s.history.undo.push((t.label.clone(), first, origin, None));
        s.history.merge_key = None;
    }
    while s.history.undo.len() > s.history.limit {
        s.history.undo.remove(0);
    }
    Ok(json!({"label": t.label, "steps": steps, "revision": s.revision}))
}

/// Undo and Redo are not available while a transaction is open.
pub(crate) fn not_in_transaction(s: &Session) -> std::result::Result<(), String> {
    match s.transaction_label() {
        Some(label) => Err(format!("a transaction is open ({label})")),
        None => Ok(()),
    }
}

fn always(_: &Session) -> std::result::Result<(), String> {
    Ok(())
}

pub(crate) fn commands() -> Vec<CommandSpec> {
    vec![
        CommandSpec {
            id: "history.begin",
            label: "Begin Transaction",
            menu: &[],
            shortcut: None,
            params: r#"{"label":str?} (the edits until history.commit become one undo step)"#,
            enabled: always,
            run: begin,
            journal: true,
            named: Default::default(),
        },
        CommandSpec {
            id: "history.savepoint",
            label: "Transaction Savepoint",
            menu: &[],
            shortcut: None,
            params: "{} (returns {savepoint}; history.rollback {to} returns to it)",
            enabled: always,
            run: savepoint,
            journal: true,
            named: Default::default(),
        },
        CommandSpec {
            id: "history.rollback",
            label: "Roll Back Transaction",
            menu: &[],
            shortcut: None,
            params: r#"{"to":savepoint?} (without `to`: the whole transaction, which ends)"#,
            enabled: always,
            run: rollback,
            journal: true,
            named: Default::default(),
        },
        CommandSpec {
            id: "history.commit",
            label: "Commit Transaction",
            menu: &[],
            shortcut: None,
            params: "{}",
            enabled: always,
            run: commit,
            journal: true,
            named: Default::default(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::Session;

    /// A session with a sequence, and an edit that adds one undo step each time.
    fn session() -> Session {
        let mut s = Session::default();
        s.execute("file.newSequence", json!({"name": "Seq", "video": 1, "audio": 1})).unwrap();
        s
    }

    fn rename(s: &mut Session, name: &str) {
        s.execute("timeline.setTrack", json!({"track": "V1", "name": name})).unwrap();
    }

    fn track_name(s: &Session) -> String {
        s.active_sequence().unwrap().video_tracks[0].name.clone()
    }

    #[test]
    fn commit_folds_the_edits_into_one_undo_step() {
        let mut s = session();
        let (steps, before) = (s.history.undo.len(), track_name(&s));
        s.execute("history.begin", json!({"label": "Tantra: rename twice"})).unwrap();
        rename(&mut s, "A");
        rename(&mut s, "B");
        let r = s.execute("history.commit", json!({})).unwrap();
        assert_eq!(r["steps"], json!(2));
        assert_eq!(s.history.undo.len(), steps + 1);
        assert_eq!(s.history.undo.last().unwrap().0, "Tantra: rename twice");
        assert!(s.undo().is_some());
        assert_eq!(track_name(&s), before, "one Undo takes back both edits");
    }

    #[test]
    fn rollback_restores_the_project_and_the_history() {
        let mut s = session();
        let (steps, before) = (s.history.undo.len(), track_name(&s));
        s.execute("history.begin", json!({})).unwrap();
        rename(&mut s, "A");
        rename(&mut s, "B");
        let revision = s.revision;
        s.execute("history.rollback", json!({})).unwrap();
        assert_eq!(track_name(&s), before);
        assert_eq!(s.history.undo.len(), steps);
        assert!(s.revision > revision, "the revision never goes back");
        assert!(s.transaction_label().is_none());
    }

    #[test]
    fn a_savepoint_takes_back_only_the_later_edits_and_keeps_the_transaction() {
        let mut s = session();
        s.execute("history.begin", json!({"label": "T"})).unwrap();
        rename(&mut s, "A");
        let sp = s.execute("history.savepoint", json!({})).unwrap()["savepoint"].clone();
        rename(&mut s, "B");
        s.execute("history.rollback", json!({"to": sp})).unwrap();
        assert_eq!(track_name(&s), "A");
        assert_eq!(s.transaction_label(), Some("T"));
        assert_eq!(s.execute("history.commit", json!({})).unwrap()["steps"], json!(1));
    }

    #[test]
    fn undo_and_a_second_begin_are_refused_while_open() {
        let mut s = session();
        rename(&mut s, "A");
        s.execute("history.begin", json!({})).unwrap();
        assert!(s.execute("edit.undo", json!({})).is_err());
        assert!(s.undo().is_none());
        assert!(s.execute("history.clear", json!({})).is_err());
        assert!(s.execute("history.begin", json!({})).is_err());
        assert!(s.execute("history.list", json!({})).unwrap()["transaction"].is_string());
        s.execute("history.commit", json!({})).unwrap();
        assert!(s.execute("edit.undo", json!({})).is_ok());
    }

    #[test]
    fn commit_and_rollback_need_an_open_transaction_and_a_new_project_ends_it() {
        let mut s = session();
        assert!(s.execute("history.commit", json!({})).is_err());
        assert!(s.execute("history.rollback", json!({})).is_err());
        assert!(s.execute("history.savepoint", json!({})).is_err());
        s.execute("history.begin", json!({})).unwrap();
        s.execute("file.newProject", json!({"force": true})).unwrap();
        assert!(s.transaction_label().is_none(), "the checkpoints belonged to the old project");
        assert!(s.execute("history.commit", json!({})).is_err());
        assert_eq!(s.history.limit, 200, "the history limit is restored");
    }

    #[test]
    fn project_inspect_reports_the_document_epoch_and_the_transaction() {
        let mut s = session();
        let p = s.execute("project.inspect", json!({})).unwrap();
        assert_eq!(p["documentEpoch"], json!(s.document_epoch));
        assert!(p["transaction"].is_null());
        s.execute("history.begin", json!({"label": "T"})).unwrap();
        assert_eq!(s.execute("project.inspect", json!({})).unwrap()["transaction"], json!("T"));
    }
}
