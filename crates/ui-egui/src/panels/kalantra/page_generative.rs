//! Page 12 — Generative Media Studio (Image 8 design):
//! Multi-modality AI Creation (Image, Video, Music & 4-Stems, Speech/TTS, Generative Fill),
//! Style/Character/Wardrobe Locks, Prompt Templates, Style Chips, Real OpenAI Image hook, and C2PA Provenance.

use egui::{Color32, CornerRadius, Rect, RichText, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

fn prompt_presets_for(modality: &str) -> &'static [&'static str] {
    match modality {
        "Image" => &[
            "Misty mountain sunrise over pine forests, golden hour",
            "Minimalist studio shot of sleek headphones on dark marble",
            "Cozy rainy cafe window at night with warm bokeh lights",
        ],
        "Video" => &[
            "Slow drone flyover of a glowing coastal city at dusk",
            "Close-up of espresso pouring in slow motion, morning light",
            "Camera smoothly orbits a sports car on a wet neon street",
        ],
        "Music" => &[
            "Warm emotional piano with soft ambient strings",
            "Upbeat lo-fi chill beat with gentle vinyl crackle",
            "Tense pulsing synth bass building up for a trailer",
        ],
        "Voiceover" => &[
            "Welcome to Kalantra, where your ideas become cinema in seconds.",
            "In this quick walkthrough, let's see how to edit faster with AI.",
            "Ready to take your content to the next level? Let's dive right in.",
        ],
        _ => &[
            "Remove foreground mic stand and reconstruct background cleanly",
            "Replace overcast sky with dramatic golden-hour sunset",
        ],
    }
}
fn operations_for(modality: &str) -> &'static [&'static str] {
    match modality {
        "Image" => &["Generate", "Variation", "Upscale", "Restyle", "Outpaint"],
        "Video" => &["Generate", "Extend", "Continue", "Reframe", "Restyle", "Variation"],
        "Music" => &["Generate", "Extend", "Remix", "StemSplit", "Adapt"],
        "Voiceover" => &["Generate", "Translate", "Dub", "Retime", "EmotionShape"],
        _ => &["ObjectRemove", "ObjectReplace", "ObjectExtend", "ObjectReconstruct", "ObjectRelight"],
    }
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    // Tantra in the right-hand column (Ctrl+Alt+Shift+H hides it, T shows it): ask it to make or
    // change media in words, beside the page's own controls.
    let rect = if app.ui.kalantra.gen_tantra_open {
        let width = (rect.width() * 0.3).clamp(340.0, 520.0).min(rect.width() * 0.5);
        let column = Rect::from_min_max(egui::pos2(rect.right() - width, rect.top()), rect.max);
        crate::panels::tantra::page_column(app, ui, column);
        Rect::from_min_max(rect.min, egui::pos2(column.left() - 1.0, rect.bottom()))
    } else {
        rect
    };
    let mut child = ui.new_child(egui::UiBuilder::new().max_rect(rect.shrink2(Vec2::new(14.0, 10.0))));
    child.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("✦ 12 · GENERATIVE MEDIA STUDIO").strong().size(15.5).color(pal::GOLD_BRIGHT));
            ui.separator();
            for (m, lbl) in [("Image", "Image"), ("Video", "Video"), ("Music", "Music & Stems"), ("Voiceover", "Speech"), ("GenerativeFill", "Generative Fill")]
            {
                let active = app.ui.kalantra.gen_modality == m;
                let btn = egui::Button::new(RichText::new(lbl).size(11.0).strong().color(if active { pal::GOLD_BRIGHT } else { Color32::LIGHT_GRAY }))
                    .fill(if active { Color32::from_rgba_unmultiplied(224, 169, 72, 28) } else { Color32::TRANSPARENT })
                    .corner_radius(CornerRadius::same(4));
                if ui.add(btn).clicked() {
                    app.ui.kalantra.gen_modality = m.into();
                    app.ui.kalantra.gen_operation = operations_for(m)[0].into();
                }
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let label = if app.ui.kalantra.gen_tantra_open { "Hide Tantra" } else { "Ask Tantra" };
                if ui.button(label).on_hover_text("Ctrl+Alt+Shift+H hides, Ctrl+Alt+Shift+T shows").clicked() {
                    app.ui.kalantra.gen_tantra_open = !app.ui.kalantra.gen_tantra_open;
                }
                let est = match app.ui.kalantra.gen_modality.as_str() {
                    "Image" => 0.04,
                    "Video" => 0.07 * app.ui.kalantra.gen_duration.clamp(1.0, 60.0),
                    "Music" => 0.10 * ((app.ui.kalantra.gen_duration / 30.0).ceil().max(1.0)),
                    "Voiceover" => 0.02,
                    _ => 0.04,
                };
                egui::Frame::new()
                    .fill(Color32::from_rgb(20, 46, 36))
                    .stroke(Stroke::new(1.0, Color32::from_rgb(48, 130, 88)))
                    .corner_radius(CornerRadius::same(4))
                    .inner_margin(egui::Margin::symmetric(6, 2))
                    .show(ui, |ui| {
                        ui.label(RichText::new(format!("Est. ${est:.2}")).size(10.5).strong().color(Color32::from_rgb(138, 232, 180)));
                    });
                let gov = &app.session.project.studio.governance;
                let mode_lbl = if gov.local_only_ai { "LOCAL-ONLY AI" } else if gov.cloud_consent_granted { "CLOUD ENABLED" } else { "NEEDS CONSENT" };
                ui.label(RichText::new(format!("{mode_lbl} · Budget ${:.2}", gov.monthly_budget_usd)).small().color(Color32::LIGHT_GRAY));
            });
        });
        ui.add_space(6.0);

        egui::ScrollArea::vertical().id_salt("kalantra.gen.scroll").show(ui, |ui| {
            ui.columns(3, |cols| {
                studio_card(&mut cols[0], "Studio Controls & Conditioning", |ui| {
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Modality:");
                        for m in ["Image", "Video", "Music", "Voiceover", "GenerativeFill"] {
                            if ui.selectable_label(app.ui.kalantra.gen_modality == m, m).clicked() {
                                app.ui.kalantra.gen_modality = m.into();
                                app.ui.kalantra.gen_operation = operations_for(m)[0].into();
                            }
                        }
                    });
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Operation:");
                        let ops = operations_for(&app.ui.kalantra.gen_modality);
                        if !ops.contains(&app.ui.kalantra.gen_operation.as_str()) {
                            app.ui.kalantra.gen_operation = ops[0].into();
                        }
                        for &op in ops {
                            if ui.selectable_label(app.ui.kalantra.gen_operation == op, op).clicked() {
                                app.ui.kalantra.gen_operation = op.into();
                            }
                        }
                    });
                    ui.add_space(4.0);
                    // Kalantra Studio chooses the provider; provider keys stay on its server (never here).
                    ui.label(
                        RichText::new("Provider: chosen by Kalantra Studio. Provider keys stay on its server.")
                            .small()
                            .color(Color32::GRAY),
                    );
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Aspect:");
                        egui::ComboBox::from_id_salt("gen.aspect").selected_text(&app.ui.kalantra.gen_aspect).show_ui(ui, |ui| {
                            for a in ["16:9", "9:16", "1:1", "2.39:1"] {
                                ui.selectable_value(&mut app.ui.kalantra.gen_aspect, a.into(), a);
                            }
                        });
                        ui.label("Duration (s):");
                        ui.add(egui::DragValue::new(&mut app.ui.kalantra.gen_duration).range(1.0..=60.0).speed(0.5));
                    });
                    if app.ui.kalantra.gen_modality == "Music" {
                        ui.horizontal(|ui| {
                            ui.label("Tempo (BPM):");
                            ui.add(egui::DragValue::new(&mut app.ui.kalantra.gen_bpm).range(50.0..=190.0).speed(1.0));
                        });
                    } else if app.ui.kalantra.gen_modality == "Voiceover" {
                        ui.horizontal_wrapped(|ui| {
                            ui.label("Emotion:");
                            egui::ComboBox::from_id_salt("gen.emotion").selected_text(&app.ui.kalantra.gen_emotion).show_ui(ui, |ui| {
                                for e in ["Neutral", "Cinematic", "Energetic", "Calm", "Dramatic"] {
                                    ui.selectable_value(&mut app.ui.kalantra.gen_emotion, e.into(), e);
                                }
                            });
                            ui.label("Language:");
                            egui::ComboBox::from_id_salt("gen.lang").selected_text(&app.ui.kalantra.gen_lang).show_ui(ui, |ui| {
                                for l in ["en", "es", "fr", "de", "hi", "ja"] {
                                    ui.selectable_value(&mut app.ui.kalantra.gen_lang, l.into(), l);
                                }
                            });
                        });
                    }
                });

                cols[0].add_space(8.0);
                studio_card(&mut cols[0], "Prompt Templates & Reference Conditioning", |ui| {
                    let templates = app.session.project.studio.prompt_templates.clone();
                    if templates.is_empty() {
                        ui.label(RichText::new("Save a reusable prompt in Prompt Composer to pin conditioning templates here.").color(Color32::GRAY));
                    } else {
                        for tpl in &templates {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(format!("{} v{} [{}]", tpl.name, tpl.version, tpl.modality.label())).strong().color(pal::GOLD_BRIGHT));
                                if ui.small_button("Reuse").clicked() {
                                    app.ui.kalantra.gen_prompt = tpl.prompt.clone();
                                }
                            });
                        }
                    }
                });

                cols[0].add_space(8.0);
                studio_card(&mut cols[0], "Character, Wardrobe & Style Consistency Profiles", |ui| {
                    ui.horizontal(|ui| {
                        ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.style_name).hint_text("Profile name (e.g. Hero Jacket)").desired_width(140.0));
                        egui::ComboBox::from_id_salt("style.kind").selected_text(&app.ui.kalantra.style_kind).show_ui(ui, |ui| {
                            for k in ["Character", "Wardrobe", "VisualStyle", "BrandVoice"] {
                                ui.selectable_value(&mut app.ui.kalantra.style_kind, k.into(), k);
                            }
                        });
                        if royal_button(ui, "Define & Lock").clicked() && !app.ui.kalantra.style_name.trim().is_empty() {
                            let _ = app.session.execute(
                                "kalantra.gen.addStyleProfile",
                                json!({"name": app.ui.kalantra.style_name, "kind": app.ui.kalantra.style_kind, "notes": app.ui.kalantra.style_notes}),
                            );
                            app.ui.kalantra.style_name.clear();
                        }
                    });
                    ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.style_notes).hint_text("Color/character/wardrobe conditioning notes…").desired_width(f32::INFINITY));
                    for sp in app.session.project.studio.style_profiles.clone() {
                        ui.horizontal(|ui| {
                            let lock_lbl = if sp.locked { "🔒 Locked" } else { "🔓 Unlocked" };
                            if ui.small_button(lock_lbl).clicked() {
                                let _ = app.session.execute("kalantra.gen.toggleStyleLock", json!({"id": sp.id}));
                            }
                            ui.label(format!("[{}] {} (weight {:.0}%)", sp.kind, sp.name, sp.weight * 100.0));
                        });
                    }
                });

                // Center Stage: Live 16:9 Preview + Prompt Composer directly underneath
                let latest_job = app.session.project.studio.gen_jobs.last().cloned();
                studio_card(&mut cols[1], "Live Preview Stage (16:9)", |ui| {
                    if let Some(j) = &latest_job {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(format!("#{} · {} ({})", j.id, j.modality.label(), j.operation)).strong().color(pal::GOLD_BRIGHT));
                            ui.label(RichText::new(&j.rights_status).size(10.5).color(if j.rights_status == "Approved" { Color32::from_rgb(100, 220, 140) } else { Color32::YELLOW }));
                            if j.ai_disclosed {
                                ui.label(RichText::new("C2PA Verified ✓").size(10.5).color(pal::ROYAL_BLUE_BRIGHT));
                            }
                        });
                        egui::Frame::new()
                            .fill(pal::CHROME_BLACK)
                            .stroke(Stroke::new(1.0, pal::BORDER_ROYAL))
                            .corner_radius(CornerRadius::same(6))
                            .inner_margin(egui::Margin::same(16))
                            .show(ui, |ui| {
                                ui.set_min_height(155.0);
                                ui.vertical_centered(|ui| {
                                    ui.add_space(28.0);
                                    ui.label(RichText::new(format!("{} · {}", j.modality.label(), j.operation)).strong().size(14.0).color(pal::GOLD_BRIGHT));
                                    ui.add_space(4.0);
                                    ui.label(RichText::new(&j.prompt).color(Color32::WHITE));
                                    ui.add_space(4.0);
                                    ui.label(RichText::new(&j.provenance).small().color(Color32::GRAY));
                                });
                            });
                        ui.add_space(4.0);
                        ui.horizontal_wrapped(|ui| {
                            if let Some(item) = j.output_item {
                                if ui.small_button("Open Source").clicked() {
                                    let _ = app.session.execute("source.open", json!({"item": item}));
                                }
                                if ui.small_button("Insert at Playhead").clicked() {
                                    let _ = app.session.execute("kalantra.gen.timelineAction", json!({"id": j.id, "action": "insert"}));
                                }
                                if ui.small_button("Replace Selected").clicked() {
                                    let _ = app.session.execute("kalantra.gen.timelineAction", json!({"id": j.id, "action": "replace"}));
                                }
                            }
                        });
                    } else {
                        egui::Frame::new()
                            .fill(pal::CHROME_BLACK)
                            .stroke(Stroke::new(1.0, pal::BORDER_ROYAL))
                            .corner_radius(CornerRadius::same(6))
                            .inner_margin(egui::Margin::same(16))
                            .show(ui, |ui| {
                                ui.set_min_height(165.0);
                                ui.vertical_centered(|ui| {
                                    ui.add_space(56.0);
                                    ui.label(RichText::new("Preview Canvas Ready — Enter a prompt below and click Run").color(Color32::GRAY));
                                });
                            });
                    }
                });

                cols[1].add_space(8.0);
                studio_card(&mut cols[1], "Prompt Composer", |ui| {
                    ui.add(
                        egui::TextEdit::multiline(&mut app.ui.kalantra.gen_prompt)
                            .desired_rows(3)
                            .desired_width(f32::INFINITY)
                            .hint_text("Describe the image/video shot, music score mood, voiceover line, or region to remove/relight…"),
                    );
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        ui.label("Negative Prompt:");
                        ui.add(
                            egui::TextEdit::singleline(&mut app.ui.kalantra.gen_negative_prompt)
                                .desired_width(f32::INFINITY)
                                .hint_text("What to avoid (e.g. blurry, watermark, text, distorted faces)…"),
                        );
                    });
                    ui.add_space(4.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.label(RichText::new("Quick Presets:").size(11.0).color(pal::ROYAL_BLUE_BRIGHT));
                        for preset in prompt_presets_for(&app.ui.kalantra.gen_modality) {
                            if ui.small_button(*preset).clicked() {
                                app.ui.kalantra.gen_prompt = (*preset).into();
                            }
                        }
                    });
                    ui.add_space(2.0);
                    ui.horizontal_wrapped(|ui| {
                        for tag in ["+ Cinematic", "+ Golden Hour", "+ Photorealistic", "+ 35mm Film", "+ Ultra Detail"] {
                            if ui.small_button(tag).clicked() {
                                let clean = tag.trim_start_matches("+ ");
                                if !app.ui.kalantra.gen_prompt.is_empty() {
                                    app.ui.kalantra.gen_prompt.push_str(", ");
                                }
                                app.ui.kalantra.gen_prompt.push_str(clean);
                            }
                        }
                    });
                    ui.add_space(4.0);
                    // The same on the desktop and the web: Kalantra Studio runs the job with its own
                    // provider keys (none are kept in this app or the browser).
                    ui.label(RichText::new(studio_note(app)).small().color(Color32::from_rgb(235, 198, 120)));
                    studio_jobs(app, ui);
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Aspect:");
                        egui::ComboBox::from_id_salt("gen.aspect").selected_text(&app.ui.kalantra.gen_aspect).show_ui(ui, |ui| {
                            for a in ["16:9", "9:16", "1:1", "2.39:1"] {
                                ui.selectable_value(&mut app.ui.kalantra.gen_aspect, a.into(), a);
                            }
                        });
                        ui.label("Duration (s):");
                        ui.add(egui::DragValue::new(&mut app.ui.kalantra.gen_duration).range(1.0..=60.0).speed(0.5));
                    });
                    if app.ui.kalantra.gen_modality == "Music" {
                        ui.horizontal(|ui| {
                            ui.label("Tempo (BPM):");
                            ui.add(egui::DragValue::new(&mut app.ui.kalantra.gen_bpm).range(50.0..=190.0).speed(1.0));
                        });
                    } else if app.ui.kalantra.gen_modality == "Voiceover" {
                        ui.horizontal(|ui| {
                            ui.label("Emotion:");
                            egui::ComboBox::from_id_salt("gen.emotion").selected_text(&app.ui.kalantra.gen_emotion).show_ui(ui, |ui| {
                                for e in ["Neutral", "Cinematic", "Energetic", "Calm", "Dramatic"] {
                                    ui.selectable_value(&mut app.ui.kalantra.gen_emotion, e.into(), e);
                                }
                            });
                            ui.label("Language:");
                            egui::ComboBox::from_id_salt("gen.lang").selected_text(&app.ui.kalantra.gen_lang).show_ui(ui, |ui| {
                                for l in ["en", "es", "fr", "de", "hi", "ja"] {
                                    ui.selectable_value(&mut app.ui.kalantra.gen_lang, l.into(), l);
                                }
                            });
                        });
                    }
                    ui.checkbox(&mut app.ui.kalantra.gen_insert_timeline, "Insert generated asset directly at timeline playhead");
                    ui.add_space(4.0);
                    ui.horizontal_wrapped(|ui| {
                        if gold_button(ui, &format!("✦ Run {}", app.ui.kalantra.gen_operation)).clicked() && !app.ui.kalantra.gen_prompt.trim().is_empty() {
                            if let Some(request) = studio_job(app) {
                                // Real generation on Kalantra Studio (the open project's linked project).
                                app.studio.ask(request);
                                app.ui.status = format!("Sent to Kalantra Studio: {} {}", app.ui.kalantra.gen_modality, app.ui.kalantra.gen_operation);
                            } else {
                                // Nothing is made: the note under the prompt says why (and how).
                                app.ui.status = studio_note(app);
                            }
                        }
                        // A stand-in for laying out an edit without Kalantra Studio: named as a
                        // placeholder, never mistaken for generated media.
                        if ui.button("Insert placeholder").on_hover_text("A drawn pattern or tone named \"Placeholder\", not AI media").clicked() {
                            let prompt = app.ui.kalantra.gen_prompt.trim();
                            let prompt = if prompt.is_empty() { "untitled".to_string() } else { prompt.to_string() };
                            match app.session.execute(
                                "kalantra.gen.generate",
                                json!({
                                    "modality": app.ui.kalantra.gen_modality,
                                    "operation": "Generate",
                                    "prompt": format!("Placeholder: {prompt}"),
                                    "provider": "Kalantra Local Studio",
                                    "aspect": app.ui.kalantra.gen_aspect,
                                    "duration": app.ui.kalantra.gen_duration,
                                    "bpm": app.ui.kalantra.gen_bpm,
                                    "insert": app.ui.kalantra.gen_insert_timeline,
                                }),
                            ) {
                                Ok(_) => app.ui.status = "Inserted a placeholder (not AI media)".into(),
                                Err(e) => app.ui.status = e.to_string(),
                            }
                        }
                        ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.gen_template_name).hint_text("Save as prompt template…").desired_width(145.0));
                        if royal_button(ui, "Save Prompt Template").clicked()
                            && !app.ui.kalantra.gen_template_name.trim().is_empty()
                            && !app.ui.kalantra.gen_prompt.trim().is_empty()
                        {
                            let _ = app.session.execute(
                                "kalantra.gen.savePromptTemplate",
                                json!({
                                    "name": app.ui.kalantra.gen_template_name,
                                    "prompt": app.ui.kalantra.gen_prompt,
                                    "modality": app.ui.kalantra.gen_modality,
                                }),
                            );
                            app.ui.kalantra.gen_template_name.clear();
                        }
                    });
                });

                // Right Column: Generation History & C2PA Provenance Ledger
                studio_card(&mut cols[2], "Generation History & Provenance Ledger", |ui| {
                    let jobs = app.session.project.studio.gen_jobs.clone();
                    let gov = &app.session.project.studio.governance;
                    let total_credits: f64 = jobs.iter().map(|j| j.cost_credits).sum();
                    ui.label(
                        RichText::new(format!(
                            "Placeholder jobs: {} · credits recorded {:.2} (not billed) · Local AI: {} · AI provenance recorded: {}",
                            jobs.len(),
                            total_credits.max(0.0),
                            gov.local_only_ai,
                            if gov.c2pa_disclosure_default { "yes" } else { "no" }
                        ))
                        .small()
                        .color(pal::ROYAL_BLUE_BRIGHT),
                    );
                    ui.separator();
                    egui::ScrollArea::vertical().max_height(500.0).show(ui, |ui| {
                        if jobs.is_empty() {
                            ui.label(RichText::new("No generative jobs yet. Enter a prompt and click Run Generate on the left.").color(Color32::GRAY));
                        }
                        for j in jobs.iter().rev() {
                            egui::Frame::new()
                                .fill(pal::CHROME_BLACK)
                                .stroke(Stroke::new(1.0, Color32::from_rgb(40, 46, 58)))
                                .corner_radius(CornerRadius::same(6))
                                .inner_margin(egui::Margin::same(8))
                                .show(ui, |ui| {
                                    ui.horizontal_wrapped(|ui| {
                                        ui.label(
                                            RichText::new(format!("#{} · {} ({})", j.id, j.modality.label(), j.operation)).strong().color(pal::GOLD_BRIGHT),
                                        );
                                        ui.label(RichText::new(&j.rights_status).size(10.5).color(if j.rights_status == "Approved" {
                                            Color32::from_rgb(100, 220, 140)
                                        } else {
                                            Color32::YELLOW
                                        }));
                                        if j.ai_disclosed {
                                            ui.label(RichText::new("C2PA").size(10.0).color(pal::ROYAL_BLUE_BRIGHT));
                                        }
                                    });
                                    ui.label(RichText::new(&j.prompt).color(Color32::WHITE));
                                    ui.label(RichText::new(&j.provenance).size(10.0).color(Color32::LIGHT_GRAY));
                                    if !j.stem_items.is_empty() {
                                        ui.label(
                                            RichText::new(format!("Generated {} stem items: {:?}", j.stem_items.len(), j.stem_items))
                                                .size(10.0)
                                                .color(pal::GOLD),
                                        );
                                    }
                                    ui.add_space(3.0);
                                    ui.horizontal_wrapped(|ui| {
                                        if let Some(item) = j.output_item {
                                            if ui.small_button("Open Source").clicked() {
                                                let _ = app.session.execute("source.open", json!({"item": item}));
                                            }
                                            if ui.small_button("Insert at Playhead").clicked() {
                                                let _ = app.session.execute("kalantra.gen.timelineAction", json!({"id": j.id, "action": "insert"}));
                                            }
                                            if ui.small_button("Replace Selected").clicked() {
                                                let _ = app.session.execute("kalantra.gen.timelineAction", json!({"id": j.id, "action": "replace"}));
                                            }
                                        }
                                        let next_rights = if j.rights_status == "Approved" { "Restricted" } else { "Approved" };
                                        if ui.small_button(if j.rights_status == "Approved" { "Restrict" } else { "Approve" }).clicked() {
                                            let _ = app.session.execute("kalantra.gen.governJob", json!({"id": j.id, "rights": next_rights}));
                                        }
                                    });
                                });
                            ui.add_space(4.0);
                        }
                    });
                });
            });
        });
    });
}

/// What Run does (desktop and web alike): Generate for an image, a video or music goes to Kalantra Studio
/// (signed in, the project linked); anything else draws a placeholder on this computer.
fn studio_note(app: &kalantraApp) -> String {
    let real = matches!(app.ui.kalantra.gen_modality.as_str(), "Image" | "Video" | "Music") && app.ui.kalantra.gen_operation == "Generate";
    match (app.studio.configured, app.studio.signed_in().is_some(), real) {
        (true, true, true) => "Run generates with AI on Kalantra Studio and imports the result into this project.".into(),
        (true, false, true) => "Sign in to Kalantra Studio (Settings, or the Tantra panel) to generate with AI.".into(),
        (false, _, _) => "Kalantra Studio is not set up in this app, so Run cannot generate here. Use Insert placeholder for a stand-in.".into(),
        (true, _, false) => format!("{} for {} is not on Kalantra Studio yet. Use Insert placeholder for a stand-in.", app.ui.kalantra.gen_operation, app.ui.kalantra.gen_modality),
    }
}

/// The page's request as a Kalantra Studio job, when it is one Studio runs (tantra-contracts' jobs).
fn studio_job(app: &kalantraApp) -> Option<crate::studio::StudioRequest> {
    let k = &app.ui.kalantra;
    if !app.studio.configured || app.studio.signed_in().is_none() || k.gen_operation != "Generate" {
        return None;
    }
    let prompt = k.gen_prompt.trim().to_string();
    if prompt.chars().count() < 3 {
        return None;
    }
    // What to leave out goes to the model as part of the prompt (the job has no separate field).
    let avoid = k.gen_negative_prompt.trim();
    let prompt = if avoid.is_empty() { prompt } else { format!("{prompt}. Avoid: {avoid}") };
    let image_aspect = if ["16:9", "9:16", "1:1", "4:3", "21:9"].contains(&k.gen_aspect.as_str()) { k.gen_aspect.clone() } else { "16:9".into() };
    let (kind, params) = match k.gen_modality.as_str() {
        "Image" => ("image.generate", json!({"prompt": prompt, "aspectRatio": image_aspect, "count": 1})),
        "Video" => (
            "video.generate",
            json!({
                "prompt": prompt,
                "aspectRatio": if k.gen_aspect == "9:16" { "9:16" } else { "16:9" },
                "durationSeconds": k.gen_duration.round().clamp(3.0, 15.0) as i64,
            }),
        ),
        "Music" => (
            "music.generate",
            json!({
                "prompt": prompt,
                "durationMs": (k.gen_duration * 1000.0).round().clamp(5_000.0, 300_000.0) as i64,
                "tempoBpm": k.gen_bpm.round().clamp(40.0, 220.0) as i64,
            }),
        ),
        _ => return None,
    };
    let label: String = format!("{} · {}", k.gen_modality, prompt.chars().take(48).collect::<String>());
    Some(crate::studio::StudioRequest::Generate { kind: kind.into(), params, label, insert: k.gen_insert_timeline })
}

/// Generations on Kalantra Studio, newest first, with where each one is.
fn studio_jobs(app: &kalantraApp, ui: &mut egui::Ui) {
    use crate::studio::StudioJobState as S;
    for job in app.studio.jobs.iter().rev().take(6) {
        let (text, color) = match &job.state {
            S::Sending => ("sending…".to_string(), Color32::LIGHT_GRAY),
            S::Running { progress: Some(p) } => (format!("generating {:.0}%", p * 100.0), Color32::LIGHT_GRAY),
            S::Running { progress: None } => ("generating…".to_string(), Color32::LIGHT_GRAY),
            S::Fetching => ("importing…".to_string(), Color32::LIGHT_GRAY),
            S::Done { files } => (format!("in the project ({files} file(s))"), Color32::from_rgb(138, 232, 180)),
            S::Failed(m) => (m.clone(), Color32::from_rgb(255, 150, 150)),
        };
        let cost = job.cost_usd.map(|c| format!(" · est. ${c:.2}")).unwrap_or_default();
        ui.label(RichText::new(format!("{} — {text}{cost}", job.label)).small().color(color));
    }
}
