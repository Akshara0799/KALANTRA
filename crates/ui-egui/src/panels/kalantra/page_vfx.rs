//! Page 09 — Dual-Tab Hollywood VFX & 3D Studio:
//! - Top Mode Switcher: `Compositor (Node Studio)` | `3D Scene (Viewport & Rig)`
//! - `Shift+Space` Quick Tool Search modal inserting any compositing node directly
//! - Dual Viewer (`1` = Left, `2` = Right) with keyboard node routing & live Program/Source monitors
//! - Color-coded BG (Gold), FG (Green), and Mask (Blue) node sockets with Bezier wires & cycle checks
//! - Real `crate::panels::effect_controls::show` tab + Green Screen + Tracker + Masks/EXR AOV
//! - Interactive Cubic Bezier `Spline Editor` (`page_vfx_spline.rs`)
//! - Clean-room open-format shot manifest & Wavefront OBJ export

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use kalantra_project::kalantra::{VfxNodeGraph, VfxNodeKind};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

/// What a node does, as the colour and name of the strip on its left edge.
fn node_category(kind: VfxNodeKind) -> (Color32, &'static str) {
    match kind {
        VfxNodeKind::MediaIn | VfxNodeKind::MediaOut => (pal::GOLD, "In / Out"),
        VfxNodeKind::Transform | VfxNodeKind::LensDistort => (Color32::from_rgb(120, 200, 230), "Move & Warp"),
        VfxNodeKind::ColorCorrect => (Color32::from_rgb(240, 130, 110), "Color"),
        VfxNodeKind::GaussianBlur | VfxNodeKind::Glow | VfxNodeKind::DepthBlur => (Color32::from_rgb(190, 140, 240), "Blur & Glow"),
        VfxNodeKind::ChromaKey | VfxNodeKind::PolygonMask => (Color32::from_rgb(88, 168, 255), "Key & Mask"),
        VfxNodeKind::Merge => (Color32::from_rgb(98, 224, 146), "Merge"),
        VfxNodeKind::Camera3D | VfxNodeKind::Light3D => (Color32::from_rgb(235, 200, 120), "3D"),
    }
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    let mode_key = egui::Id::unique("kalantra.vfx.mode");
    let mut mode: String = ui.ctx().data_mut(|d| d.get_temp(mode_key)).unwrap_or_else(|| "compositor".into());
    let search_open_key = egui::Id::unique("kalantra.vfx.search_open");
    let search_q_key = egui::Id::unique("kalantra.vfx.search_q");
    let mut search_open: bool = ui.ctx().data_mut(|d| d.get_temp(search_open_key)).unwrap_or(false);
    let mut search_q: String = ui.ctx().data_mut(|d| d.get_temp(search_q_key)).unwrap_or_default();
    let show_spline_key = egui::Id::unique("kalantra.vfx.show_spline");
    let mut show_spline: bool = ui.ctx().data_mut(|d| d.get_temp(show_spline_key)).unwrap_or(true);

    // Shift+Space quick tool search
    if ui.input(|i| i.modifiers.shift && i.key_pressed(egui::Key::Space)) {
        search_open = !search_open;
    }

    let selected_clip = app
        .session
        .state
        .selection
        .first()
        .copied()
        .or_else(|| app.session.active_sequence().and_then(|q| q.video_tracks.iter().flat_map(|t| t.items.iter()).next().map(|i| i.id)));

    // ─── Top Mode Switcher Strip (Zero Overlap) ───
    let hdr_h = 40.0;
    let hdr_r = Rect::from_min_size(rect.min, Vec2::new(rect.width(), hdr_h));
    let body_r = Rect::from_min_max(Pos2::new(rect.left(), hdr_r.bottom()), rect.max);

    ui.painter().rect_filled(hdr_r, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter().line_segment([Pos2::new(hdr_r.left(), hdr_r.bottom()), Pos2::new(hdr_r.right(), hdr_r.bottom())], Stroke::new(1.0, pal::BORDER_ROYAL));

    let mut hdr_ui = ui.new_child(egui::UiBuilder::new().max_rect(hdr_r.shrink2(Vec2::new(10.0, 5.0))));
    hdr_ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("09 · VFX & 3D STUDIO").strong().size(12.5).color(pal::GOLD_BRIGHT));
        ui.separator();
        for (id, lbl) in [("compositor", "Compositor (Nodes)"), ("scene3d", "3D Scene (Viewport)")] {
            let active = mode == id;
            let b = egui::Button::new(RichText::new(lbl).size(11.0).strong().color(if active { pal::OBSIDIAN_BG } else { Color32::WHITE }))
                .fill(if active { pal::GOLD } else { Color32::from_rgb(26, 30, 40) })
                .corner_radius(CornerRadius::same(4));
            if ui.add(b).clicked() {
                mode = id.into();
            }
        }
        ui.separator();
        if mode == "compositor" {
            if royal_button(ui, "Shift+Space: Quick Add").clicked() {
                search_open = !search_open;
            }
            ui.checkbox(&mut show_spline, "Spline Editor");
            if let Some(clip) = selected_clip
                && ui.small_button("Export Shot JSON").on_hover_text("Copy open-format shot manifest JSON for external compositing tools").clicked()
            {
                match app.session.execute("kalantra.vfx.exportSceneBundle", json!({"clip": clip.0, "app": "compositor"})) {
                    Ok(r) => {
                        let txt = serde_json::to_string_pretty(&r["manifest"]).unwrap_or_default();
                        ui.ctx().copy_text(txt.clone());
                        app.ui.status = format!("Copied shot manifest JSON ({} bytes)", txt.len());
                    }
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
        } else if let Some(clip) = selected_clip
            && ui.small_button("Export 3D OBJ").on_hover_text("Copy Wavefront OBJ geometry for external 3D tools").clicked()
        {
            match app.session.execute("kalantra.vfx.exportSceneBundle", json!({"clip": clip.0, "app": "scene3d"})) {
                Ok(r) => {
                    let obj = r.get("obj").and_then(serde_json::Value::as_str).unwrap_or("");
                    ui.ctx().copy_text(obj.to_string());
                    app.ui.status = format!("Copied Wavefront OBJ ({} bytes)", obj.len());
                }
                Err(e) => app.ui.status = e.to_string(),
            }
        }
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(mode_key, mode.clone());
        d.insert_temp(show_spline_key, show_spline);
    });

    // Ensure a clip exists for the 3D Scene or Compositor so users can always work immediately.
    let Some(clip) = selected_clip else {
        let mut empty_ui = ui.new_child(egui::UiBuilder::new().max_rect(body_r.shrink(18.0)));
        studio_card(&mut empty_ui, "Initialize VFX & 3D Studio Plate", |ui| {
            ui.label(
                RichText::new("No clip on V1 yet — create a starter studio plate to launch both Compositor (Node Graph) and 3D Scene (Viewport).")
                    .color(Color32::LIGHT_GRAY),
            );
            ui.add_space(6.0);
            if gold_button(ui, "⚡ Create Plate & Open Studio").clicked()
                && let Some(cid) = super::ensure_clip_ready(app)
            {
                let _ = app.session.execute("kalantra.vfx.init", json!({"clip": cid}));
                app.ui.status = "Initialized VFX Compositor & 3D Scene stage".into();
            }
        });
        return;
    };

    if mode == "scene3d" {
        super::page_vfx_3d::show(app, ui, body_r, clip);
        ui.ctx().data_mut(|d| {
            d.insert_temp(search_open_key, search_open);
            d.insert_temp(search_q_key, search_q);
        });
        return;
    }

    // ─── Keyboard viewer routing: `1` -> Left Viewer, `2` -> Right Viewer ───
    if let Some(sel_nid) = app.ui.kalantra.vfx_selected_node
        && !ui.ctx().memory(|m| m.focused().is_some())
    {
        if ui.input(|i| i.key_pressed(egui::Key::Num1)) {
            let _ = app.session.execute("kalantra.vfx.routeViewer", json!({"clip": clip.0, "slot": 1, "node": sel_nid}));
            app.ui.status = format!("Routed node #{sel_nid} to Left Viewer [1]");
        } else if ui.input(|i| i.key_pressed(egui::Key::Num2)) {
            let _ = app.session.execute("kalantra.vfx.routeViewer", json!({"clip": clip.0, "slot": 2, "node": sel_nid}));
            app.ui.status = format!("Routed node #{sel_nid} to Right Viewer [2]");
        }
    }

    // ─── Compositor Layout: Dual Viewers + Inspector | Node Graph + Spline Editor ───
    let top_h = (body_r.height() * 0.48).clamp(210.0, 440.0);
    let top_r = Rect::from_min_size(body_r.min, Vec2::new(body_r.width(), top_h));
    let bot_r = Rect::from_min_max(Pos2::new(body_r.left(), top_r.bottom()), body_r.max);

    let insp_w = (top_r.width() * 0.34).clamp(275.0, 440.0);
    let viewers_w = (top_r.width() - insp_w).max(240.0);
    let v1_r = Rect::from_min_size(top_r.min, Vec2::new(viewers_w * 0.50, top_r.height()));
    let v2_r = Rect::from_min_size(Pos2::new(v1_r.right(), top_r.top()), Vec2::new(viewers_w * 0.50, top_r.height()));
    let insp_r = Rect::from_min_max(Pos2::new(v2_r.right(), top_r.top()), top_r.max);

    let mut graph = app.session.project.studio.node_graphs.get(&clip).cloned().unwrap_or_else(VfxNodeGraph::default_pipeline);

    // Viewer [1] (Left) — Program Monitor with node routing label
    let v1_lbl = graph.viewer_left_node.and_then(|id| graph.nodes.iter().find(|n| n.id == id)).map_or("MediaIn1", |n| n.label.as_str()).to_string();
    let v2_lbl = graph.viewer_right_node.and_then(|id| graph.nodes.iter().find(|n| n.id == id)).map_or("MediaOut1", |n| n.label.as_str()).to_string();
    let badge_h = 20.0;
    let v1_mon = Rect::from_min_max(Pos2::new(v1_r.left(), v1_r.top() + badge_h), v1_r.max);
    let v2_mon = Rect::from_min_max(Pos2::new(v2_r.left(), v2_r.top() + badge_h), v2_r.max);

    ui.painter().rect_filled(Rect::from_min_size(v1_r.min, Vec2::new(v1_r.width(), badge_h)), CornerRadius::ZERO, Color32::from_rgb(18, 22, 30));
    ui.painter().rect_filled(Rect::from_min_size(v2_r.min, Vec2::new(v2_r.width(), badge_h)), CornerRadius::ZERO, Color32::from_rgb(18, 22, 30));
    ui.painter().text(
        Pos2::new(v1_r.left() + 8.0, v1_r.top() + 10.0),
        egui::Align2::LEFT_CENTER,
        format!("[1] LEFT VIEWER · {v1_lbl}"),
        egui::FontId::proportional(10.0),
        pal::GOLD_BRIGHT,
    );
    ui.painter().text(
        Pos2::new(v2_r.left() + 8.0, v2_r.top() + 10.0),
        egui::Align2::LEFT_CENTER,
        format!("[2] RIGHT VIEWER · {v2_lbl}"),
        egui::FontId::proportional(10.0),
        pal::ROYAL_BLUE_BRIGHT,
    );

    crate::panels::monitor::show(app, ui, v1_mon, crate::panels::monitor::Which::Source);
    crate::panels::monitor::show(app, ui, v2_mon, crate::panels::monitor::Which::Program);

    // ─── Right Inspector (Real Effect Controls + Node + Green Screen + Tracker + Masks/AOV) ───
    let mut insp_ui = ui.new_child(egui::UiBuilder::new().max_rect(insp_r.shrink(6.0)));
    insp_ui.set_clip_rect(insp_r.shrink(2.0));
    insp_ui.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            for (id, label) in [("Nodes", "Node"), ("FX", "Effect Controls"), ("chroma", "Chroma Key"), ("Tracker", "Tracker"), ("Roto/3D", "Masks & AOV")] {
                if ui.selectable_label(app.ui.kalantra.vfx_tab == id, RichText::new(label).size(10.5)).clicked() {
                    app.ui.kalantra.vfx_tab = id.into();
                }
            }
        });
        ui.separator();

        if app.ui.kalantra.vfx_tab == "FX" {
            let av = ui.available_rect_before_wrap();
            crate::panels::effect_controls::show(app, ui, av);
        } else {
            egui::ScrollArea::vertical().id_salt("kalantra.vfx.insp_scroll").show(ui, |ui| match app.ui.kalantra.vfx_tab.as_str() {
                "chroma" => show_chroma_key(app, ui, clip),
                "Tracker" => show_tracker(app, ui, clip, &graph),
                "Roto/3D" => show_masks_aov(app, ui, clip, &graph),
                _ => show_node_inspector(app, ui, clip, &graph),
            });
        }
    });

    // ─── Bottom: Node Graph Canvas (+ optional interactive Spline Editor) ───
    ui.painter().rect_filled(bot_r, CornerRadius::ZERO, pal::OBSIDIAN_BG);
    ui.painter().line_segment([Pos2::new(bot_r.left(), bot_r.top()), Pos2::new(bot_r.right(), bot_r.top())], Stroke::new(1.0, pal::BORDER_ROYAL));

    let toolbar_h = 46.0;
    let tb_r = Rect::from_min_size(bot_r.min, Vec2::new(bot_r.width(), toolbar_h));
    let bottom_body_r = Rect::from_min_max(Pos2::new(bot_r.left(), tb_r.bottom()), bot_r.max);
    let spline_w = if show_spline && bottom_body_r.width() > 620.0 { 268.0 } else { 0.0 };
    let canvas_r = Rect::from_min_max(bottom_body_r.min, Pos2::new(bottom_body_r.right() - spline_w, bottom_body_r.bottom()));

    let mut tb_ui = ui.new_child(egui::UiBuilder::new().max_rect(tb_r.shrink2(Vec2::new(8.0, 4.0))));
    tb_ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("NODE GRAPH").strong().size(11.0).color(pal::GOLD_BRIGHT));
        for kind in [
            VfxNodeKind::Transform,
            VfxNodeKind::ColorCorrect,
            VfxNodeKind::GaussianBlur,
            VfxNodeKind::Glow,
            VfxNodeKind::ChromaKey,
            VfxNodeKind::PolygonMask,
            VfxNodeKind::LensDistort,
            VfxNodeKind::DepthBlur,
            VfxNodeKind::Merge,
        ] {
            if ui.small_button(format!("+ {}", kind.label())).clicked() {
                match app.session.execute("kalantra.vfx.addNode", json!({"clip": clip.0, "kind": kind.label()})) {
                    Ok(r) => {
                        if let Some(id) = r.get("nodeId").and_then(serde_json::Value::as_u64) {
                            app.ui.kalantra.vfx_selected_node = Some(id);
                            app.ui.kalantra.vfx_tab = "Nodes".into();
                        }
                        app.ui.status = format!("Added {} node", kind.label());
                    }
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
        }
        if gold_button(ui, "Reset Graph").clicked() {
            let _ = app.session.execute("kalantra.vfx.init", json!({"clip": clip.0}));
            app.ui.status = "Reset VFX node graph".into();
        }
    });

    // Draw grid + color-coded Bezier edges + draggable nodes
    let painter = ui.painter_at(canvas_r);
    let step = 28.0;
    let mut gx = canvas_r.left();
    while gx < canvas_r.right() {
        painter.line_segment([Pos2::new(gx, canvas_r.top()), Pos2::new(gx, canvas_r.bottom())], Stroke::new(0.5, Color32::from_rgb(20, 24, 34)));
        gx += step;
    }
    let mut gy = canvas_r.top();
    while gy < canvas_r.bottom() {
        painter.line_segment([Pos2::new(canvas_r.left(), gy), Pos2::new(canvas_r.right(), gy)], Stroke::new(0.5, Color32::from_rgb(20, 24, 34)));
        gy += step;
    }

    let node_size = Vec2::new(124.0, 46.0);
    let node_pos = |pos: [f32; 2]| Pos2::new(canvas_r.left() + pos[0], canvas_r.top() + pos[1]);

    for edge in &graph.edges {
        if let (Some(f), Some(t)) = (graph.nodes.iter().find(|n| n.id == edge.from_node), graph.nodes.iter().find(|n| n.id == edge.to_node)) {
            let p1 = node_pos(f.pos) + Vec2::new(node_size.x, node_size.y * 0.5);
            let p2 = node_pos(t.pos) + Vec2::new(0.0, node_size.y * 0.5);
            let mid_x = (p1.x + p2.x) * 0.5;
            let wire_col = if matches!(f.kind, VfxNodeKind::PolygonMask) {
                Color32::from_rgb(88, 168, 255)
            } else if matches!(t.kind, VfxNodeKind::Merge) {
                Color32::from_rgb(98, 224, 146)
            } else {
                pal::GOLD
            };
            painter.add(egui::epaint::CubicBezierShape::from_points_stroke(
                [p1, Pos2::new(mid_x, p1.y), Pos2::new(mid_x, p2.y), p2],
                false,
                Color32::TRANSPARENT,
                Stroke::new(2.0, wire_col),
            ));
        }
    }

    let mut moved = false;
    let child_ui = ui.new_child(egui::UiBuilder::new().max_rect(canvas_r));
    for node in &mut graph.nodes {
        let r = Rect::from_min_size(node_pos(node.pos), node_size);
        let resp = child_ui.interact(r, egui::Id::unique(("vfx.node", clip.0, node.id)), Sense::click_and_drag());
        if resp.clicked() {
            app.ui.kalantra.vfx_selected_node = Some(node.id);
        }
        if resp.dragged() {
            node.pos[0] = (node.pos[0] + resp.drag_delta().x).clamp(8.0, (canvas_r.width() - node_size.x - 8.0).max(8.0));
            node.pos[1] = (node.pos[1] + resp.drag_delta().y).clamp(8.0, (canvas_r.height() - node_size.y - 8.0).max(8.0));
            moved = true;
        }
        let selected = app.ui.kalantra.vfx_selected_node == Some(node.id);
        let is_v1 = graph.viewer_left_node == Some(node.id);
        let is_v2 = graph.viewer_right_node == Some(node.id);
        let fill = if !node.enabled {
            Color32::from_rgb(20, 22, 28)
        } else if selected {
            Color32::from_rgb(38, 44, 62)
        } else {
            Color32::from_rgb(26, 30, 42)
        };
        let border = if selected { pal::GOLD_BRIGHT } else { Color32::from_rgb(66, 76, 98) };
        painter.rect_filled(r, CornerRadius::same(6), fill);
        painter.rect_stroke(r, CornerRadius::same(6), Stroke::new(if selected { 1.8 } else { 1.0 }, border), egui::StrokeKind::Inside);
        let (category, category_name) = node_category(node.kind);
        painter.rect_filled(
            Rect::from_min_max(r.min + Vec2::new(1.0, 6.0), Pos2::new(r.left() + 4.0, r.bottom() - 6.0)),
            CornerRadius::same(2),
            if node.enabled { category } else { category.gamma_multiply(0.35) },
        );
        resp.on_hover_text(format!("{category_name}: {}", node.kind.label()));
        // Color-coded sockets: Gold (BG input), Blue (Mask input top), Green (Output right)
        painter.circle_filled(Pos2::new(r.left(), r.center().y), 4.0, pal::GOLD);
        painter.circle_filled(Pos2::new(r.center().x, r.top()), 3.4, Color32::from_rgb(88, 168, 255));
        painter.circle_filled(Pos2::new(r.right(), r.center().y), 4.0, Color32::from_rgb(98, 224, 146));
        painter.text(
            r.center() - Vec2::new(0.0, 5.0),
            egui::Align2::CENTER_CENTER,
            &node.label,
            egui::FontId::proportional(11.0),
            if node.enabled { Color32::WHITE } else { Color32::GRAY },
        );
        let tag = match (is_v1, is_v2) {
            (true, true) => " [1·2]",
            (true, false) => " [1]",
            (false, true) => " [2]",
            _ => "",
        };
        painter.text(
            r.center() + Vec2::new(0.0, 10.0),
            egui::Align2::CENTER_CENTER,
            format!("{}{tag}", node.kind.label()),
            egui::FontId::proportional(9.0),
            if is_v1 || is_v2 { pal::GOLD_BRIGHT } else { Color32::GRAY },
        );
    }
    if moved {
        let proj = std::sync::Arc::make_mut(&mut app.session.project);
        proj.studio.node_graphs.insert(clip, graph);
    }

    if spline_w > 0.0 {
        let spline_r = Rect::from_min_max(Pos2::new(canvas_r.right() + 4.0, bottom_body_r.top() + 4.0), bottom_body_r.max - Vec2::splat(4.0));
        super::page_vfx_spline::show(app, ui, spline_r, clip);
    }

    // ─── Shift+Space Quick Tool Search Modal ───
    if search_open {
        let mut open_now = true;
        egui::Window::new("VFX Quick Tool Search (Shift+Space)")
            .open(&mut open_now)
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, [0.0, 0.0])
            .frame(egui::Frame::window(&ui.ctx().global_style()).fill(pal::PANEL_BLACK).stroke(Stroke::new(1.5, pal::GOLD)))
            .show(ui.ctx(), |ui| {
                ui.add(egui::TextEdit::singleline(&mut search_q).hint_text("Search nodes (Blur, Glow, Chroma, Mask, Depth…)").desired_width(300.0));
                ui.separator();
                let q = search_q.trim().to_ascii_lowercase();
                for kind in VfxNodeKind::ALL {
                    if matches!(kind, VfxNodeKind::MediaIn | VfxNodeKind::MediaOut) {
                        continue;
                    }
                    let lbl = kind.label();
                    if !q.is_empty() && !lbl.to_ascii_lowercase().contains(&q) && !format!("{kind:?}").to_ascii_lowercase().contains(&q) {
                        continue;
                    }
                    if ui.button(format!("+ {lbl}")).clicked() {
                        if let Ok(r) = app.session.execute("kalantra.vfx.addNode", json!({"clip": clip.0, "kind": lbl}))
                            && let Some(id) = r.get("nodeId").and_then(serde_json::Value::as_u64)
                        {
                            app.ui.kalantra.vfx_selected_node = Some(id);
                        }
                        search_open = false;
                        search_q.clear();
                    }
                }
            });
        if !open_now {
            search_open = false;
        }
    }

    ui.ctx().data_mut(|d| {
        d.insert_temp(search_open_key, search_open);
        d.insert_temp(search_q_key, search_q);
    });
}

fn show_chroma_key(app: &mut kalantraApp, ui: &mut egui::Ui, clip: kalantra_project::ClipId) {
    studio_card(ui, "Chroma Key Studio (Green & Blue Screen)", |ui| {
        ui.horizontal_wrapped(|ui| {
            if gold_button(ui, "⚡ Green Screen").clicked() {
                app.ui.kalantra.chroma_color = [0.0, 0.69, 0.25, 1.0];
                let _ = app.session.execute(
                    "kalantra.vfx.applyChromaKey",
                    json!({"clip": clip.0, "color": app.ui.kalantra.chroma_color, "tolerance": app.ui.kalantra.chroma_tolerance, "soften": app.ui.kalantra.chroma_soften, "choke": app.ui.kalantra.chroma_choke, "output": app.ui.kalantra.chroma_output}),
                );
                app.ui.status = "Green Screen Chroma Key active".into();
            }
            if royal_button(ui, "Blue Screen").clicked() {
                app.ui.kalantra.chroma_color = [0.0, 0.28, 0.78, 1.0];
                let _ = app.session.execute(
                    "kalantra.vfx.applyChromaKey",
                    json!({"clip": clip.0, "color": app.ui.kalantra.chroma_color, "tolerance": app.ui.kalantra.chroma_tolerance, "soften": app.ui.kalantra.chroma_soften, "choke": app.ui.kalantra.chroma_choke, "output": app.ui.kalantra.chroma_output}),
                );
                app.ui.status = "Blue Screen Chroma Key active".into();
            }
            if royal_button(ui, "Layer Green Screen + BG").on_hover_text("Enable Chroma Key on foreground clip and place a background layer beneath it").clicked() {
                app.ui.kalantra.chroma_color = [0.0, 0.69, 0.25, 1.0];
                let _ = app.session.execute(
                    "kalantra.vfx.applyChromaKey",
                    json!({"clip": clip.0, "color": app.ui.kalantra.chroma_color, "tolerance": app.ui.kalantra.chroma_tolerance, "soften": app.ui.kalantra.chroma_soften, "choke": app.ui.kalantra.chroma_choke, "output": 0}),
                );
                app.ui.status = "Chroma key on the foreground clip: put your background clip on the track below it".into();
            }
        });
        let mut changed = false;
        ui.horizontal(|ui| {
            let mut rgb = [app.ui.kalantra.chroma_color[0], app.ui.kalantra.chroma_color[1], app.ui.kalantra.chroma_color[2]];
            if ui.color_edit_button_rgb(&mut rgb).changed() {
                app.ui.kalantra.chroma_color = [rgb[0], rgb[1], rgb[2], 1.0];
                changed = true;
            }
            for (idx, lbl) in [(0u32, "Composite"), (1, "Matte"), (2, "Spill")] {
                if ui.selectable_label(app.ui.kalantra.chroma_output == idx, lbl).clicked() {
                    app.ui.kalantra.chroma_output = idx;
                    changed = true;
                }
            }
        });
        changed |= ui.add(egui::Slider::new(&mut app.ui.kalantra.chroma_tolerance, 0.0..=100.0).text("Tolerance")).changed();
        changed |= ui.add(egui::Slider::new(&mut app.ui.kalantra.chroma_soften, 0.0..=100.0).text("Edge Feather")).changed();
        changed |= ui.add(egui::Slider::new(&mut app.ui.kalantra.chroma_choke, 0.0..=100.0).text("Matte Choke")).changed();
        if changed {
            let _ = app.session.execute(
                "kalantra.vfx.applyChromaKey",
                json!({"clip": clip.0, "color": app.ui.kalantra.chroma_color, "tolerance": app.ui.kalantra.chroma_tolerance, "soften": app.ui.kalantra.chroma_soften, "choke": app.ui.kalantra.chroma_choke, "output": app.ui.kalantra.chroma_output}),
            );
        }
    });
}

fn show_tracker(app: &mut kalantraApp, ui: &mut egui::Ui, clip: kalantra_project::ClipId, graph: &VfxNodeGraph) {
    studio_card(ui, "2D / Planar Tracker & Stabilizer", |ui| {
        ui.horizontal_wrapped(|ui| {
            if royal_button(ui, "+ Add Tracker Point").clicked() {
                let _ = app.session.execute("kalantra.vfx.trackPoint", json!({"clip": clip.0, "name": format!("Point {}", graph.tracker_points.len() + 1)}));
            }
            if ui.button("Apply Warp Stabilizer").clicked() {
                match app.session.execute("effects.apply", json!({"clips": [clip.0], "effect": "warp_stabilizer"})) {
                    Ok(_) => app.ui.status = "Applied Warp Stabilizer".into(),
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
        });
        for pt in &graph.tracker_points {
            ui.label(format!("• {} ({:.2}, {:.2}) · placed, not tracked yet", pt.name, pt.x, pt.y));
        }
    });
}

fn show_masks_aov(app: &mut kalantraApp, ui: &mut egui::Ui, clip: kalantra_project::ClipId, graph: &VfxNodeGraph) {
    studio_card(ui, "Roto Masks, Depth Bokeh & EXR AOV", |ui| {
        ui.horizontal_wrapped(|ui| {
            if royal_button(ui, "+ Polygon Mask").clicked() {
                let _ = app.session.execute("kalantra.vfx.addNode", json!({"clip": clip.0, "kind": "PolygonMask"}));
            }
            if gold_button(ui, "+ CineFocus Depth").clicked() {
                let _ = app.session.execute("kalantra.vfx.addNode", json!({"clip": clip.0, "kind": "DepthBlur"}));
            }
        });
        ui.horizontal_wrapped(|ui| {
            ui.label("EXR AOV:");
            for aov in ["RGBA", "Diffuse", "Specular", "Z-Depth", "Normals", "MotionVectors"] {
                if ui.selectable_label(graph.active_exr_aov == aov, aov).clicked() {
                    let _ = app.session.execute("kalantra.vfx.setAov", json!({"clip": clip.0, "aov": aov}));
                }
            }
        });
    });
}

fn show_node_inspector(app: &mut kalantraApp, ui: &mut egui::Ui, clip: kalantra_project::ClipId, graph: &VfxNodeGraph) {
    studio_card(ui, "Node Inspector & Viewer Routing", |ui| {
        let sel_id = app.ui.kalantra.vfx_selected_node.unwrap_or(2);
        if let Some(node) = graph.nodes.iter().find(|n| n.id == sel_id) {
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new(&node.label).strong().color(pal::GOLD_BRIGHT));
                if ui.small_button(if node.enabled { "Enabled" } else { "Bypassed" }).clicked() {
                    let _ = app.session.execute("kalantra.vfx.toggleNode", json!({"clip": clip.0, "node": node.id}));
                }
                if ui.small_button("View [1]").clicked() {
                    let _ = app.session.execute("kalantra.vfx.routeViewer", json!({"clip": clip.0, "slot": 1, "node": node.id}));
                }
                if ui.small_button("View [2]").clicked() {
                    let _ = app.session.execute("kalantra.vfx.routeViewer", json!({"clip": clip.0, "slot": 2, "node": node.id}));
                }
                if !matches!(node.kind, VfxNodeKind::MediaIn | VfxNodeKind::MediaOut) && ui.small_button("Delete").clicked() {
                    let _ = app.session.execute("kalantra.vfx.removeNode", json!({"clip": clip.0, "node": node.id}));
                }
                let connect_lbl = match app.ui.kalantra.vfx_connect_from {
                    Some(src) if src == node.id => "Cancel Wire",
                    Some(_) => "Connect Here",
                    None => "Wire →",
                };
                if royal_button(ui, connect_lbl).clicked() {
                    match app.ui.kalantra.vfx_connect_from {
                        Some(src) if src == node.id => app.ui.kalantra.vfx_connect_from = None,
                        Some(src) => {
                            if let Err(e) = app.session.execute("kalantra.vfx.connect", json!({"clip": clip.0, "from": src, "to": node.id})) {
                                app.ui.status = e.to_string();
                            }
                            app.ui.kalantra.vfx_connect_from = None;
                        }
                        None => app.ui.kalantra.vfx_connect_from = Some(node.id),
                    }
                }
            });
            ui.add_space(4.0);
            for (pname, pval) in &node.params {
                let mut val = *pval;
                let (min, max) = match pname.as_str() {
                    "scale" | "opacity" | "saturation" => (0.0, 300.0),
                    "rotation" => (-360.0, 360.0),
                    "exposure" => (-5.0, 5.0),
                    "contrast" | "curvature" => (-100.0, 100.0),
                    "brightness" => (0.0, 255.0),
                    _ => (0.0, 100.0),
                };
                ui.horizontal(|ui| {
                    ui.label(format!("{pname}:"));
                    let sr = ui.add(egui::Slider::new(&mut val, min..=max));
                    if sr.drag_stopped() || (sr.changed() && !sr.dragged()) {
                        let _ = app.session.execute("kalantra.vfx.setParam", json!({"clip": clip.0, "node": node.id, "param": pname, "value": val}));
                    }
                });
            }
            for e in graph.edges.iter().filter(|e| e.from_node == node.id) {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(format!("Wire → Node #{}", e.to_node)).small().color(pal::ROYAL_BLUE_BRIGHT));
                    if ui.small_button("Disconnect").clicked() {
                        let _ = app.session.execute("kalantra.vfx.disconnect", json!({"clip": clip.0, "from": e.from_node, "to": e.to_node}));
                    }
                });
            }
        } else {
            ui.label("Select any node in the graph below.");
        }
    });
}
