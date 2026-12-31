//! Page 15 — Export & Delivery Suite:
//! - Left: Native Kalantra Export & Encoding engine (`crate::panels::export_mode::show`)
//! - Right: Multi-Version Package Builder (16:9 / 9:16 / 1:1 / 4:5), Delivery Queue with Watermarked
//!   Review toggle & SHA-256 checksums, C2PA Provenance Summary, and Automated Technical QC Scanner
//!   with click-to-jump-to-issue playhead navigation.

use egui::{Color32, Rect, RichText, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let left_w = (rect.width() * 0.60).clamp(440.0, 960.0);
    let left_rect = Rect::from_min_size(rect.min, Vec2::new(left_w, rect.height()));
    let right_rect = Rect::from_min_max(egui::pos2(left_rect.right(), rect.top()), rect.max);

    let mut ex_ui = ui.new_child(egui::UiBuilder::new().max_rect(left_rect));
    crate::panels::export_mode::show(app, &mut ex_ui);

    let mut qc_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_rect.shrink(10.0)));
    egui::ScrollArea::vertical().id_salt("kalantra.export.right").show(&mut qc_ui, |ui| {
        ui.label(RichText::new("15 · Delivery Queue, Multi-Version & QC").strong().size(15.0).color(pal::GOLD_BRIGHT));
        ui.add_space(6.0);

        studio_card(ui, "Multi-Version Pack & Queue", |ui| {
            ui.horizontal_wrapped(|ui| {
                if gold_button(ui, "Run Technical QC").clicked() {
                    match app.session.execute("kalantra.qc.run", json!({})) {
                        Ok(r) => {
                            let passed = r.get("passed").and_then(serde_json::Value::as_bool).unwrap_or(false);
                            app.ui.status = if passed { "Technical QC PASSED".into() } else { "Technical QC flagged issues — inspect report below".into() };
                        }
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
                if royal_button(ui, "Build 16:9 + 9:16 + 1:1 + 4:5 Pack").clicked() {
                    match app.session.execute("kalantra.export.buildVersions", json!({})) {
                        Ok(r) => {
                            let n = r.get("versions").and_then(serde_json::Value::as_array).map_or(0, Vec::len);
                            app.ui.status = format!("Queued {n} multi-aspect delivery variants (16:9, 9:16, 1:1, 4:5)");
                        }
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
                if ui.button("9:16 Vertical Cut").clicked() {
                    let _ = app.session.execute("file.newSequence", json!({"name": "9x16 Vertical Cut", "width": 1080, "height": 1920, "fps": 29.97}));
                    app.ui.status = "Created 9:16 Vertical Sequence".into();
                }
                if royal_button(ui, "14 · Cloud Hub").clicked() {
                    super::switch_page(app, super::KalantraPage::Collab);
                }
            });
            ui.add_space(3.0);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new("Destinations:").small().color(Color32::GRAY));
                for (lbl, preset, aspect) in [
                    ("YouTube 4K (-14 LUFS)", "H.264 YouTube 4K (-14 LUFS)", "16:9"),
                    ("TikTok / Reels", "H.264 Vertical 1080x1920", "9:16"),
                    ("Instagram 1:1", "H.264 Square 1080x1080", "1:1"),
                    ("Broadcast MXF", "MXF OP1a DNxHR (-24 LKFS)", "16:9"),
                ] {
                    if ui.small_button(lbl).clicked() {
                        let _ = app.session.execute(
                            "kalantra.export.queueJob",
                            json!({"preset": preset, "aspect": aspect, "watermarked": app.ui.kalantra.export_watermarked}),
                        );
                        app.ui.status = format!("Queued destination export: {lbl}");
                    }
                }
            });
            ui.add_space(4.0);
            ui.horizontal_wrapped(|ui| {
                ui.checkbox(&mut app.ui.kalantra.export_watermarked, "Watermarked Review Copy");
                if royal_button(ui, "Queue H.264 Master").clicked() {
                    match app.session.execute(
                        "kalantra.export.queueJob",
                        json!({
                            "preset": "H.264 Broadcast 4K",
                            "aspect": "16:9",
                            "watermarked": app.ui.kalantra.export_watermarked,
                        }),
                    ) {
                        Ok(r) => {
                            let id = r.get("id").and_then(serde_json::Value::as_u64).unwrap_or(0);
                            app.ui.status = format!("Queued export job #{id}");
                        }
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
                if ui.button("Queue ProRes 422 HQ").clicked() {
                    let _ = app.session.execute(
                        "kalantra.export.queueJob",
                        json!({
                            "preset": "Apple ProRes 422 HQ",
                            "aspect": "16:9",
                            "watermarked": app.ui.kalantra.export_watermarked,
                        }),
                    );
                    app.ui.status = "Queued ProRes 422 HQ master".into();
                }
            });

            let queue = app.session.project.studio.export_queue.clone();
            if !queue.is_empty() {
                ui.add_space(6.0);
                ui.label(RichText::new(format!("Studio Package Queue ({} job(s)):", queue.len())).strong().color(pal::ROYAL_BLUE_BRIGHT));
                for job in queue.iter().rev().take(6) {
                    let wm = if job.watermarked { " · WM" } else { "" };
                    ui.horizontal_wrapped(|ui| {
                        ui.label(
                            RichText::new(format!(
                                "#{} [{}] {} ({}{wm}) · {}",
                                job.id, job.status, job.sequence_name, job.aspect, job.preset
                            ))
                            .small(),
                        );
                    });
                }
            }
        });
        ui.add_space(8.0);

        studio_card(ui, "Broadcast Mastering & MultiMaster Trims", |ui| {
            let bid = egui::Id::unique("kalantra.export.broadcast");
            let mut trim: String = ui.ctx().data_mut(|d| d.get_temp(bid.with("trim"))).unwrap_or_else(|| "Rec.709 SDR (100 nit)".into());
            let mut cc_mode: String = ui.ctx().data_mut(|d| d.get_temp(bid.with("cc"))).unwrap_or_else(|| "Sidecar (SRT/VTT)".into());
            ui.horizontal_wrapped(|ui| {
                ui.label("Trim Target:");
                egui::ComboBox::from_id_salt("exp.trim.target").selected_text(&trim).show_ui(ui, |ui| {
                    for t in ["Rec.709 SDR (100 nit)", "HDR10 PQ (1000 nit)", "HLG (1000 nit)", "Dolby Vision P8.1 Base-Layer"] {
                        ui.selectable_value(&mut trim, t.into(), t);
                    }
                });
                ui.label("Captions:");
                egui::ComboBox::from_id_salt("exp.cc.mode").selected_text(&cc_mode).show_ui(ui, |ui| {
                    for m in ["None", "Sidecar (SRT/VTT)", "Burn-in", "Embedded CEA-608/708 SEI"] {
                        ui.selectable_value(&mut cc_mode, m.into(), m);
                    }
                });
            });
            ui.add_space(3.0);
            ui.horizontal_wrapped(|ui| {
                for (lbl, preset) in [
                    ("IMF App2E 4K", "IMF App2E 4K PQ"),
                    ("DCP 4K XYZ", "DCP 4K XYZ (SMPTE)"),
                    ("AS-11 UKDPP", "AS-11 UKDPP MXF"),
                    ("AS-10 Broadcast", "AS-10 High-Bitrate MXF"),
                    ("MPEG-2", "MPEG-2 Broadcast"),
                ] {
                    if ui.small_button(lbl).clicked() {
                        let _ = app.session.execute(
                            "kalantra.export.queueJob",
                            json!({"preset": format!("{preset} · {trim} · CC:{cc_mode}"), "aspect": "16:9", "watermarked": app.ui.kalantra.export_watermarked}),
                        );
                        app.ui.status = format!("Queued broadcast master: {lbl} ({trim}, {cc_mode})");
                    }
                }
            });
            ui.ctx().data_mut(|d| {
                d.insert_temp(bid.with("trim"), trim);
                d.insert_temp(bid.with("cc"), cc_mode);
            });
            ui.label(
                RichText::new("Dolby Vision P5 (no SDR/HDR10 base layer) is safely refused by kalantra_engine::dolby_vision::refusal.")
                    .small()
                    .color(Color32::GRAY),
            );
        });
        ui.add_space(8.0);

        studio_card(ui, "Content Credentials (C2PA / AI Provenance)", |ui| {
            let disclosed = app.session.project.studio.gen_jobs.iter().filter(|j| j.ai_disclosed).count();
            let total_gen = app.session.project.studio.gen_jobs.len();
            let watermark_flag = app.ui.kalantra.export_watermarked;
            let encrypted = app.session.project.studio.governance.encrypted_package;
            ui.label(format!(
                "AI Assets Disclosed: {disclosed}/{total_gen} · Encrypted Delivery: {} · Review Watermark: {}",
                if encrypted { "On" } else { "Off" },
                if watermark_flag { "On" } else { "Off" }
            ));
            ui.add_space(4.0);
            // Loudness comes with the destination preset; there is no separate target to set here yet.
            ui.label(
                RichText::new("Loudness target: set by the destination preset above (YouTube -14 LUFS, Broadcast -24 LKFS).")
                    .small()
                    .color(Color32::GRAY),
            );
        });
        ui.add_space(8.0);

        studio_card(ui, "Technical QC Reports & Timeline Diagnostics", |ui| {
            let reports = app.session.project.studio.qc_reports.clone();
            if let Some(latest) = reports.last() {
                if royal_button(ui, "Copy Latest QC Report (JSON)").clicked() {
                    let payload = json!({
                        "id": latest.id,
                        "sequence": latest.sequence_name,
                        "passed": latest.passed,
                        "integratedLufs": latest.integrated_lufs,
                        "truePeakDb": latest.true_peak_db,
                        "blackFrames": latest.black_frames,
                        "frozenFrames": latest.frozen_frames,
                        "captionIssues": latest.caption_issues,
                        "issues": latest.issues.iter().map(|i| json!({"severity": i.severity, "message": i.message, "timeTicks": i.time_ticks})).collect::<Vec<_>>(),
                    });
                    ui.ctx().copy_text(serde_json::to_string_pretty(&payload).unwrap_or_default());
                    app.ui.status = format!("Copied Technical QC Report #{} JSON to clipboard", latest.id);
                }
                ui.add_space(4.0);
            }
            if reports.is_empty() {
                ui.label(
                    RichText::new(
                        "Run Technical QC to scan black gaps, frozen holds, loudness (EBU R128), caption reading speed, and compute manifest SHA-256.",
                    )
                    .color(Color32::GRAY),
                );
            }
            for rep in reports.iter().rev().take(5) {
                let badge = if rep.passed { ("PASSED", Color32::from_rgb(130, 230, 150)) } else { ("ISSUES FOUND", Color32::from_rgb(255, 130, 130)) };
                egui::Frame::new().fill(pal::OBSIDIAN_BG).stroke(egui::Stroke::new(1.0, pal::BORDER_ROYAL)).corner_radius(6.0).inner_margin(8.0).show(
                    ui,
                    |ui| {
                        ui.horizontal(|ui| {
                            ui.label(RichText::new(format!("Report #{} · {}", rep.id, rep.sequence_name)).strong().color(Color32::WHITE));
                            ui.label(RichText::new(badge.0).strong().color(badge.1));
                        });
                        ui.label(
                            RichText::new(format!(
                                "Level (first half second, approximate): {:.1} LUFS · Peak: {:.1} dBTP",
                                rep.integrated_lufs, rep.true_peak_db
                            ))
                            .small()
                            .color(pal::ROYAL_BLUE_BRIGHT),
                        );
                        ui.label(format!("Black Gaps: {} · Static Holds: {} · Caption QC: {}", rep.black_frames, rep.frozen_frames, rep.caption_issues));
                        for iss in &rep.issues {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(format!("[{}] {}", iss.severity, iss.message)).small().color(Color32::from_rgb(255, 210, 120)));
                                if ui.small_button("Jump").clicked() {
                                    let _ = app.session.execute("playhead.set", json!({"time": iss.time_ticks}));
                                }
                            });
                        }
                    },
                );
                ui.add_space(4.0);
            }
        });
    });
}
