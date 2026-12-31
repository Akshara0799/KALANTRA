//! Page 16 — Studio Account, Workspace, Governance & Preferences:
//! Live Profile & Auth (Sign In / Sign Up / Log Out / Delete Account / Google OAuth pending),
//! AI Credit Budget & Local-Only Governance synced to engine (`kalantra.settings.updatePolicy`),
//! Encrypted Credential Vault, and ALL 11 Engine Preference categories rendered inline in real time.

use egui::{Color32, CornerRadius, Rect, RichText, Stroke};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, studio_card};

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    ui.painter().rect_filled(rect, CornerRadius::ZERO, pal::OBSIDIAN_BG);
    let mut area = ui.new_child(egui::UiBuilder::new().max_rect(rect.shrink2(egui::vec2(18.0, 12.0))));
    area.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("16 · Settings").strong().size(18.0).color(pal::GOLD_BRIGHT));
            ui.add_space(10.0);
            ui.spacing_mut().item_spacing.x = 6.0;
            for (id, label) in [
                ("engine", "Preferences (All 17)"),
                ("account", "Account & Sign In"),
                ("governance", "AI Safety & Privacy"),
                ("vault", "AI Provider Keys"),
                ("ecosystem", "Plugins & HW I/O"),
                ("enterprise", "Enterprise"),
            ] {
                let active = app.ui.kalantra.settings_section == id;
                let btn =
                    egui::Button::new(RichText::new(label).strong().size(12.0).color(if active { pal::OBSIDIAN_BG } else { Color32::from_rgb(224, 230, 242) }))
                        .fill(if active { pal::GOLD } else { Color32::from_rgb(22, 27, 36) })
                        .stroke(Stroke::new(1.0, if active { pal::GOLD_BRIGHT } else { Color32::from_rgb(44, 52, 68) }))
                        .corner_radius(CornerRadius::same(6))
                        .min_size(egui::vec2(0.0, 30.0));
                if ui.add(btn).clicked() {
                    app.ui.kalantra.settings_section = id.into();
                }
            }
        });
        ui.add_space(10.0);

        if app.ui.kalantra.settings_section == "engine" {
            // The editor's preferences window, drawn over the page; OK or Cancel brings the
            // page's tabs back (the window covers them).
            if crate::panels::settings::show_embedded_page(app, ui) {
                app.ui.kalantra.settings_section = "account".into();
            }
        } else {
            egui::ScrollArea::vertical().id_salt("kalantra.settings.scroll").show(ui, |ui| match app.ui.kalantra.settings_section.as_str() {
                "account" | "" => show_account(app, ui),
                "governance" => show_governance(app, ui),
                "vault" => show_vault(app, ui),
                "ecosystem" => super::page_ecosystem::show_plugins_and_io(app, ui),
                _ => {
                    studio_card(ui, "Organisations on Kalantra Studio (spending cap, SCIM)", |ui| super::page_org_studio::show_orgs(app, ui));
                    ui.add_space(8.0);
                    super::page_ecosystem::show_enterprise(app, ui)
                }
            });
        }
    });
}

fn show_account(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let delete_confirm_id = egui::Id::unique("kalantra.settings.confirm_delete");
    let mut confirming_delete: bool = ui.ctx().data_mut(|d| d.get_temp(delete_confirm_id)).unwrap_or(false);

    ui.columns(2, |cols| {
        studio_card(&mut cols[0], "Operator Profile & Authentication", |ui| {
            account_card(app, ui, &mut confirming_delete);
        });

        studio_card(&mut cols[1], "Plan, AI Credits & Render Quota", |ui| {
            // Signed in, the month's real spend from Kalantra Studio; otherwise the project's own
            // record of the Generative page's credits.
            let (used, budget, line) = match super::page_settings_studio::spend(app) {
                Some((spent, budget)) => (spent, budget, format!("AI spend this month on Kalantra Studio: ${spent:.2} of ${budget:.2}")),
                None => {
                    let credits: f64 = app.session.project.studio.gen_jobs.iter().map(|j| j.cost_credits).sum::<f64>().max(0.0) + 0.0;
                    let budget = app.session.project.studio.governance.monthly_budget_usd.max(1.0);
                    (credits, budget, format!("Generative page credits: {credits:.1} of {budget:.0} (recorded in this project, not billed)"))
                }
            };
            let frac = if budget > 0.0 { (used / budget).clamp(0.0, 1.0) as f32 } else { 0.0 };
            ui.label(RichText::new(line).strong().size(14.0).color(Color32::WHITE));
            ui.add_space(6.0);
            ui.add(egui::ProgressBar::new(frac).desired_height(20.0).text(format!("{used:.2} / {budget:.2} USD")));
            ui.add_space(12.0);
            ui.label(format!("Active Generative Jobs: {}", app.session.project.studio.gen_jobs.len()));
            ui.label(format!("Saved Snapshots: {}", app.session.project.studio.revisions.len()));
            ui.label(format!("Collaborators Configured: {}", app.session.project.studio.collaborators.len()));
            ui.label(format!(
                "Project Governance: {}",
                if app.session.project.studio.governance.local_only_ai { "Local-Only AI" } else { "Hybrid Cloud + Local" }
            ));
            ui.add_space(10.0);
            if gold_button(ui, "Edit AI Budget & Guardrails").clicked() {
                app.ui.kalantra.settings_section = "governance".into();
            }
        });
    });

    ui.add_space(8.0);
    studio_card(ui, "Alerts from Kalantra Studio", |ui| super::page_org_studio::show_alerts(app, ui));

    ui.ctx().data_mut(|d| d.insert_temp(delete_confirm_id, confirming_delete));
}

/// Kalantra Studio sign-in for the whole app (`crate::studio`): the host runs these requests over
/// the network and keeps the session, shared with Tantra's panel.
fn account_card(app: &mut kalantraApp, ui: &mut egui::Ui, confirming_delete: &mut bool) {
    use crate::studio::{StudioRequest, StudioState};
    let busy = app.studio.busy();
    let line = app.studio.summary();
    let failed = matches!(app.studio.state, StudioState::Failed(_));
    ui.label(RichText::new(line).small().color(if failed { Color32::from_rgb(255, 150, 150) } else { Color32::GRAY }));
    ui.add_space(6.0);
    if !app.studio.configured {
        return;
    }
    if let Some((name, email)) = app.studio.signed_in().map(|(n, e)| (n.to_string(), e.to_string())) {
        ui.horizontal(|ui| {
            ui.label(RichText::new("● Signed In").strong().color(Color32::from_rgb(92, 224, 150)));
            ui.label(RichText::new(format!("{name} · {email}")).strong().color(pal::GOLD_BRIGHT));
        });
        ui.add_space(8.0);
        ui.horizontal_wrapped(|ui| {
            if ui.add_enabled(!busy, egui::Button::new("Log Out")).clicked() {
                *confirming_delete = false;
                app.studio.ask(StudioRequest::SignOut);
            }
            if !*confirming_delete {
                let del_btn = egui::Button::new(RichText::new("Delete Account").strong().size(12.0).color(Color32::from_rgb(255, 165, 165)))
                    .fill(Color32::from_rgb(56, 22, 24))
                    .stroke(Stroke::new(1.0, Color32::from_rgb(168, 62, 68)))
                    .corner_radius(CornerRadius::same(6))
                    .min_size(egui::vec2(0.0, 28.0));
                if ui.add_enabled(!busy, del_btn).clicked() {
                    *confirming_delete = true;
                    app.ui.kalantra.auth_password_draft.clear();
                }
            }
        });
        if *confirming_delete {
            ui.add_space(6.0);
            ui.label(RichText::new("Deleting removes the account, its projects and their files on Kalantra Studio. Enter your password to confirm.").small().color(Color32::from_rgb(255, 180, 180)));
            ui.horizontal(|ui| {
                ui.label("Password:");
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.auth_password_draft).password(true).desired_width(180.0));
            });
            ui.horizontal(|ui| {
                let ready = !busy && !app.ui.kalantra.auth_password_draft.is_empty();
                if ui.add_enabled(ready, egui::Button::new(RichText::new("Delete Permanently").strong().color(Color32::from_rgb(255, 110, 110)))).clicked() {
                    let password = std::mem::take(&mut app.ui.kalantra.auth_password_draft);
                    app.studio.ask(StudioRequest::DeleteAccount { password });
                    *confirming_delete = false;
                }
                if ui.button("Cancel").clicked() {
                    app.ui.kalantra.auth_password_draft.clear();
                    *confirming_delete = false;
                }
            });
        }
        return;
    }
    let is_signup = app.ui.kalantra.auth_mode == "signup";
    ui.horizontal(|ui| {
        if ui.selectable_label(!is_signup, RichText::new("Sign In").strong().color(if !is_signup { pal::GOLD_BRIGHT } else { Color32::WHITE })).clicked() {
            app.ui.kalantra.auth_mode = "signin".into();
        }
        if ui.selectable_label(is_signup, RichText::new("Sign Up").strong().color(if is_signup { pal::GOLD_BRIGHT } else { Color32::WHITE })).clicked() {
            app.ui.kalantra.auth_mode = "signup".into();
        }
    });
    ui.add_space(6.0);
    if is_signup {
        ui.horizontal(|ui| {
            ui.label("Name:");
            ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.profile_name).desired_width(f32::INFINITY));
        });
    }
    ui.horizontal(|ui| {
        ui.label("Email:");
        ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.profile_email).desired_width(f32::INFINITY));
    });
    ui.horizontal(|ui| {
        ui.label("Password:");
        ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.auth_password_draft).password(true).desired_width(f32::INFINITY));
    });
    ui.add_space(8.0);
    let cta = if is_signup { "Create Studio Account" } else { "Sign In to Studio" };
    let email = app.ui.kalantra.profile_email.trim().to_string();
    let ready = !busy && email.contains('@') && !app.ui.kalantra.auth_password_draft.is_empty();
    if ui.add_enabled(ready, egui::Button::new(RichText::new(cta).strong())).clicked() {
        let password = std::mem::take(&mut app.ui.kalantra.auth_password_draft);
        let name = app.ui.kalantra.profile_name.trim().to_string();
        app.studio.ask(if is_signup {
            StudioRequest::SignUp { name: if name.is_empty() { email.split('@').next().unwrap_or("Creator").to_string() } else { name }, email, password }
        } else {
            StudioRequest::SignIn { email, password }
        });
    }
}

fn show_governance(app: &mut kalantraApp, ui: &mut egui::Ui) {
    studio_card(ui, "AI Policy on Kalantra Studio (Tantra and media jobs follow it)", |ui| {
        super::page_settings_studio::show(app, ui);
    });
    ui.add_space(8.0);
    // Signed in, the project's consent, local-only switches and budget are the ones on Kalantra
    // Studio (above); the rest stay in this project.
    let shared = super::page_settings_studio::governs(app);
    let mut g = app.session.project.studio.governance.clone();
    let mut dirty = false;

    ui.columns(2, |cols| {
        studio_card(&mut cols[0], "AI Compute & Consent Guardrails", |ui| {
            if shared {
                ui.label(RichText::new("Cloud consent, local-only and training opt-out: set on Kalantra Studio, above.").small().color(Color32::GRAY));
            } else {
                dirty |= ui.checkbox(&mut g.local_only_ai, "Local-Only AI Mode (blocks cloud generation requests)").changed();
                dirty |= ui.checkbox(&mut g.local_only_project, "Local-Only Project Airgap").changed();
                dirty |= ui.checkbox(&mut g.cloud_consent_granted, "Explicit Cloud Generation Consent").changed();
                dirty |= ui.checkbox(&mut g.training_opt_out, "Opt Out of Foundation Model Training").changed();
            }
            dirty |= ui.checkbox(&mut g.face_search_consent, "Facial Recognition / Identity Search Consent").changed();
            dirty |= ui.checkbox(&mut g.voice_clone_consent, "Verified Voice Clone Consent Required").changed();
            dirty |= ui.checkbox(&mut g.c2pa_disclosure_default, "Record AI Provenance for Generated Assets (in this project)").changed();
            ui.label(
                RichText::new(
                    "Saved in this project on this computer. Kalantra Studio does not have these switches; it applies only the policy above.",
                )
                .small()
                .color(Color32::GRAY),
            );
        });

        studio_card(&mut cols[1], "AI Budget & Security Policy", |ui| {
            if shared {
                ui.label(RichText::new("Monthly AI budget: set on Kalantra Studio, above.").small().color(Color32::GRAY));
            } else {
                ui.horizontal(|ui| {
                    ui.label("Monthly AI Budget ($):");
                    dirty |= ui.add(egui::DragValue::new(&mut g.monthly_budget_usd).speed(5.0).range(1.0..=10000.0)).changed();
                });
            }
            ui.horizontal(|ui| {
                ui.label("Autopilot Max Spend / Run ($):");
                dirty |= ui.add(egui::DragValue::new(&mut g.autopilot_spend_limit_usd).speed(1.0).range(0.0..=1000.0)).changed();
            });
            dirty |= ui.checkbox(&mut g.step_by_step_default, "Require Step-by-Step Confirmation for Risky Edits").changed();
        });
    });

    if dirty {
        app.ui.kalantra.ai_local_only = g.local_only_ai;
        app.ui.kalantra.ai_monthly_budget_usd = g.monthly_budget_usd;
        app.ui.kalantra.ai_training_consent = !g.training_opt_out;
        let _ = app.session.execute(
            "kalantra.settings.updatePolicy",
            json!({
                "localOnlyAi": g.local_only_ai,
                "localOnlyProject": g.local_only_project,
                "cloudConsent": g.cloud_consent_granted,
                "trainingOptOut": g.training_opt_out,
                "faceConsent": g.face_search_consent,
                "voiceConsent": g.voice_clone_consent,
                "c2paDefault": g.c2pa_disclosure_default,
                "dryRunDefault": g.dry_run_default,
                "stepByStep": g.step_by_step_default,
                "crossMemory": g.cross_project_memory,
                "monthlyBudget": g.monthly_budget_usd,
                "autopilotSpend": g.autopilot_spend_limit_usd,
            }),
        );
        app.ui.status = "Saved the AI policy in this project".into();
    }
}

fn show_vault(app: &mut kalantraApp, ui: &mut egui::Ui) {
    use crate::studio::{StudioRequest, StudioResponse};
    const HEALTH: &str = "settings.health";
    studio_card(ui, "AI Provider Keys", |ui| {
        ui.label(
            RichText::new(
                "Provider keys (OpenAI, Gemini, Anthropic, ElevenLabs, fal.ai) are kept only on the Kalantra Studio server. This app and the browser never hold them: Generative, Tantra and voice ask Kalantra Studio, which applies the project's consent, local-only switches and budget.",
            )
            .size(11.5),
        );
        ui.add_space(6.0);
        if !app.studio.connected() {
            ui.label(RichText::new(app.studio.summary()).small().color(Color32::GRAY));
            return;
        }
        if app.studio.response(HEALTH).is_none() {
            app.studio.ask(StudioRequest::Call { tag: HEALTH.into(), method: "GET".into(), path: "/health".into(), body: None });
        }
        match app.studio.response(HEALTH) {
            Some(StudioResponse::Ok(h)) => {
                let on = |b: bool| if b { "on" } else { "off" };
                let flag = |v: &serde_json::Value| v.as_bool().unwrap_or(false);
                ui.label(RichText::new("What this Kalantra Studio runs:").strong().size(11.5));
                ui.label(RichText::new(format!("• AI model (Tantra): {}", on(flag(&h["model"])))).small());
                ui.label(RichText::new(format!("• Media generation: {}{}", on(flag(&h["media"])), if flag(&h["media"]) && !flag(&h["ffmpeg"]) { " (images only: FFmpeg missing)" } else { "" })).small());
                ui.label(RichText::new(format!("• Speech to text: {} · Text to speech: {}", on(flag(&h["voice"]["stt"])), on(flag(&h["voice"]["tts"])))).small());
                ui.label(RichText::new("A service that is off is turned on by whoever runs the server (its keys in the server's environment).").small().color(Color32::GRAY));
            }
            Some(StudioResponse::Failed(m)) => {
                ui.label(RichText::new(m.clone()).small().color(Color32::from_rgb(255, 150, 150)));
            }
            _ => {
                ui.label(RichText::new("Loading…").small().color(Color32::GRAY));
            }
        }
        if ui.small_button("Refresh").clicked() {
            app.studio.responses.remove(HEALTH);
        }
    });
}
