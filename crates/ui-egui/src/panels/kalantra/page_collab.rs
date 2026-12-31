//! Page 14 — Collaboration, Review & Cloud Hub: the team, editing lock and shared revisions on
//! Kalantra Studio (`page_collab_studio`), and, in the project on this computer, snapshots with
//! compare and restore, stage sign-offs and the review notes inbox.

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let header_h = 52.0;
    let header_rect = Rect::from_min_size(rect.min, Vec2::new(rect.width(), header_h));
    let body_rect = Rect::from_min_max(Pos2::new(rect.left(), header_rect.bottom()), rect.max);

    ui.painter().rect_filled(header_rect, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter().line_segment(
        [Pos2::new(header_rect.left(), header_rect.bottom()), Pos2::new(header_rect.right(), header_rect.bottom())],
        Stroke::new(1.0, pal::BORDER_ROYAL),
    );
    let mut h_ui = ui.new_child(egui::UiBuilder::new().max_rect(header_rect.shrink2(Vec2::new(16.0, 8.0))));
    h_ui.horizontal_centered(|ui| {
        ui.label(RichText::new("14 · COLLABORATION, REVIEW & CLOUD HUB").strong().size(15.5).color(pal::GOLD_BRIGHT));
        ui.separator();
        ui.label(RichText::new("Team & Roles on Kalantra Studio · Editing Lock · Shared Revisions · Local Snapshots").size(12.0).color(Color32::from_rgb(174, 184, 202)));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if gold_button(ui, "Open Page 05 Edit").clicked() {
                super::switch_page(app, super::KalantraPage::Edit);
            }
            if royal_button(ui, "Open Page 04 Review").clicked() {
                super::switch_page(app, super::KalantraPage::Review);
            }
        });
    });

    let pad = 16.0;
    let gap = 14.0;
    let inner = body_rect.shrink(pad);
    let col_w = ((inner.width() - gap * 2.0) / 3.0).max(220.0);
    let left_r = Rect::from_min_size(inner.min, Vec2::new(col_w, inner.height()));
    let mid_r = Rect::from_min_size(Pos2::new(left_r.right() + gap, inner.top()), Vec2::new(col_w, inner.height()));
    let right_r = Rect::from_min_max(Pos2::new(mid_r.right() + gap, inner.top()), inner.max);

    // 1. Left Column: Kalantra Studio (team, lock, revisions) and recording rooms
    let mut l_ui = ui.new_child(egui::UiBuilder::new().max_rect(left_r));
    l_ui.set_clip_rect(left_r);
    egui::ScrollArea::vertical().id_salt("kalantra.collab.left").show(&mut l_ui, |ui| {
        studio_card(ui, "Team, Lock & Revisions", |ui| super::page_collab_studio::show(app, ui));
        ui.add_space(8.0);
        super::page_ecosystem::show_recording_rooms(app, ui);
    });

    // 2. Center Column: Branches, Snapshots & Visual Revision Compare
    let mut m_ui = ui.new_child(egui::UiBuilder::new().max_rect(mid_r));
    m_ui.set_clip_rect(mid_r);
    egui::ScrollArea::vertical().id_salt("kalantra.collab.mid").show(&mut m_ui, |ui| {
        studio_card(ui, "Snapshots on This Computer & Compare", |ui| {
            ui.horizontal(|ui| {
                ui.label("Snapshot:");
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.snapshot_label).hint_text("e.g. Picture Lock v1").desired_width(f32::INFINITY));
            });
            ui.horizontal(|ui| {
                ui.label("Branch:");
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.project_branch_draft).hint_text("main").desired_width(110.0));
                if gold_button(ui, "Save Snapshot").clicked() {
                    let lbl = if app.ui.kalantra.snapshot_label.trim().is_empty() { "Manual Snapshot" } else { app.ui.kalantra.snapshot_label.trim() };
                    let br = if app.ui.kalantra.project_branch_draft.trim().is_empty() { "main" } else { app.ui.kalantra.project_branch_draft.trim() };
                    match app.session.execute("kalantra.snapshot.create", json!({"label": lbl, "branch": br, "notes": app.ui.kalantra.snapshot_notes})) {
                        Ok(_) => {
                            app.ui.status = format!("Saved snapshot '{lbl}' on branch '{br}'");
                            app.ui.kalantra.snapshot_label.clear();
                        }
                        Err(e) => app.ui.status = e.to_string(),
                    }
                }
            });
            if !app.ui.kalantra.compare_result.is_empty() {
                ui.add_space(4.0);
                ui.label(RichText::new(&app.ui.kalantra.compare_result).small().color(pal::ROYAL_BLUE_BRIGHT));
            }
            ui.separator();
            let revs = app.session.project.studio.revisions.clone();
            if revs.is_empty() {
                ui.label(RichText::new("No snapshots yet. Create one to enable Restore & Compare.").small().color(Color32::GRAY));
            } else {
                for r in revs.iter().rev().take(12) {
                    ui.horizontal_wrapped(|ui| {
                        ui.label(RichText::new(format!("#{} {} [{}]", r.id, r.label, r.branch)).strong().size(11.5).color(Color32::WHITE));
                        ui.label(RichText::new(format!("({} seq, {} clips)", r.sequence_count, r.clip_count)).small().color(Color32::GRAY));
                        if ui.small_button("Compare").clicked() {
                            match app.session.execute("kalantra.snapshot.compare", json!({"a": r.id})) {
                                Ok(res) => {
                                    let dc = res.get("deltaClips").and_then(serde_json::Value::as_i64).unwrap_or(0);
                                    let ds = res.get("deltaSequences").and_then(serde_json::Value::as_i64).unwrap_or(0);
                                    app.ui.kalantra.compare_result = format!("Diff vs #{}: {ds:+} seq, {dc:+} clips", r.id);
                                    app.ui.status = app.ui.kalantra.compare_result.clone();
                                }
                                Err(e) => app.ui.status = e.to_string(),
                            }
                        }
                        if ui.small_button("Restore").clicked() {
                            match app.session.execute("kalantra.snapshot.restore", json!({"id": r.id})) {
                                Ok(_) => app.ui.status = format!("Restored snapshot #{} ({})", r.id, r.label),
                                Err(e) => app.ui.status = e.to_string(),
                            }
                        }
                    });
                }
            }
        });
    });

    // 3. Right Column: Stage Approvals & Unified Comments Inbox
    let mut r_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_r));
    r_ui.set_clip_rect(right_r);
    egui::ScrollArea::vertical().id_salt("kalantra.collab.right").show(&mut r_ui, |ui| {
        studio_card(ui, "Stage Sign-Offs & Approvals", |ui| {
            for stage in ["Picture Lock", "Color Grade", "Audio Mix", "Final Master"] {
                let status = app
                    .session
                    .project
                    .studio
                    .review_approvals
                    .iter()
                    .find(|a| a.stage == stage)
                    .map_or("Pending", |a| a.status.as_str())
                    .to_string();
                let col = match status.as_str() {
                    "Approved" => Color32::from_rgb(138, 232, 180),
                    "Changes Requested" => Color32::from_rgb(245, 160, 120),
                    _ => Color32::from_rgb(180, 186, 198),
                };
                ui.horizontal(|ui| {
                    ui.label(RichText::new(stage).strong().size(11.5).color(Color32::WHITE));
                    ui.label(RichText::new(format!("[{status}]")).small().color(col));
                    if ui.small_button("Approve").clicked() {
                        let _ = app.session.execute("kalantra.review.approve", json!({"stage": stage, "status": "Approved", "reviewer": "Studio Owner"}));
                        app.ui.status = format!("Approved stage: {stage}");
                    }
                    if ui.small_button("Revise").clicked() {
                        let _ = app.session.execute("kalantra.review.approve", json!({"stage": stage, "status": "Changes Requested", "reviewer": "Studio Owner"}));
                        app.ui.status = format!("Requested revisions on: {stage}");
                    }
                });
            }
        });

        ui.add_space(8.0);
        studio_card(ui, "Unified Review Comments Inbox", |ui| {
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.review_comment_text).hint_text("Post note at playhead…").desired_width((ui.available_width() - 78.0).max(160.0)));
                if gold_button(ui, "Post").clicked() && !app.ui.kalantra.review_comment_text.trim().is_empty() {
                    let t = app.session.playhead().0;
                    let _ = app.session.execute(
                        "kalantra.review.comment",
                        json!({"text": app.ui.kalantra.review_comment_text, "author": app.ui.kalantra.review_author, "time": t}),
                    );
                    app.ui.kalantra.review_comment_text.clear();
                }
            });
            ui.separator();
            let comments = app.session.project.studio.review_comments.clone();
            if comments.is_empty() {
                ui.label(RichText::new("Inbox clear — no review notes yet.").small().color(Color32::GRAY));
            } else {
                for c in comments.iter().rev().take(12) {
                    ui.horizontal_wrapped(|ui| {
                        let mark = if c.resolved { "✓" } else { "•" };
                        ui.label(RichText::new(format!("{mark} {}: {}", c.author, c.text)).small().color(if c.resolved { Color32::GRAY } else { Color32::WHITE }));
                        if ui.small_button("Jump").clicked() {
                            let _ = app.session.execute("playhead.set", json!({"time": c.time_ticks}));
                        }
                        if ui.small_button(if c.resolved { "Reopen" } else { "Resolve" }).clicked() {
                            let _ = app.session.execute("kalantra.review.resolve", json!({"id": c.id, "resolved": !c.resolved}));
                        }
                        if ui.small_button("To Task").clicked() {
                            let _ = app.session.execute("kalantra.review.toTask", json!({"id": c.id}));
                            app.ui.status = format!("Converted comment #{} to timeline marker task", c.id);
                        }
                    });
                }
            }
        });
    });
}
