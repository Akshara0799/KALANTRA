//! Page 13 — Captions, Transcript & Text-Editing Studio Bar:
//! Add Subtitle, AI Auto-Transcribe,
//! Social/Broadcast Caption Style Presets, SRT/VTT Import/Export, Safe Margins, QC & TTS Dub.

use egui::{Color32, RichText};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button};

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let ctx = ui.ctx().clone();
    // Row 1: Core Captioning & Multilingual Translation
    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("13 · CAPTIONS & TRANSCRIPT STUDIO").strong().size(11.5).color(pal::GOLD_BRIGHT));
        ui.separator();

        if royal_button(ui, "+ Add Caption").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "captions.add", json!({"text": "New Subtitle"}));
        }
        if gold_button(ui, "AI Transcribe Sequence").clicked() {
            match app.session.execute("sequence.transcribe", json!({"wait": false})) {
                Ok(_) => app.ui.status = "Started sequence transcription (check Text panel)".into(),
                Err(e) => app.ui.status = format!("Transcribe: {e}"),
            }
            app.show_panel(crate::dock::PanelKind::Text);
        }

        // Caption translation is left out until a real translator writes a new caption track:
        // the earlier one replaced every caption with "[es] original text".
        ui.separator();
        if ui.button("Text-Based Edit Panel").clicked() {
            app.show_panel(crate::dock::PanelKind::Text);
        }
        if ui.button("Text-to-Speech Dub").clicked() {
            app.show_panel(crate::dock::PanelKind::TextToSpeech);
        }
    });

    ui.add_space(4.0);
    // Row 2: Style Presets, Interchange, Safe Margins & Caption QC
    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("Styles:").small().color(Color32::GRAY));
        for lbl in ["Clean Minimal", "Bold Karaoke", "Broadcast Box", "Vertical Reels"] {
            if ui.small_button(lbl).on_hover_text("Open Caption Style Inspector in Text panel").clicked() {
                app.ui.text_tab = "Captions".into();
                app.show_panel(crate::dock::PanelKind::Text);
                app.ui.status = format!("Opened Captions panel — choose style preset for {lbl}");
            }
        }
        ui.separator();
        if ui.button("Import SRT/VTT").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "captions.import", json!({}));
        }
        if ui.button("Export SRT/VTT").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "captions.export", json!({}));
        }
        if ui.button("Safe Margins").clicked() {
            let _ = crate::menus::invoke(app, &ctx, "view.safeMargins", json!({}));
        }
        if royal_button(ui, "Caption QC").clicked() {
            match app.session.execute("kalantra.qc.run", json!({})) {
                Ok(r) => {
                    let issues = r.get("captionIssues").and_then(serde_json::Value::as_u64).unwrap_or(0);
                    app.ui.status = if issues == 0 {
                        "Caption QC passed: 0 timing or reading-speed issues".into()
                    } else {
                        format!("Caption QC flagged {issues} issue(s) — check Deliver QC report")
                    };
                }
                Err(e) => app.ui.status = e.to_string(),
            }
        }
        ui.label(RichText::new("SRT · VTT · MCC · EBU STL · TTML · DFXP").small().color(Color32::GRAY));
    });
}
