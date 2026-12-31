//! Organisations and alerts on Kalantra Studio (backend-ts), for the Settings page:
//! - **Organisations** (Enterprise tab): your organisations, making one, which organisation the
//!   open project belongs to (its owner chooses), each organisation's monthly AI spend and cap
//!   (owners set it; owners and admins see it) and its SCIM tokens (owners and admins).
//! - **Alerts** (Account tab): failed sign-ins piling up, spend reaching 80% or 100% of a budget or
//!   cap, and server errors, as Kalantra Studio records them, with Acknowledge.

use egui::{Color32, RichText};
use serde_json::{Value, json};

use crate::kalantraApp;
use crate::studio::{StudioRequest, StudioResponse};

const ORGS: &str = "org.list";
const PROJECT: &str = "org.project";
const CREATE: &str = "org.action.create";
const MOVE: &str = "org.action.move";
const CAP: &str = "org.action.cap";
const TOKEN_MADE: &str = "org.scim.made";
const TOKEN_ACTION: &str = "org.action.scim";
const ALERTS: &str = "alerts.list";
const ACK: &str = "alerts.action.ack";

const MUTED: Color32 = Color32::from_rgb(150, 160, 178);
const ERROR: Color32 = Color32::from_rgb(255, 150, 150);
const GOOD: Color32 = Color32::from_rgb(138, 232, 180);
const WARN: Color32 = Color32::from_rgb(240, 200, 120);
const GOLD: Color32 = Color32::from_rgb(236, 200, 110);

fn spend_tag(org: &str) -> String {
    format!("org.spend.{org}")
}
fn tokens_tag(org: &str) -> String {
    format!("org.scim.{org}")
}

/// What is typed on the cards, kept between frames.
#[derive(Clone, Default)]
struct Drafts {
    new_org: String,
    token_label: String,
    /// The cap being typed, per organisation.
    caps: Vec<(String, f64)>,
    show_acknowledged: bool,
}

fn drafts_id() -> egui::Id {
    egui::Id::unique("kalantra.org.studio.drafts")
}

fn call(app: &mut kalantraApp, tag: &str, method: &str, path: String, body: Option<Value>) {
    app.studio.ask(StudioRequest::Call { tag: tag.into(), method: method.into(), path, body });
}
fn get(app: &mut kalantraApp, tag: &str, path: String) {
    call(app, tag, "GET", path, None);
}

fn ok(app: &kalantraApp, tag: &str) -> Option<Value> {
    match app.studio.response(tag) {
        Some(StudioResponse::Ok(v)) => Some(v.clone()),
        _ => None,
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

fn not_signed_in(app: &kalantraApp, ui: &mut egui::Ui, what: &str) -> bool {
    if app.studio.connected() {
        return false;
    }
    ui.label(RichText::new(app.studio.summary()).size(11.0).color(MUTED));
    ui.label(RichText::new(format!("Sign in to Kalantra Studio to see {what}.")).size(11.0).color(MUTED));
    true
}

/// The organisations the account belongs to: (id, name, role).
fn orgs(app: &kalantraApp) -> Vec<(String, String, String)> {
    ok(app, ORGS)
        .and_then(|v| v.get("orgs").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .map(|o| (s(o, "id").to_string(), s(o, "name").to_string(), s(o, "role").to_string()))
        .collect()
}

fn refresh_orgs(app: &mut kalantraApp) {
    get(app, ORGS, "/api/v1/orgs".into());
    get(app, PROJECT, "/api/v1/projects/{project}".into());
}

fn refresh_org(app: &mut kalantraApp, org: &str) {
    get(app, &spend_tag(org), format!("/api/v1/orgs/{org}/spend"));
    get(app, &tokens_tag(org), format!("/api/v1/orgs/{org}/scim-tokens"));
}

/// Reloads what an action changed once it has finished.
fn follow_up(app: &mut kalantraApp) {
    if ok(app, CREATE).is_some() || ok(app, MOVE).is_some() {
        app.studio.responses.remove(CREATE);
        app.studio.responses.remove(MOVE);
        refresh_orgs(app);
    }
    for tag in [CAP, TOKEN_ACTION] {
        if let Some(done) = ok(app, tag) {
            app.studio.responses.remove(tag);
            let org = s(&done, "org_id").to_string();
            if org.is_empty() {
                for (id, _, _) in orgs(app) {
                    refresh_org(app, &id);
                }
            } else {
                refresh_org(app, &org);
            }
        }
    }
    if let Some(made) = ok(app, TOKEN_MADE)
        && made.get("listed").is_none()
    {
        // Keep the new token on screen (shown once), and reload the lists.
        let mut shown = made.clone();
        shown["listed"] = json!(true);
        app.studio.responses.insert(TOKEN_MADE.into(), StudioResponse::Ok(shown));
        for (id, _, _) in orgs(app) {
            get(app, &tokens_tag(&id), format!("/api/v1/orgs/{id}/scim-tokens"));
        }
    }
    if ok(app, ACK).is_some() {
        app.studio.responses.remove(ACK);
        app.studio.responses.remove(ALERTS);
    }
}

/// The Organisations card (Settings ▸ Enterprise).
pub fn show_orgs(app: &mut kalantraApp, ui: &mut egui::Ui) {
    if not_signed_in(app, ui, "your organisations, their AI spending caps and SCIM tokens") {
        return;
    }
    if app.studio.response(ORGS).is_none() {
        refresh_orgs(app);
    }
    follow_up(app);
    let mut drafts: Drafts = ui.ctx().data_mut(|d| d.get_temp(drafts_id())).unwrap_or_default();
    let list = orgs(app);

    ui.horizontal(|ui| {
        ui.label(RichText::new(if list.is_empty() { "You are in no organisation yet.".to_string() } else { format!("{} organisation(s)", list.len()) }).size(11.0));
        if ui.small_button("Refresh").clicked() {
            refresh_orgs(app);
            for (id, _, _) in &list {
                refresh_org(app, id);
            }
        }
    });
    if let Some(StudioResponse::Failed(m)) = app.studio.response(ORGS) {
        ui.label(RichText::new(m).small().color(ERROR));
    }
    ui.horizontal(|ui| {
        ui.add(egui::TextEdit::singleline(&mut drafts.new_org).hint_text("New organisation name").desired_width(200.0));
        if ui.add_enabled(!drafts.new_org.trim().is_empty(), egui::Button::new("Create organisation")).clicked() {
            call(app, CREATE, "POST", "/api/v1/orgs".into(), Some(json!({"name": drafts.new_org.trim()})));
            drafts.new_org.clear();
        }
    });
    state_line(app, ui, CREATE);

    // --- The open project's organisation ---
    if let Some(project) = ok(app, PROJECT) {
        ui.add_space(4.0);
        let owner = s(&project, "role") == "owner";
        let current = project.get("org_id").and_then(Value::as_str).map(str::to_string);
        let name_of = |id: &Option<String>| match id {
            Some(id) => list.iter().find(|(o, _, _)| o == id).map(|(_, n, _)| n.clone()).unwrap_or_else(|| "another organisation".into()),
            None => "no organisation (personal)".into(),
        };
        ui.horizontal(|ui| {
            ui.label(RichText::new(format!("This project (“{}”) belongs to:", s(&project, "name"))).size(11.0));
            let mut chosen = current.clone();
            ui.add_enabled_ui(owner && !list.is_empty(), |ui| {
                egui::ComboBox::from_id_salt("org.project.choice").selected_text(name_of(&chosen)).show_ui(ui, |ui| {
                    ui.selectable_value(&mut chosen, None, "No organisation (personal)");
                    for (id, name, _) in &list {
                        ui.selectable_value(&mut chosen, Some(id.clone()), name);
                    }
                });
            });
            if chosen != current {
                call(app, MOVE, "PUT", "/api/v1/projects/{project}/org".into(), Some(json!({"org_id": chosen})));
            }
        });
        if !owner {
            ui.label(RichText::new("Only the project's owner moves it into or out of an organisation.").small().color(MUTED));
        }
        state_line(app, ui, MOVE);
    }

    // --- Each organisation ---
    for (id, name, role) in &list {
        ui.separator();
        ui.horizontal(|ui| {
            ui.label(RichText::new(name).strong().size(11.5));
            ui.label(RichText::new(format!("you are {role}")).small().color(GOLD));
        });
        if role == "member" {
            ui.label(RichText::new("Its owners and admins see its spend and manage its SCIM tokens.").small().color(MUTED));
            continue;
        }
        if app.studio.response(&spend_tag(id)).is_none() {
            refresh_org(app, id);
        }
        // Spend and cap.
        match app.studio.response(&spend_tag(id)).cloned() {
            Some(StudioResponse::Ok(spend)) => {
                let spent = spend.get("spent_usd").and_then(Value::as_f64).unwrap_or(0.0);
                let cap = spend.get("monthly_cap_usd").and_then(Value::as_f64);
                match cap {
                    Some(cap) => {
                        let frac = if cap > 0.0 { (spent / cap).clamp(0.0, 1.0) as f32 } else { 1.0 };
                        ui.add(egui::ProgressBar::new(frac).text(format!("${spent:.2} of ${cap:.2} this month")).desired_width(320.0));
                        if spent >= cap {
                            ui.label(RichText::new("The cap is reached: cloud AI is refused for its projects until next month or a higher cap.").small().color(WARN));
                        }
                    }
                    None => {
                        ui.label(RichText::new(format!("${spent:.2} spent this month · no cap (each project's own budget still applies)")).small());
                    }
                }
                for p in spend.get("projects").and_then(Value::as_array).cloned().unwrap_or_default() {
                    ui.label(RichText::new(format!("   {} · ${:.2}", s(&p, "name"), p.get("spent_usd").and_then(Value::as_f64).unwrap_or(0.0))).small().color(MUTED));
                }
                if role == "owner" {
                    let mut typed = drafts.caps.iter().find(|(o, _)| o == id).map(|(_, v)| *v).unwrap_or(cap.unwrap_or(100.0));
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("Monthly AI cap ($)").small());
                        if ui.add(egui::DragValue::new(&mut typed).speed(1.0).range(0.0..=1_000_000.0).fixed_decimals(2)).changed() {
                            drafts.caps.retain(|(o, _)| o != id);
                            drafts.caps.push((id.clone(), typed));
                        }
                        if ui.button(if cap.is_some() { "Save cap" } else { "Set cap" }).clicked() {
                            call(app, CAP, "PATCH", format!("/api/v1/orgs/{id}/cap"), Some(json!({"monthly_cap_usd": typed})));
                            drafts.caps.retain(|(o, _)| o != id);
                        }
                        if cap.is_some() && ui.button("Remove cap").clicked() {
                            call(app, CAP, "PATCH", format!("/api/v1/orgs/{id}/cap"), Some(json!({"monthly_cap_usd": null})));
                        }
                    });
                } else {
                    ui.label(RichText::new("Only owners change the cap.").small().color(MUTED));
                }
            }
            Some(StudioResponse::Failed(m)) => {
                ui.label(RichText::new(m).small().color(ERROR));
            }
            _ => {
                ui.label(RichText::new("Loading…").small().color(MUTED));
            }
        }

        // SCIM tokens.
        ui.label(RichText::new("SCIM tokens (directory sync)").small().strong());
        if let Some(StudioResponse::Ok(tokens)) = app.studio.response(&tokens_tag(id)).cloned() {
            let rows = tokens.get("tokens").and_then(Value::as_array).cloned().unwrap_or_default();
            if rows.is_empty() {
                ui.label(RichText::new("None yet.").small().color(MUTED));
            }
            for t in rows {
                ui.horizontal_wrapped(|ui| {
                    let revoked = t.get("revoked_at").and_then(Value::as_str).is_some();
                    let used = t.get("last_used_at").and_then(Value::as_str).map(|u| format!("last used {}", u.get(..16).unwrap_or(u).replace('T', " "))).unwrap_or_else(|| "never used".into());
                    ui.label(RichText::new(format!("{} · {}", s(&t, "label"), if revoked { "revoked".to_string() } else { used })).small().color(if revoked { MUTED } else { Color32::WHITE }));
                    if !revoked && ui.small_button("Revoke").clicked() {
                        call(app, TOKEN_ACTION, "DELETE", format!("/api/v1/orgs/{id}/scim-tokens/{}", s(&t, "id")), None);
                    }
                });
            }
        }
        ui.horizontal(|ui| {
            ui.add(egui::TextEdit::singleline(&mut drafts.token_label).hint_text("Label, e.g. Okta").desired_width(140.0));
            if ui.button("New SCIM token").clicked() {
                let label = if drafts.token_label.trim().is_empty() { "Directory sync".to_string() } else { drafts.token_label.trim().to_string() };
                call(app, TOKEN_MADE, "POST", format!("/api/v1/orgs/{id}/scim-tokens"), Some(json!({"label": label})));
                drafts.token_label.clear();
            }
        });
    }
    if let Some(made) = ok(app, TOKEN_MADE)
        && let Some(token) = made.get("token").and_then(Value::as_str)
    {
        ui.separator();
        ui.label(RichText::new(format!("New SCIM token “{}” (shown once: put it in your directory's SCIM settings now):", s(&made, "label"))).small());
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new(token).small().monospace());
            if ui.small_button("Copy").clicked() {
                ui.ctx().copy_text(token.to_string());
                app.ui.status = "Copied the SCIM token".into();
            }
            if ui.small_button("Done").clicked() {
                app.studio.responses.remove(TOKEN_MADE);
            }
        });
        ui.label(RichText::new("SCIM endpoint: <Kalantra Studio address>/scim/v2/Users. Deactivating someone there removes them from the organisation.").small().color(MUTED));
    }
    state_line(app, ui, TOKEN_MADE);
    state_line(app, ui, TOKEN_ACTION);
    state_line(app, ui, CAP);
    ui.ctx().data_mut(|d| d.insert_temp(drafts_id(), drafts));
}

/// The Alerts card (Settings ▸ Account).
pub fn show_alerts(app: &mut kalantraApp, ui: &mut egui::Ui) {
    if not_signed_in(app, ui, "alerts about your account, budgets and organisations") {
        return;
    }
    follow_up(app);
    let mut drafts: Drafts = ui.ctx().data_mut(|d| d.get_temp(drafts_id())).unwrap_or_default();
    if app.studio.response(ALERTS).is_none() {
        get(app, ALERTS, format!("/api/v1/alerts{}", if drafts.show_acknowledged { "?all=1" } else { "" }));
    }
    ui.horizontal(|ui| {
        if ui.checkbox(&mut drafts.show_acknowledged, "Show acknowledged").changed() {
            app.studio.responses.remove(ALERTS);
        }
        if ui.small_button("Refresh").clicked() {
            app.studio.responses.remove(ALERTS);
        }
    });
    match app.studio.response(ALERTS).cloned() {
        Some(StudioResponse::Ok(v)) => {
            let alerts = v.get("alerts").and_then(Value::as_array).cloned().unwrap_or_default();
            if alerts.is_empty() {
                ui.label(RichText::new("No alerts.").small().color(GOOD));
            }
            for a in alerts {
                ui.horizontal_wrapped(|ui| {
                    let at = s(&a, "created_at");
                    let acknowledged = a.get("acknowledged_at").and_then(Value::as_str).is_some();
                    let color = if acknowledged { MUTED } else if s(&a, "kind").starts_with("spend") || s(&a, "kind") == "signin.failures" { WARN } else { Color32::WHITE };
                    ui.label(RichText::new(at.get(..16).unwrap_or(at).replace('T', " ")).small().color(MUTED));
                    ui.label(RichText::new(s(&a, "message")).small().color(color));
                    if !acknowledged && ui.small_button("Acknowledge").clicked() {
                        call(app, ACK, "POST", format!("/api/v1/alerts/{}/ack", s(&a, "id")), Some(json!({})));
                    }
                });
            }
        }
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m).small().color(ERROR));
        }
        _ => {
            ui.label(RichText::new("Loading…").small().color(MUTED));
        }
    }
    state_line(app, ui, ACK);
    ui.label(RichText::new("Kalantra Studio sends no email yet: alerts are shown here (and posted to its webhook, when one is set).").small().color(MUTED));
    ui.ctx().data_mut(|d| d.insert_temp(drafts_id(), drafts));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_per_organisation() {
        assert_eq!(spend_tag("o1"), "org.spend.o1");
        assert_ne!(tokens_tag("o1"), tokens_tag("o2"));
    }
}
