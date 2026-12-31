//! The Settings page's AI policy on Kalantra Studio (backend-ts): the project's cloud AI consent,
//! local-only switches and monthly budget, which the backend applies to Tantra's model calls and
//! to media jobs for everyone on the project. Members read it; the owner changes it here. A saved
//! change is copied into the project's own policy, so the rest of the app shows the same values.

use egui::{Color32, RichText};
use serde_json::{Value, json};

use crate::kalantraApp;
use crate::studio::{StudioRequest, StudioResponse};

const POLICY: &str = "settings.governance";
const SAVE: &str = "settings.governance.save";

const MUTED: Color32 = Color32::from_rgb(150, 160, 178);
const ERROR: Color32 = Color32::from_rgb(255, 150, 150);
const GOOD: Color32 = Color32::from_rgb(138, 232, 180);
const WARN: Color32 = Color32::from_rgb(240, 200, 120);
const GOLD: Color32 = Color32::from_rgb(236, 200, 110);

/// The switches Kalantra Studio keeps for the project.
#[derive(Clone, Debug, PartialEq)]
struct Policy {
    cloud_consent: bool,
    local_only_ai: bool,
    local_only_project: bool,
    training_opt_out: bool,
    budget_usd: f64,
    spent_usd: f64,
    owner: bool,
}

impl Policy {
    fn from_json(v: &Value) -> Self {
        let flag = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
        Self {
            cloud_consent: flag("cloud_consent_granted"),
            local_only_ai: flag("local_only_ai"),
            local_only_project: flag("local_only_project"),
            training_opt_out: flag("training_opt_out"),
            budget_usd: v.get("monthly_budget_usd").and_then(Value::as_f64).unwrap_or(0.0),
            spent_usd: v.get("monthly_spent_usd").and_then(Value::as_f64).unwrap_or(0.0),
            owner: v.get("role").and_then(Value::as_str).is_none_or(|r| r == "owner"),
        }
    }

    /// What Tantra and media jobs get from the backend under this policy, in one line.
    fn verdict(&self) -> (String, Color32) {
        if self.local_only_ai || self.local_only_project {
            ("Local-only: Kalantra Studio refuses cloud AI (Tantra's model and paid media) for this project.".into(), WARN)
        } else if !self.cloud_consent {
            ("Cloud AI is not allowed yet: Kalantra Studio refuses Tantra's model and paid media for this project.".into(), WARN)
        } else if self.spent_usd >= self.budget_usd {
            (format!("The monthly budget is used up (${:.2} of ${:.2}): cloud AI is refused until next month or a higher budget.", self.spent_usd, self.budget_usd), WARN)
        } else {
            (format!("Cloud AI allowed · ${:.2} of ${:.2} used this month.", self.spent_usd, self.budget_usd), GOOD)
        }
    }
}

/// The budget being typed, kept between frames until it is saved.
fn budget_draft_id() -> egui::Id {
    egui::Id::unique("kalantra.settings.studio.budget")
}

fn ask_policy(app: &mut kalantraApp) {
    app.studio.ask(StudioRequest::Call { tag: POLICY.into(), method: "GET".into(), path: "/api/v1/projects/{project}/governance".into(), body: None });
}

fn save(app: &mut kalantraApp, change: Value) {
    app.studio.ask(StudioRequest::Call { tag: SAVE.into(), method: "PATCH".into(), path: "/api/v1/projects/{project}/governance".into(), body: Some(change) });
}

/// The same values in the project's own policy (`kalantra.settings.updatePolicy`), when they differ.
fn mirror(app: &mut kalantraApp, p: &Policy) {
    let g = &app.session.project.studio.governance;
    let same = g.cloud_consent_granted == p.cloud_consent
        && g.local_only_ai == p.local_only_ai
        && g.local_only_project == p.local_only_project
        && g.training_opt_out == p.training_opt_out
        && (g.monthly_budget_usd - p.budget_usd).abs() < 0.005;
    if same {
        return;
    }
    let _ = app.session.execute(
        "kalantra.settings.updatePolicy",
        json!({
            "cloudConsent": p.cloud_consent,
            "localOnlyAi": p.local_only_ai,
            "localOnlyProject": p.local_only_project,
            "trainingOptOut": p.training_opt_out,
            "monthlyBudget": p.budget_usd,
        }),
    );
    app.ui.kalantra.ai_local_only = p.local_only_ai;
    app.ui.kalantra.ai_monthly_budget_usd = p.budget_usd;
    app.ui.kalantra.ai_training_consent = !p.training_opt_out;
}

/// The month's spend and budget from Kalantra Studio, once the policy has been read (asks for it
/// when signed in and not asked yet).
pub fn spend(app: &mut kalantraApp) -> Option<(f64, f64)> {
    if !app.studio.connected() {
        return None;
    }
    if app.studio.response(POLICY).is_none() {
        ask_policy(app);
    }
    match app.studio.response(POLICY) {
        Some(StudioResponse::Ok(v)) => {
            let p = Policy::from_json(v);
            Some((p.spent_usd, p.budget_usd))
        }
        _ => None,
    }
}

/// Whether the project's switches are being shown from Kalantra Studio (the local ones below
/// then follow them and are not edited separately).
pub fn governs(app: &kalantraApp) -> bool {
    app.studio.connected() && matches!(app.studio.response(POLICY), Some(StudioResponse::Ok(_)))
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    if !app.studio.connected() {
        ui.label(RichText::new(app.studio.summary()).size(11.0).color(MUTED));
        ui.label(
            RichText::new(
                "Sign in to see and change this project's AI policy on Kalantra Studio, which Tantra and media jobs follow. Until then the switches below are kept in this project only.",
            )
            .size(11.0)
            .color(MUTED),
        );
        return;
    }
    if app.studio.response(POLICY).is_none() {
        ask_policy(app);
    }
    // A saved change comes back as the new policy: show it and copy it into the project.
    if let Some(StudioResponse::Ok(saved)) = app.studio.response(SAVE).cloned() {
        app.studio.responses.remove(SAVE);
        app.studio.responses.insert(POLICY.into(), StudioResponse::Ok(saved.clone()));
        mirror(app, &Policy::from_json(&saved));
        ui.ctx().data_mut(|d| d.remove::<f64>(budget_draft_id()));
        app.ui.status = "Saved this project's AI policy on Kalantra Studio".into();
    }
    let policy = match app.studio.response(POLICY) {
        Some(StudioResponse::Ok(v)) => Policy::from_json(v),
        Some(StudioResponse::Failed(m)) => {
            ui.label(RichText::new(m.clone()).size(11.0).color(ERROR));
            if ui.small_button("Try again").clicked() {
                ask_policy(app);
            }
            return;
        }
        _ => {
            ui.label(RichText::new("Loading…").size(11.0).color(MUTED));
            return;
        }
    };

    ui.horizontal(|ui| {
        ui.label(RichText::new(if policy.owner { "You own this project: your changes apply to everyone on it." } else { "Set by the project's owner." }).size(11.0).color(GOLD));
        if ui.small_button("Refresh").clicked() {
            ask_policy(app);
        }
    });
    let (line, color) = policy.verdict();
    ui.label(RichText::new(line).size(11.0).strong().color(color));
    ui.add_space(6.0);

    let busy = matches!(app.studio.response(SAVE), Some(StudioResponse::Pending));
    let editable = policy.owner && !busy;
    let mut next = policy.clone();
    let mut changed = false;
    ui.add_enabled_ui(editable, |ui| {
        changed |= ui
            .checkbox(&mut next.cloud_consent, "Allow cloud AI for this project")
            .on_hover_text("Tantra's model and paid media jobs send the project's details (clip names, transcripts, prompts) to the AI providers.")
            .changed();
        changed |= ui.checkbox(&mut next.local_only_ai, "Local-only AI (refuse cloud AI even with consent)").changed();
        changed |= ui.checkbox(&mut next.local_only_project, "Local-only project (the same refusal, for the whole project)").changed();
        changed |= ui
            .checkbox(&mut next.training_opt_out, "Opt out of model training")
            .on_hover_text("Recorded on Kalantra Studio. No provider setting is sent from it yet.")
            .changed();
    });
    if changed {
        save(
            app,
            json!({
                "cloud_consent_granted": next.cloud_consent,
                "local_only_ai": next.local_only_ai,
                "local_only_project": next.local_only_project,
                "training_opt_out": next.training_opt_out,
            }),
        );
    }

    let mut budget: f64 = ui.ctx().data_mut(|d| d.get_temp(budget_draft_id())).unwrap_or(policy.budget_usd);
    ui.horizontal(|ui| {
        ui.label(RichText::new("Monthly AI budget ($)").size(11.0));
        let typed = ui.add_enabled(editable, egui::DragValue::new(&mut budget).speed(1.0).range(0.0..=100_000.0).fixed_decimals(2));
        if typed.changed() {
            ui.ctx().data_mut(|d| d.insert_temp(budget_draft_id(), budget));
        }
        let different = (budget - policy.budget_usd).abs() >= 0.005;
        if ui.add_enabled(editable && different, egui::Button::new("Save budget")).clicked() {
            save(app, json!({ "monthly_budget_usd": budget }));
        }
    });
    ui.label(RichText::new(format!("Spent this month on Kalantra Studio: ${:.2} (model calls and media jobs, all members)", policy.spent_usd)).small().color(MUTED));
    if let Some(StudioResponse::Failed(m)) = app.studio.response(SAVE) {
        ui.label(RichText::new(m.clone()).small().color(ERROR));
    }
    if busy {
        ui.label(RichText::new("Saving…").small().color(MUTED));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_backend_policy_and_says_what_it_allows() {
        let p = Policy::from_json(&json!({"cloud_consent_granted": true, "local_only_ai": false, "monthly_budget_usd": 50.0, "monthly_spent_usd": 12.5, "role": "editor"}));
        assert!(!p.owner);
        assert_eq!(p.verdict().0, "Cloud AI allowed · $12.50 of $50.00 used this month.");
        let older = Policy::from_json(&json!({"cloud_consent_granted": false}));
        assert!(older.owner, "a backend without roles answered only owners");
        assert!(older.verdict().0.starts_with("Cloud AI is not allowed yet"));
        let local = Policy::from_json(&json!({"cloud_consent_granted": true, "local_only_project": true, "monthly_budget_usd": 5.0}));
        assert!(local.verdict().0.starts_with("Local-only"));
        let spent = Policy::from_json(&json!({"cloud_consent_granted": true, "monthly_budget_usd": 5.0, "monthly_spent_usd": 5.0}));
        assert!(spent.verdict().0.starts_with("The monthly budget is used up"));
    }
}
