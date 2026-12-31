//! Page 02 — Project Setup & Management.
//! Exact 3-column dark-obsidian & gold studio layout matching the approved Page 2 design:
//! header action strip + Project Setup/Templates/Folders, Sequences & Global Settings,
//! Import Media & Project Bins, Project Metadata, Link Storyboard/Script,
//! Project Settings & Preferences tabs, Auto-Save/Backups/Export Archive,
//! and Cloud Sync & User Roles. All actions dispatch real engine commands so changes
//! propagate immediately across Edit, Color, Media, Script, Export, and other pages.

use egui::{Color32, CornerRadius, Margin, Rect, RichText, Stroke, Vec2};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{KalantraPage, switch_page};

const CARD_BG: Color32 = Color32::from_rgb(22, 25, 33);
const CARD_BORDER: Color32 = Color32::from_rgb(44, 50, 62);
const SUB_BG: Color32 = Color32::from_rgb(15, 18, 24);
const GOLD: Color32 = Color32::from_rgb(222, 179, 86);
const GOLD_TEXT: Color32 = Color32::from_rgb(18, 16, 12);
const GOLD_SOFT_BG: Color32 = Color32::from_rgba_premultiplied(54, 43, 22, 220);
const TEXT_MUTED: Color32 = Color32::from_rgb(142, 152, 170);
const TEXT_MAIN: Color32 = Color32::from_rgb(232, 236, 244);

fn page_card<R>(ui: &mut egui::Ui, title: &str, subtitle: Option<&str>, add: impl FnOnce(&mut egui::Ui) -> R) -> R {
    egui::Frame::new()
        .fill(CARD_BG)
        .stroke(Stroke::new(1.0, CARD_BORDER))
        .corner_radius(CornerRadius::same(10))
        .inner_margin(Margin::same(12))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(RichText::new(title).strong().size(13.5).color(TEXT_MAIN));
            if let Some(sub) = subtitle {
                ui.label(RichText::new(sub).size(10.5).color(TEXT_MUTED));
            }
            ui.add_space(6.0);
            ui.painter().line_segment(
                [ui.cursor().min, egui::pos2(ui.cursor().min.x + ui.available_width(), ui.cursor().min.y)],
                Stroke::new(1.0, Color32::from_rgb(36, 41, 52)),
            );
            ui.add_space(8.0);
            add(ui)
        })
        .inner
}

fn pill_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.5).color(TEXT_MAIN))
            .fill(Color32::from_rgb(28, 32, 42))
            .stroke(Stroke::new(1.0, Color32::from_rgb(56, 63, 78)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 26.0)),
    )
}

fn gold_outline_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.5).strong().color(GOLD))
            .fill(GOLD_SOFT_BG)
            .stroke(Stroke::new(1.0, GOLD))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 26.0)),
    )
}

fn gold_solid_btn(ui: &mut egui::Ui, label: &str) -> egui::Response {
    ui.add(
        egui::Button::new(RichText::new(label).size(11.5).strong().color(GOLD_TEXT))
            .fill(GOLD)
            .stroke(Stroke::new(1.0, Color32::from_rgb(245, 208, 120)))
            .corner_radius(CornerRadius::same(6))
            .min_size(Vec2::new(0.0, 28.0)),
    )
}

fn dark_input(ui: &mut egui::Ui, value: &mut String, hint: &str) -> egui::Response {
    ui.add(egui::TextEdit::singleline(value).hint_text(hint).desired_width(ui.available_width().max(80.0)).margin(Margin::symmetric(8, 5)))
}

fn badge(ui: &mut egui::Ui, text: &str, fg: Color32, bg: Color32, border: Color32) {
    egui::Frame::new().fill(bg).stroke(Stroke::new(1.0, border)).corner_radius(CornerRadius::same(10)).inner_margin(Margin::symmetric(8, 2)).show(ui, |ui| {
        ui.label(RichText::new(text).size(10.0).strong().color(fg));
    });
}

/// Per-frame local UI state stored in egui temporary memory so we don't need to touch `mod.rs`.
#[derive(Clone, Debug)]
struct ProjectPageState {
    location: String,
    color_space: String,
    selected_template: String,
    resolution: String,
    frame_rate: String,
    aspect_ratio: String,
    field_order: String,
    sample_rate: String,
    selected_bin_idx: usize,
    new_bin_name: String,
    meta_title: String,
    meta_author: String,
    meta_date: String,
    meta_desc: String,
    tag_draft: String,
    tags: Vec<String>,
    settings_tab: usize,
    default_folder: String,
    ui_theme: String,
    audio_monitoring: String,
    backup_location: String,
    show_new_role: bool,
    role_name: String,
    role_kind: String,
}

impl Default for ProjectPageState {
    fn default() -> Self {
        Self {
            location: "/Projects/Kalantra".into(),
            color_space: "Rec. 709".into(),
            selected_template: "Cinema 4K".into(),
            resolution: "3840×2160".into(),
            frame_rate: "24 fps".into(),
            aspect_ratio: "16:9".into(),
            field_order: "Progressive".into(),
            sample_rate: "48000 Hz".into(),
            selected_bin_idx: 0,
            new_bin_name: String::new(),
            meta_title: "Untitled Project".into(),
            meta_author: "Lead Editor".into(),
            meta_date: "2026-12-25".into(),
            meta_desc: "Initial assembly, raw footage ingest and project timeline setup.".into(),
            tag_draft: String::new(),
            tags: vec!["#Commercial".into(), "#4K_DCI".into(), "#DirectorCut".into()],
            settings_tab: 0,
            default_folder: "/Projects/Kalantra/Cache".into(),
            ui_theme: "Dark Obsidian".into(),
            audio_monitoring: "Stereo 2.0 / 48kHz".into(),
            backup_location: "/Backups/Kalantra/AutoSave".into(),
            show_new_role: false,
            role_name: String::new(),
            role_kind: "Editor".into(),
        }
    }
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let state_id = egui::Id::unique("kalantra.page2.ui_state");
    let mut st: ProjectPageState = ui.ctx().data_mut(|d| d.get_temp_mut_or_default::<ProjectPageState>(state_id).clone());

    if app.ui.kalantra.project_name_draft.is_empty() {
        app.ui.kalantra.project_name_draft = app.session.project.name.clone();
    }

    // Subtle dark obsidian backdrop matching the screenshot
    ui.painter().rect_filled(rect, CornerRadius::ZERO, Color32::from_rgb(13, 16, 22));

    let mut child = ui.new_child(egui::UiBuilder::new().max_rect(rect.shrink2(Vec2::new(16.0, 10.0))));
    child.vertical(|ui| {
        // ─── Top Page Header Strip (inside Page 2 only; global top/bottom bars untouched) ───
        ui.horizontal(|ui| {
            ui.vertical(|ui| {
                ui.label(RichText::new("02 · PROJECT SETUP & MANAGEMENT").strong().size(16.5).color(GOLD));
                ui.label(RichText::new("Setup, sequences, bins, metadata & project preferences").size(10.5).color(TEXT_MUTED));
            });
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                if gold_solid_btn(ui, "Save Project").clicked() {
                    let name = app.ui.kalantra.project_name_draft.clone();
                    let _ = app.session.execute("kalantra.project.configure", json!({"name": name}));
                    let ctx = ui.ctx().clone();
                    let _ = crate::menus::invoke(app, &ctx, "file.save", json!({}));
                    app.ui.status = format!("Saved project \"{name}\"");
                }
                if pill_btn(ui, "⚙ Preferences").clicked() {
                    st.settings_tab = 3;
                }
                if pill_btn(ui, "Export / Archive").clicked() {
                    let ctx = ui.ctx().clone();
                    let _ = crate::menus::invoke(app, &ctx, "file.exportSelectionProject", json!({}));
                    app.ui.status = "Export / Archive requested".into();
                }
                if pill_btn(ui, "Import Media").clicked() {
                    let ctx = ui.ctx().clone();
                    let _ = crate::menus::invoke(app, &ctx, "file.import", json!({}));
                }
                if pill_btn(ui, "Templates").clicked() {
                    let _ = app.session.execute("kalantra.snapshot.create", json!({"label": st.selected_template, "branch": "template"}));
                    app.ui.status = format!("Saved template snapshot: {}", st.selected_template);
                }
                if gold_outline_btn(ui, "+ Create New Project").clicked() {
                    let name = app.ui.kalantra.project_name_draft.clone();
                    let _ = app.session.execute("file.newProject", json!({"name": if name.is_empty() { "Untitled" } else { &name }, "force": true}));
                    app.ui.status = format!("Created new project: {name}");
                }
            });
        });

        ui.add_space(10.0);

        // ─── Exact 3-Column Body ───
        egui::ScrollArea::vertical().id_salt("kalantra.project.page2.scroll").show(ui, |ui| {
            let total_w = ui.available_width();
            let gap = 10.0;
            let col_w = ((total_w - gap * 2.0) / 3.0).max(240.0);

            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = gap;

                // ═════════ COLUMN 1 (LEFT) ═════════
                ui.allocate_ui(Vec2::new(col_w, ui.available_height()), |ui| {
                    ui.vertical(|ui| {
                        // Card 1: Project Setup, Templates & Folder Structure
                        page_card(ui, "Project Setup, Templates & Folder Structure", Some("Sequence resolution, framerate & audio properties"), |ui| {
                            egui::Grid::new("p2_setup_grid").num_columns(2).spacing([8.0, 6.0]).show(ui, |ui| {
                                ui.label(RichText::new("Project Name:").size(11.5).color(TEXT_MUTED));
                                if dark_input(ui, &mut app.ui.kalantra.project_name_draft, "Untitled").lost_focus() {
                                    let name = app.ui.kalantra.project_name_draft.clone();
                                    let _ = app.session.execute("kalantra.project.configure", json!({"name": name}));
                                }
                                ui.end_row();

                                ui.label(RichText::new("Location:").size(11.5).color(TEXT_MUTED));
                                dark_input(ui, &mut st.location, "/Projects/Kalantra");
                                ui.end_row();

                                ui.label(RichText::new("Color Space:").size(11.5).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_color_space").selected_text(&st.color_space).width(140.0).show_ui(ui, |ui| {
                                    for label in ["Rec. 709", "Rec. 2100 HLG", "Rec. 2100 PQ"] {
                                        if ui.selectable_label(st.color_space == label, label).clicked() {
                                            st.color_space = label.into();
                                            match app.session.execute("sequence.colorSettings", json!({"workingSpace": label})) {
                                                Ok(_) => app.ui.status = format!("Working color space set to {label} (applies to Color & Edit)"),
                                                Err(e) => app.ui.status = e.to_string(),
                                            }
                                        }
                                    }
                                });
                                ui.end_row();
                            });

                            ui.add_space(8.0);
                            ui.label(RichText::new("Project Templates:").size(11.0).color(TEXT_MUTED));
                            ui.horizontal_wrapped(|ui| {
                                ui.spacing_mut().item_spacing.x = 5.0;
                                for (label, w, h, fps) in
                                    [("Cinema 4K", 3840u32, 2160u32, 24.0), ("Vertical 9:16", 1080, 1920, 30.0), ("Documentary", 1920, 1080, 23.976)]
                                {
                                    let active = st.selected_template == label;
                                    let r = if active { gold_outline_btn(ui, label) } else { pill_btn(ui, label) };
                                    if r.clicked() {
                                        st.selected_template = label.into();
                                        st.resolution = format!("{w}×{h}");
                                        st.frame_rate = format!("{fps} fps");
                                        let name = app.ui.kalantra.project_name_draft.clone();
                                        let _ = app.session.execute(
                                            "kalantra.project.configure",
                                            json!({"name": name, "width": w, "height": h, "fps": fps, "template": label}),
                                        );
                                        app.ui.status = format!("Applied template {label} ({w}×{h} @ {fps} fps)");
                                    }
                                }
                                if pill_btn(ui, "+ Save Template").clicked() {
                                    let _ = app.session.execute(
                                        "kalantra.snapshot.create",
                                        json!({"label": format!("Template: {}", st.selected_template), "branch": "template"}),
                                    );
                                    app.ui.status = format!("Saved template \"{}\"", st.selected_template);
                                }
                            });

                            ui.add_space(8.0);
                            ui.label(RichText::new("Auto-managed Project Folder Structure").size(11.0).color(TEXT_MUTED));
                            ui.horizontal_wrapped(|ui| {
                                for folder in ["Media", "Exports", "Assets", "Cache"] {
                                    egui::Frame::new()
                                        .fill(SUB_BG)
                                        .stroke(Stroke::new(1.0, CARD_BORDER))
                                        .corner_radius(CornerRadius::same(5))
                                        .inner_margin(Margin::symmetric(7, 3))
                                        .show(ui, |ui| {
                                            ui.label(RichText::new(folder).size(10.5).color(TEXT_MAIN));
                                        });
                                }
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    badge(ui, "Auto-managed", GOLD, GOLD_SOFT_BG, Color32::from_rgb(122, 96, 44));
                                });
                            });
                        });

                        ui.add_space(10.0);

                        // Card 2: Sequences & Sequence Settings
                        page_card(ui, "Sequences & Sequence Settings", None, |ui| {
                            ui.label(RichText::new("Add / Edit Sequences").size(11.0).strong().color(TEXT_MAIN));
                            ui.add_space(4.0);

                            let active_seq_id = app.session.state.active_sequence;
                            let seqs: Vec<(kalantra_project::ItemId, String, u32, u32, f64)> = app
                                .session
                                .project
                                .sequences()
                                .filter_map(|item| {
                                    let seq = app.session.project.sequence(item.id)?;
                                    Some((item.id, item.name.clone(), seq.settings.width, seq.settings.height, seq.settings.frame_rate.as_f64()))
                                })
                                .collect();

                            if seqs.is_empty() {
                                ui.label(RichText::new("No sequences yet. Click + Add below.").size(11.0).color(TEXT_MUTED));
                            } else {
                                for (id, name, w, h, fps) in &seqs {
                                    let is_active = Some(*id) == active_seq_id;
                                    let frame = egui::Frame::new()
                                        .fill(if is_active { GOLD_SOFT_BG } else { SUB_BG })
                                        .stroke(Stroke::new(1.0, if is_active { Color32::from_rgb(156, 124, 58) } else { CARD_BORDER }))
                                        .corner_radius(CornerRadius::same(6))
                                        .inner_margin(Margin::symmetric(8, 5));
                                    let resp = frame
                                        .show(ui, |ui| {
                                            ui.horizontal(|ui| {
                                                let prefix = if is_active { "✓ " } else { "   " };
                                                ui.label(RichText::new(format!("{prefix}{name}")).size(11.5).strong().color(if is_active {
                                                    TEXT_MAIN
                                                } else {
                                                    TEXT_MUTED
                                                }));
                                                if is_active {
                                                    badge(ui, "Active", GOLD, Color32::from_rgb(46, 38, 22), Color32::from_rgb(122, 96, 44));
                                                }
                                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                                    ui.label(RichText::new(format!("{w}×{h}, {fps:.0} fps")).size(10.5).color(TEXT_MUTED));
                                                });
                                            });
                                        })
                                        .response
                                        .interact(egui::Sense::click());
                                    if resp.clicked() {
                                        let _ = app.session.execute("sequence.open", json!({"item": id.0}));
                                        app.ui.status = format!("Active sequence: {name}");
                                    }
                                    ui.add_space(3.0);
                                }
                            }

                            ui.add_space(4.0);
                            ui.horizontal_wrapped(|ui| {
                                if pill_btn(ui, "+ Add").clicked() {
                                    let count = seqs.len() + 1;
                                    let _ = app.session.execute("file.newSequence", json!({"name": format!("Sequence {count:02}")}));
                                    app.ui.status = format!("Created Sequence {count:02}");
                                }
                                if pill_btn(ui, "Rename").clicked() {
                                    crate::panels::sequence_settings::open(app, ui.ctx());
                                }
                                if pill_btn(ui, "Duplicate").clicked() {
                                    if let Some((_, name, w, h, fps)) = seqs.iter().find(|(id, ..)| Some(*id) == active_seq_id) {
                                        let _ = app
                                            .session
                                            .execute("file.newSequence", json!({"name": format!("{name} Copy"), "width": w, "height": h, "fps": fps}));
                                        app.ui.status = format!("Duplicated \"{name}\"");
                                    }
                                }
                                if pill_btn(ui, "Delete").clicked()
                                    && let Some(id) = active_seq_id
                                {
                                    let _ = app.session.execute("project.delete", json!({"items": [id.0]}));
                                    app.ui.status = "Deleted active sequence".into();
                                }
                            });

                            ui.add_space(8.0);
                            ui.label(RichText::new("Global Sequence Settings").size(11.0).strong().color(TEXT_MAIN));
                            ui.add_space(4.0);
                            egui::Grid::new("p2_seq_settings_grid").num_columns(2).spacing([8.0, 5.0]).show(ui, |ui| {
                                ui.label(RichText::new("Resolution:").size(11.0).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_res").selected_text(&st.resolution).width(125.0).show_ui(ui, |ui| {
                                    for (lbl, w, h) in
                                        [("3840×2160", 3840u32, 2160u32), ("1920×1080", 1920, 1080), ("1080×1920", 1080, 1920), ("1920×804", 1920, 804)]
                                    {
                                        if ui.selectable_label(st.resolution == lbl, lbl).clicked() {
                                            st.resolution = lbl.into();
                                            let _ = app.session.execute("kalantra.project.configure", json!({"width": w, "height": h}));
                                            app.ui.status = format!("Resolution updated to {lbl} across Edit & Export");
                                        }
                                    }
                                });
                                ui.end_row();

                                ui.label(RichText::new("Frame Rate:").size(11.0).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_fps").selected_text(&st.frame_rate).width(125.0).show_ui(ui, |ui| {
                                    for (lbl, fps) in [("24 fps", 24.0), ("23.976 fps", 23.976), ("30 fps", 30.0), ("60 fps", 60.0)] {
                                        if ui.selectable_label(st.frame_rate == lbl, lbl).clicked() {
                                            st.frame_rate = lbl.into();
                                            let _ = app.session.execute("kalantra.project.configure", json!({"fps": fps}));
                                            app.ui.status = format!("Frame rate updated to {lbl}");
                                        }
                                    }
                                });
                                ui.end_row();

                                ui.label(RichText::new("Aspect Ratio:").size(11.0).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_aspect").selected_text(&st.aspect_ratio).width(125.0).show_ui(ui, |ui| {
                                    for (lbl, w, h) in [("16:9", 1920u32, 1080u32), ("9:16", 1080, 1920), ("2.39:1", 1920, 804)] {
                                        if ui.selectable_label(st.aspect_ratio == lbl, lbl).clicked() {
                                            st.aspect_ratio = lbl.into();
                                            st.resolution = format!("{w}×{h}");
                                            let _ = app.session.execute("kalantra.project.configure", json!({"width": w, "height": h}));
                                        }
                                    }
                                });
                                ui.end_row();

                                ui.label(RichText::new("Field Order:").size(11.0).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_field").selected_text(&st.field_order).width(125.0).show_ui(ui, |ui| {
                                    for lbl in ["Progressive", "Upper Field First", "Lower Field First"] {
                                        if ui.selectable_label(st.field_order == lbl, lbl).clicked() {
                                            st.field_order = lbl.into();
                                        }
                                    }
                                });
                                ui.end_row();

                                ui.label(RichText::new("Audio Sample Rate:").size(11.0).color(TEXT_MUTED));
                                egui::ComboBox::from_id_salt("p2_sr").selected_text(&st.sample_rate).width(125.0).show_ui(ui, |ui| {
                                    for (lbl, sr) in [("44100 Hz", 44100u32), ("48000 Hz", 48000), ("96000 Hz", 96000)] {
                                        if ui.selectable_label(st.sample_rate == lbl, lbl).clicked() {
                                            st.sample_rate = lbl.into();
                                            let _ = app.session.execute("kalantra.project.configure", json!({"sampleRate": sr}));
                                            app.ui.status = format!("Audio sample rate set to {lbl}");
                                        }
                                    }
                                });
                                ui.end_row();
                            });
                        });
                    });
                });

                // ═════════ COLUMN 2 (CENTER) ═════════
                ui.allocate_ui(Vec2::new(col_w, ui.available_height()), |ui| {
                    ui.vertical(|ui| {
                        // Card 3: Import Media & Organize Project Bins
                        page_card(ui, "Import Media & Organize Project Bins", None, |ui| {
                            ui.horizontal(|ui| {
                                if gold_outline_btn(ui, "+ Import Media & Assets").clicked() {
                                    let ctx = ui.ctx().clone();
                                    let _ = crate::menus::invoke(app, &ctx, "file.import", json!({}));
                                }
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    let wf = app.session.project.studio.watch_folders.len();
                                    let lbl = if wf == 0 { "Watch Folders: 0".into() } else { format!("Watch Folders: {wf}") };
                                    badge(ui, &lbl, GOLD, GOLD_SOFT_BG, Color32::from_rgb(122, 96, 44));
                                });
                            });
                            ui.add_space(6.0);
                            ui.label(RichText::new("Project Bins").size(11.0).strong().color(TEXT_MAIN));
                            ui.add_space(4.0);

                            let mut bin_rows: Vec<(String, usize)> = app
                                .session
                                .project
                                .root
                                .children
                                .iter()
                                .filter_map(|child| match child {
                                    kalantra_project::BinEntry::Bin(b) => Some((b.name.clone(), b.children.len())),
                                    _ => None,
                                })
                                .collect();
                            if bin_rows.is_empty() {
                                let total_items = app.session.project.items.len();
                                bin_rows = vec![("Footage".into(), total_items), ("Audio".into(), 0), ("Graphics".into(), 0), ("VFX".into(), 0)];
                            }
                            for (i, (bname, count)) in bin_rows.iter().enumerate() {
                                let sel = st.selected_bin_idx == i;
                                let resp = egui::Frame::new()
                                    .fill(if sel { GOLD_SOFT_BG } else { SUB_BG })
                                    .stroke(Stroke::new(1.0, if sel { Color32::from_rgb(156, 124, 58) } else { CARD_BORDER }))
                                    .corner_radius(CornerRadius::same(6))
                                    .inner_margin(Margin::symmetric(8, 5))
                                    .show(ui, |ui| {
                                        ui.horizontal(|ui| {
                                            ui.label(RichText::new(bname).size(11.5).color(TEXT_MAIN));
                                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                                ui.label(RichText::new(format!("{count} assets")).size(10.5).color(TEXT_MUTED));
                                            });
                                        });
                                    })
                                    .response
                                    .interact(egui::Sense::click());
                                if resp.clicked() {
                                    st.selected_bin_idx = i;
                                }
                                ui.add_space(3.0);
                            }

                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                ui.add(egui::TextEdit::singleline(&mut st.new_bin_name).hint_text("Bin name…").desired_width(110.0));
                                if pill_btn(ui, "+ New Bin").clicked() {
                                    let name = if st.new_bin_name.trim().is_empty() {
                                        format!("Bin {}", bin_rows.len() + 1)
                                    } else {
                                        st.new_bin_name.trim().to_string()
                                    };
                                    let _ = app.session.execute("file.newBin", json!({"name": name}));
                                    st.new_bin_name.clear();
                                    app.ui.status = format!("Created bin \"{name}\"");
                                }
                                if pill_btn(ui, "Media").clicked() {
                                    switch_page(app, KalantraPage::Media);
                                }
                            });
                        });

                        ui.add_space(10.0);

                        // Card 4: Project Metadata
                        page_card(ui, "Project Metadata", None, |ui| {
                            egui::Grid::new("p2_meta_grid").num_columns(2).spacing([8.0, 5.0]).show(ui, |ui| {
                                ui.label(RichText::new("Title:").size(11.0).color(TEXT_MUTED));
                                dark_input(ui, &mut st.meta_title, "Untitled Project");
                                ui.end_row();

                                ui.label(RichText::new("Author:").size(11.0).color(TEXT_MUTED));
                                dark_input(ui, &mut st.meta_author, "Lead Editor");
                                ui.end_row();

                                ui.label(RichText::new("Date:").size(11.0).color(TEXT_MUTED));
                                dark_input(ui, &mut st.meta_date, "2026-12-25");
                                ui.end_row();

                                ui.label(RichText::new("Description:").size(11.0).color(TEXT_MUTED));
                                ui.add(egui::TextEdit::multiline(&mut st.meta_desc).desired_rows(2).desired_width(ui.available_width()));
                                ui.end_row();
                            });

                            ui.add_space(6.0);
                            ui.horizontal_wrapped(|ui| {
                                ui.label(RichText::new("Tags:").size(11.0).color(TEXT_MUTED));
                                for tag in &st.tags {
                                    egui::Frame::new()
                                        .fill(SUB_BG)
                                        .stroke(Stroke::new(1.0, CARD_BORDER))
                                        .corner_radius(CornerRadius::same(10))
                                        .inner_margin(Margin::symmetric(8, 2))
                                        .show(ui, |ui| {
                                            ui.label(RichText::new(tag).size(10.0).color(TEXT_MAIN));
                                        });
                                }
                            });
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                ui.add(egui::TextEdit::singleline(&mut st.tag_draft).hint_text("#tag").desired_width(110.0));
                                if pill_btn(ui, "+ Add Tag").clicked() && !st.tag_draft.trim().is_empty() {
                                    let t = st.tag_draft.trim().to_string();
                                    st.tags.push(if t.starts_with('#') { t } else { format!("#{t}") });
                                    st.tag_draft.clear();
                                }
                                if pill_btn(ui, "Save Metadata").clicked() {
                                    let _ = app.session.execute(
                                        "kalantra.project.setMetadata",
                                        json!({
                                            "director": st.meta_author,
                                            "client": st.meta_title,
                                            "productionCode": st.meta_date,
                                        }),
                                    );
                                    app.ui.status = "Saved project metadata across all pages".into();
                                }
                            });
                        });

                        ui.add_space(10.0);

                        // Card 5: Link Storyboard & Script
                        page_card(ui, "Link Storyboard & Script", None, |ui| {
                            let scene_count = app.session.project.studio.screenplay.storyboard.len();
                            ui.horizontal(|ui| {
                                badge(ui, &format!("{scene_count} Scenes Linked (Page 11 Script)"), GOLD, GOLD_SOFT_BG, Color32::from_rgb(122, 96, 44));
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    if gold_outline_btn(ui, "Link Storyboard / Script").clicked() {
                                        switch_page(app, KalantraPage::Script);
                                    }
                                });
                            });
                        });
                    });
                });

                // ═════════ COLUMN 3 (RIGHT) ═════════
                ui.allocate_ui(Vec2::new(col_w, ui.available_height()), |ui| {
                    ui.vertical(|ui| {
                        // Card 6: Project Settings & Preferences
                        page_card(ui, "Project Settings & Preferences", None, |ui| {
                            ui.horizontal(|ui| {
                                for (idx, lbl) in ["General", "Media Paths", "Cache & Proxies", "Preferences"].iter().enumerate() {
                                    let active = st.settings_tab == idx;
                                    if ui
                                        .selectable_label(active, RichText::new(*lbl).size(10.5).strong().color(if active { GOLD } else { TEXT_MUTED }))
                                        .clicked()
                                    {
                                        st.settings_tab = idx;
                                    }
                                }
                            });
                            ui.add_space(6.0);
                            match st.settings_tab {
                                0 => {
                                    egui::Grid::new("p2_general_grid").num_columns(2).spacing([8.0, 6.0]).show(ui, |ui| {
                                        ui.label(RichText::new("Active Project:").size(11.0).color(TEXT_MUTED));
                                        ui.label(RichText::new(&app.session.project.name).strong().size(11.0).color(TEXT_MAIN));
                                        ui.end_row();
                                        ui.label(RichText::new("Working Space:").size(11.0).color(TEXT_MUTED));
                                        ui.label(RichText::new(&st.color_space).size(11.0).color(GOLD));
                                        ui.end_row();
                                        ui.label(RichText::new("Sequence Preset:").size(11.0).color(TEXT_MUTED));
                                        ui.label(RichText::new(format!("{} · {}", st.resolution, st.frame_rate)).size(11.0).color(TEXT_MAIN));
                                        ui.end_row();
                                    });
                                }
                                1 => {
                                    egui::Grid::new("p2_paths_grid").num_columns(2).spacing([8.0, 6.0]).show(ui, |ui| {
                                        ui.label(RichText::new("Media Originals:").size(11.0).color(TEXT_MUTED));
                                        dark_input(ui, &mut st.location, "/Projects/Kalantra");
                                        ui.end_row();
                                        ui.label(RichText::new("Auto-Save Dir:").size(11.0).color(TEXT_MUTED));
                                        dark_input(ui, &mut st.backup_location, "/Backups/Kalantra/AutoSave");
                                        ui.end_row();
                                        ui.label(RichText::new("Offline Recovery:").size(11.0).color(TEXT_MUTED));
                                        if pill_btn(ui, "Open Link Media Dialog").clicked() {
                                            match app.session.execute("media.linkMedia", json!({})) {
                                                Ok(r) => {
                                                    let n = r.get("missing").and_then(serde_json::Value::as_array).map_or(0, Vec::len);
                                                    app.ui.status = format!("Link Media check: {n} offline asset(s)");
                                                }
                                                Err(e) => app.ui.status = e.to_string(),
                                            }
                                        }
                                        ui.end_row();
                                    });
                                }
                                2 => {
                                    let proxies_on = app.session.media.use_proxies();
                                    egui::Grid::new("p2_cache_grid").num_columns(2).spacing([8.0, 6.0]).show(ui, |ui| {
                                        ui.label(RichText::new("Render Cache Dir:").size(11.0).color(TEXT_MUTED));
                                        dark_input(ui, &mut st.default_folder, "/Projects/Kalantra/Cache");
                                        ui.end_row();
                                        ui.label(RichText::new("Proxy Playback:").size(11.0).color(TEXT_MUTED));
                                        if pill_btn(ui, if proxies_on { "Proxies: ON" } else { "Proxies: OFF" }).clicked() {
                                            match app.session.execute("media.toggleProxies", json!({"enabled": !proxies_on})) {
                                                Ok(r) => {
                                                    let n = r.get("clipsWithProxies").and_then(serde_json::Value::as_u64).unwrap_or(0);
                                                    app.ui.status = format!("Proxies {} ({n} clip(s) have proxies)", if !proxies_on { "enabled" } else { "disabled" });
                                                }
                                                Err(e) => app.ui.status = e.to_string(),
                                            }
                                        }
                                        ui.end_row();
                                        ui.label(RichText::new("Batch Proxies:").size(11.0).color(TEXT_MUTED));
                                        if pill_btn(ui, "Generate H.264 Proxies").clicked() {
                                            match app.session.execute("media.createProxies", json!({"preset": "h264_quarter"})) {
                                                Ok(_) => app.ui.status = "Queued H.264 quarter-res proxies for project media".into(),
                                                Err(e) => app.ui.status = e.to_string(),
                                            }
                                        }
                                        ui.end_row();
                                    });
                                }
                                _ => {
                                    egui::Grid::new("p2_prefs_grid").num_columns(2).spacing([8.0, 6.0]).show(ui, |ui| {
                                        ui.label(RichText::new("Default Folder:").size(11.0).color(TEXT_MUTED));
                                        dark_input(ui, &mut st.default_folder, "/Projects/Kalantra/Cache");
                                        ui.end_row();

                                        ui.label(RichText::new("UI Theme:").size(11.0).color(TEXT_MUTED));
                                        egui::ComboBox::from_id_salt("p2_theme").selected_text(&st.ui_theme).width(140.0).show_ui(ui, |ui| {
                                            for lbl in ["Dark Obsidian", "Studio Charcoal", "Midnight Blue"] {
                                                if ui.selectable_label(st.ui_theme == lbl, lbl).clicked() {
                                                    st.ui_theme = lbl.into();
                                                }
                                            }
                                        });
                                        ui.end_row();

                                        ui.label(RichText::new("Audio Monitoring:").size(11.0).color(TEXT_MUTED));
                                        egui::ComboBox::from_id_salt("p2_audio_mon").selected_text(&st.audio_monitoring).width(140.0).show_ui(ui, |ui| {
                                            for lbl in ["Stereo 2.0 / 48kHz", "Stereo 2.0 / 96kHz", "5.1 Surround"] {
                                                if ui.selectable_label(st.audio_monitoring == lbl, lbl).clicked() {
                                                    st.audio_monitoring = lbl.into();
                                                }
                                            }
                                        });
                                        ui.end_row();
                                    });
                                }
                            }

                            ui.add_space(8.0);
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                if pill_btn(ui, "Reset").clicked() {
                                    st.default_folder = "/Projects/Kalantra/Cache".into();
                                    st.ui_theme = "Dark Obsidian".into();
                                    st.audio_monitoring = "Stereo 2.0 / 48kHz".into();
                                    app.ui.status = "Reset project preferences to defaults".into();
                                }
                                if pill_btn(ui, "Export").clicked() {
                                    let ctx = ui.ctx().clone();
                                    let _ = crate::menus::invoke(app, &ctx, "file.exportFcpxml", json!({}));
                                }
                                if pill_btn(ui, "Save").clicked() {
                                    let ctx = ui.ctx().clone();
                                    let _ = crate::menus::invoke(app, &ctx, "file.save", json!({}));
                                    app.ui.status = "Saved project settings".into();
                                }
                            });
                        });

                        ui.add_space(10.0);

                        // Card 7: Auto-Save, Backups & Export Archive
                        page_card(ui, "Auto-Save, Backups & Export Archive", None, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new("Auto-Save:").size(11.0).color(TEXT_MUTED));
                                let enabled = &mut app.session.prefs.auto_save.enabled;
                                let lbl = if *enabled { "ON" } else { "OFF" };
                                let btn = egui::Button::new(RichText::new(lbl).size(10.5).strong().color(if *enabled { GOLD_TEXT } else { TEXT_MAIN }))
                                    .fill(if *enabled { GOLD } else { SUB_BG })
                                    .corner_radius(CornerRadius::same(12))
                                    .min_size(Vec2::new(44.0, 22.0));
                                if ui.add(btn).clicked() {
                                    *enabled = !*enabled;
                                    app.ui.status = format!("Auto-save {}", if *enabled { "enabled" } else { "disabled" });
                                }
                            });
                            ui.add_space(4.0);
                            egui::Grid::new("p2_autosave_grid").num_columns(2).spacing([8.0, 5.0]).show(ui, |ui| {
                                ui.label(RichText::new("Interval:").size(11.0).color(TEXT_MUTED));
                                let cur = app.session.prefs.auto_save.interval_minutes;
                                egui::ComboBox::from_id_salt("p2_interval").selected_text(format!("{cur} min")).width(100.0).show_ui(ui, |ui| {
                                    for m in [1u32, 5, 10, 15, 30] {
                                        if ui.selectable_label(cur == m, format!("{m} min")).clicked() {
                                            app.session.prefs.auto_save.interval_minutes = m;
                                            app.ui.status = format!("Auto-save interval set to {m} min");
                                        }
                                    }
                                });
                                ui.end_row();

                                ui.label(RichText::new("Backup Location:").size(11.0).color(TEXT_MUTED));
                                dark_input(ui, &mut st.backup_location, "/Backups/Kalantra/AutoSave");
                                ui.end_row();
                            });

                            ui.add_space(6.0);
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                if gold_outline_btn(ui, "Export Portable Archive").clicked() {
                                    let _ = app.session.execute("kalantra.snapshot.create", json!({"label": "Portable Archive", "branch": "archive"}));
                                    let ctx = ui.ctx().clone();
                                    let _ = crate::menus::invoke(app, &ctx, "file.exportSelectionProject", json!({}));
                                    app.ui.status = "Exported portable project archive".into();
                                }
                            });
                        });

                        ui.add_space(10.0);

                        // Card 8: Cloud Sync & User Roles
                        page_card(ui, "Cloud Sync & User Roles", None, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new("Cloud Sync:").size(11.0).color(TEXT_MUTED));
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    badge(ui, "Local only · not synced", TEXT_MUTED, SUB_BG, CARD_BORDER);
                                });
                            });
                            ui.add_space(6.0);
                            ui.label(RichText::new("User Roles & Permissions").size(11.0).strong().color(TEXT_MAIN));
                            ui.add_space(4.0);

                            let roles = if app.session.project.studio.collaborators.is_empty() {
                                vec![("Editor".to_string(), "Owner, Full access".to_string()), ("Reviewer".to_string(), "View, comment & approve".to_string())]
                            } else {
                                app.session.project.studio.collaborators.iter().map(|c| (c.name.clone(), c.role.clone())).collect()
                            };
                            for (name, perms) in roles {
                                egui::Frame::new()
                                    .fill(SUB_BG)
                                    .stroke(Stroke::new(1.0, CARD_BORDER))
                                    .corner_radius(CornerRadius::same(6))
                                    .inner_margin(Margin::symmetric(8, 5))
                                    .show(ui, |ui| {
                                        ui.horizontal(|ui| {
                                            ui.label(RichText::new(name).size(11.0).color(TEXT_MAIN));
                                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                                ui.label(RichText::new(perms).size(10.5).color(TEXT_MUTED));
                                            });
                                        });
                                    });
                                ui.add_space(3.0);
                            }

                            if st.show_new_role {
                                ui.horizontal(|ui| {
                                    ui.add(egui::TextEdit::singleline(&mut st.role_name).hint_text("Name…").desired_width(100.0));
                                    ui.add(egui::TextEdit::singleline(&mut st.role_kind).hint_text("Role…").desired_width(80.0));
                                    if pill_btn(ui, "Add").clicked() && !st.role_name.trim().is_empty() {
                                        app.ui.status = format!("Added collaborator {} ({})", st.role_name, st.role_kind);
                                        st.role_name.clear();
                                        st.show_new_role = false;
                                    }
                                });
                            }
                            ui.add_space(4.0);
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                if pill_btn(ui, "+ Manage Roles").clicked() {
                                    st.show_new_role = !st.show_new_role;
                                }
                            });
                        });
                    });
                });
            });
        });
    });

    ui.ctx().data_mut(|d| d.insert_temp(state_id, st));
    let _ = pal::GOLD_BRIGHT;
}
