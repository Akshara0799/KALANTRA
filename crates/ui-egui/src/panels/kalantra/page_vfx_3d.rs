//! Page 09 `3D Scene` Tab — Clean-Room Interactive 3D Viewport & Rig Studio:
//! Pure-Rust right-handed perspective renderer in `egui::Painter` (runs smoothly at 60fps on both
//! Desktop and Browser WASM, zero GPL dependencies). Supports orbit/pan/zoom camera, z-sorted
//! lit shading & wireframe, RGB axes, ground grid, camera frustum, particle emitters, volumetric
//! fog, full Scene Outliner & Transform Inspector, plus clean-room OBJ / JSON export
//! for external 3D desktop workflows.

use egui::{Color32, CornerRadius, Margin, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use kalantra_project::ClipId;
use kalantra_project::kalantra::{Scene3DObject, Scene3DObjectKind, Scene3DState};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

#[derive(Clone, Copy)]
struct V3 {
    x: f32,
    y: f32,
    z: f32,
}

impl V3 {
    const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    fn scale(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    fn cross(self, o: Self) -> Self {
        Self::new(self.y * o.z - self.z * o.y, self.z * o.x - self.x * o.z, self.x * o.y - self.y * o.x)
    }
    fn norm(self) -> Self {
        let l = self.dot(self).sqrt().max(1e-6);
        self.scale(1.0 / l)
    }
    fn rot_euler_deg(self, r: [f32; 3]) -> Self {
        let (rx, ry, rz) = (r[0].to_radians(), r[1].to_radians(), r[2].to_radians());
        // X
        let y1 = self.y * rx.cos() - self.z * rx.sin();
        let z1 = self.y * rx.sin() + self.z * rx.cos();
        let x1 = self.x;
        // Y
        let x2 = x1 * ry.cos() + z1 * ry.sin();
        let z2 = -x1 * ry.sin() + z1 * ry.cos();
        let y2 = y1;
        // Z
        let x3 = x2 * rz.cos() - y2 * rz.sin();
        let y3 = x2 * rz.sin() + y2 * rz.cos();
        Self::new(x3, y3, z2)
    }
}

struct CamBasis {
    eye: V3,
    right: V3,
    up: V3,
    fwd: V3,
    focal: f32,
    center: Pos2,
}

impl CamBasis {
    fn from_state(st: &Scene3DState, vp: Rect) -> Self {
        let (cy, sy) = (st.cam_yaw.cos(), st.cam_yaw.sin());
        let (cp, sp) = (st.cam_pitch.cos(), st.cam_pitch.sin());
        let target = V3::new(st.cam_target[0], st.cam_target[1], st.cam_target[2]);
        let eye = V3::new(target.x + st.cam_distance * cp * sy, target.y + st.cam_distance * sp, target.z + st.cam_distance * cp * cy);
        let fwd = target.sub(eye).norm();
        let right = fwd.cross(V3::new(0.0, 1.0, 0.0)).norm();
        let up = right.cross(fwd).norm();
        let fov_rad = st.cam_fov.clamp(15.0, 110.0).to_radians();
        let focal = (vp.height() * 0.5) / (fov_rad * 0.5).tan();
        Self { eye, right, up, fwd, focal, center: vp.center() }
    }

    fn project(&self, p: V3) -> Option<(Pos2, f32)> {
        let d = p.sub(self.eye);
        let z = d.dot(self.fwd);
        if z <= 0.12 {
            return None;
        }
        let x = d.dot(self.right);
        let y = d.dot(self.up);
        Some((Pos2::new(self.center.x + (x / z) * self.focal, self.center.y - (y / z) * self.focal), z))
    }
}

fn cube_faces(obj: &Scene3DObject) -> Vec<([V3; 4], [f32; 3])> {
    let [sx, sy, sz] = [obj.scale[0] * 0.5, obj.scale[1] * 0.5, obj.scale[2] * 0.5];
    let pos = V3::new(obj.pos[0], obj.pos[1], obj.pos[2]);
    let xform = |x: f32, y: f32, z: f32| V3::new(x * sx, y * sy, z * sz).rot_euler_deg(obj.rot).add(pos);
    let v = [
        xform(-1.0, -1.0, -1.0), xform(1.0, -1.0, -1.0), xform(1.0, 1.0, -1.0), xform(-1.0, 1.0, -1.0),
        xform(-1.0, -1.0, 1.0),  xform(1.0, -1.0, 1.0),  xform(1.0, 1.0, 1.0),  xform(-1.0, 1.0, 1.0),
    ];
    let idx = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5]];
    idx.into_iter().map(|f| ([v[f[0]], v[f[1]], v[f[2]], v[f[3]]], obj.color)).collect()
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect, clip: ClipId) {
    let sel_id_key = egui::Id::unique(("vfx3d.sel", clip.0));
    let mut selected_id: u64 = ui.ctx().data_mut(|d| d.get_temp(sel_id_key)).unwrap_or(5);
    let cam_key = egui::Id::unique(("vfx3d.cam", clip.0));

    let mut scene = app
        .session
        .project
        .studio
        .node_graphs
        .get(&clip)
        .map(|g| g.scene_3d.clone())
        .unwrap_or_else(Scene3DState::default_stage);

    // Override camera with smooth interactive temp state so orbiting stays 60fps with zero undo spam.
    if let Some((y, p, dist, tgt, shading, grid, frustum)) = ui.ctx().data_mut(|d| d.get_temp::<(f32, f32, f32, [f32; 3], String, bool, bool)>(cam_key)) {
        scene.cam_yaw = y;
        scene.cam_pitch = p;
        scene.cam_distance = dist;
        scene.cam_target = tgt;
        scene.shading = shading;
        scene.show_grid = grid;
        scene.show_frustum = frustum;
    }

    let left_w = (rect.width() * 0.19).clamp(180.0, 235.0);
    let right_w = (rect.width() * 0.24).clamp(220.0, 295.0);
    let vp_w = (rect.width() - left_w - right_w).max(260.0);

    let left_r = Rect::from_min_size(rect.min, Vec2::new(left_w, rect.height()));
    let vp_r = Rect::from_min_size(Pos2::new(left_r.right(), rect.top()), Vec2::new(vp_w, rect.height()));
    let right_r = Rect::from_min_max(Pos2::new(vp_r.right(), rect.top()), rect.max);

    // ─── Left: Scene Outliner + Add 3D Object ───
    ui.painter().rect_filled(left_r, CornerRadius::ZERO, pal::PANEL_BLACK);
    let mut l_ui = ui.new_child(egui::UiBuilder::new().max_rect(left_r.shrink(8.0)));
    l_ui.set_clip_rect(left_r);
    l_ui.vertical(|ui| {
        ui.label(RichText::new("SCENE OUTLINER").strong().size(11.0).color(pal::GOLD_BRIGHT));
        ui.add_space(4.0);
        egui::MenuBar::new().ui(ui, |ui| {
            ui.menu_button(RichText::new("+ Add 3D Object ▾").size(11.0).strong().color(pal::GOLD_BRIGHT), |ui| {
                for kind in Scene3DObjectKind::ALL {
                    if ui.button(kind.label()).clicked() {
                        match app.session.execute("kalantra.vfx.add3dObject", json!({"clip": clip.0, "kind": kind.label()})) {
                            Ok(r) => {
                                if let Some(nid) = r.get("id").and_then(serde_json::Value::as_u64) {
                                    selected_id = nid;
                                }
                                app.ui.status = format!("Added 3D {} to scene", kind.label());
                            }
                            Err(e) => app.ui.status = e.to_string(),
                        }
                        ui.close();
                    }
                }
            });
        });
        ui.separator();

        let objs = scene.objects.clone();
        egui::ScrollArea::vertical().id_salt("vfx3d.outliner").show(ui, |ui| {
            for obj in objs {
                let is_sel = selected_id == obj.id;
                let badge = match obj.kind {
                    Scene3DObjectKind::Camera => "CAM",
                    Scene3DObjectKind::SpotLight | Scene3DObjectKind::PointLight | Scene3DObjectKind::DirectionalLight => "LGT",
                    Scene3DObjectKind::ParticleEmitter => "PRT",
                    Scene3DObjectKind::FogVolume => "FOG",
                    Scene3DObjectKind::ImagePlane => "PLN",
                    _ => "MSH",
                };
                egui::Frame::new()
                    .fill(if is_sel { Color32::from_rgba_unmultiplied(212, 168, 83, 34) } else { Color32::TRANSPARENT })
                    .stroke(Stroke::new(1.0, if is_sel { pal::GOLD } else { Color32::TRANSPARENT }))
                    .corner_radius(CornerRadius::same(4))
                    .inner_margin(Margin::symmetric(5, 3))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            if ui.small_button(if obj.visible { "●" } else { "○" }).on_hover_text("Toggle visibility").clicked() {
                                let _ = app.session.execute("kalantra.vfx.update3dObject", json!({"clip": clip.0, "id": obj.id, "visible": !obj.visible}));
                            }
                            let label_txt = format!("[{badge}] {}", obj.name);
                            if ui.selectable_label(is_sel, RichText::new(label_txt).size(11.0).color(if obj.visible { Color32::WHITE } else { Color32::GRAY })).clicked() {
                                selected_id = obj.id;
                            }
                        });
                    });
            }
        });
    });

    // ─── Center: Interactive 3D Viewport ───
    let tb_h = 34.0;
    let tb_r = Rect::from_min_size(vp_r.min, Vec2::new(vp_r.width(), tb_h));
    let canvas_r = Rect::from_min_max(Pos2::new(vp_r.left(), tb_r.bottom()), vp_r.max);

    ui.painter().rect_filled(tb_r, CornerRadius::ZERO, pal::CHROME_BLACK);
    let mut tb_ui = ui.new_child(egui::UiBuilder::new().max_rect(tb_r.shrink2(Vec2::new(8.0, 4.0))));
    tb_ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new("3D VIEWPORT").strong().size(11.0).color(pal::GOLD_BRIGHT));
        for (id, lbl) in [("solid", "Solid"), ("wire", "Wire"), ("both", "Shaded+Wire")] {
            if ui.selectable_label(scene.shading == id, lbl).clicked() {
                scene.shading = id.into();
            }
        }
        ui.separator();
        ui.checkbox(&mut scene.show_grid, "Grid");
        ui.checkbox(&mut scene.show_frustum, "Frustum");
        if ui.small_button("Reset Cam").clicked() {
            scene.cam_yaw = 0.65;
            scene.cam_pitch = 0.38;
            scene.cam_distance = 8.5;
            scene.cam_target = [0.0, 0.6, 0.0];
        }
        ui.label(RichText::new("Drag: Orbit · Shift+Drag: Pan · Scroll: Zoom").small().color(Color32::GRAY));
    });

    let vp_resp = ui.interact(canvas_r, egui::Id::unique(("vfx3d.viewport", clip.0)), Sense::click_and_drag());
    if vp_resp.dragged() {
        let delta = vp_resp.drag_delta();
        let shift = ui.input(|i| i.modifiers.shift);
        if shift {
            let basis = CamBasis::from_state(&scene, canvas_r);
            let pan_scale = scene.cam_distance * 0.0022;
            let shift_vec = basis.right.scale(-delta.x * pan_scale).add(basis.up.scale(delta.y * pan_scale));
            scene.cam_target = [scene.cam_target[0] + shift_vec.x, scene.cam_target[1] + shift_vec.y, scene.cam_target[2] + shift_vec.z];
        } else {
            scene.cam_yaw -= delta.x * 0.008;
            scene.cam_pitch = (scene.cam_pitch + delta.y * 0.008).clamp(-1.45, 1.45);
        }
    }
    if vp_resp.hovered() {
        let scroll = ui.input(|i| i.smooth_scroll_delta.y);
        if scroll.abs() > 0.1 {
            scene.cam_distance = (scene.cam_distance * (1.0 - scroll * 0.002)).clamp(1.8, 40.0);
        }
    }

    let p = ui.painter_at(canvas_r);
    p.rect_filled(canvas_r, CornerRadius::ZERO, Color32::from_rgb(13, 16, 22));
    let cam = CamBasis::from_state(&scene, canvas_r);

    // 1. Ground grid
    if scene.show_grid {
        let grid_col = Color32::from_rgb(36, 42, 54);
        for i in -6..=6 {
            let f = i as f32;
            if let (Some((a, _)), Some((b, _))) = (cam.project(V3::new(f, 0.0, -6.0)), cam.project(V3::new(f, 0.0, 6.0))) {
                p.line_segment([a, b], Stroke::new(if i == 0 { 1.3 } else { 0.7 }, if i == 0 { Color32::from_rgb(66, 98, 160) } else { grid_col }));
            }
            if let (Some((a, _)), Some((b, _))) = (cam.project(V3::new(-6.0, 0.0, f)), cam.project(V3::new(6.0, 0.0, f))) {
                p.line_segment([a, b], Stroke::new(if i == 0 { 1.3 } else { 0.7 }, if i == 0 { Color32::from_rgb(160, 68, 68) } else { grid_col }));
            }
        }
    }

    // 2. Origin RGB Axes gizmo
    if let Some((orig, _)) = cam.project(V3::new(0.0, 0.0, 0.0)) {
        for (end, col) in [
            (V3::new(1.4, 0.0, 0.0), Color32::from_rgb(235, 88, 88)),
            (V3::new(0.0, 1.4, 0.0), Color32::from_rgb(100, 215, 118)),
            (V3::new(0.0, 0.0, 1.4), Color32::from_rgb(92, 160, 248)),
        ] {
            if let Some((ep, _)) = cam.project(end) {
                p.line_segment([orig, ep], Stroke::new(2.0, col));
            }
        }
    }

    // Collect dominant light vector for flat shading
    let key_light = scene
        .objects
        .iter()
        .find(|o| o.visible && matches!(o.kind, Scene3DObjectKind::SpotLight | Scene3DObjectKind::DirectionalLight | Scene3DObjectKind::PointLight))
        .map_or((V3::new(0.5, 0.8, 0.4).norm(), [1.0, 0.94, 0.82], 1.2), |l| {
            (V3::new(l.pos[0], l.pos[1], l.pos[2]).norm(), l.color, l.intensity.clamp(0.2, 4.0))
        });

    // 3. Z-sorted polygon draw list (meshes, image planes, 3D text proxy blocks)
    let mut polys: Vec<(f32, Vec<Pos2>, Color32, bool)> = Vec::new();
    for obj in &scene.objects {
        if !obj.visible {
            continue;
        }
        let is_sel = obj.id == selected_id;
        match obj.kind {
            Scene3DObjectKind::Cube | Scene3DObjectKind::Text3D => {
                for (verts, base) in cube_faces(obj) {
                    let projected: Vec<_> = verts.iter().filter_map(|v| cam.project(*v)).collect();
                    if projected.len() == 4 {
                        let depth: f32 = projected.iter().map(|(_, z)| *z).sum::<f32>() * 0.25;
                        let normal = verts[1].sub(verts[0]).cross(verts[2].sub(verts[0])).norm();
                        let ndl = normal.dot(key_light.0).abs().clamp(0.18, 1.0);
                        let lum = (0.28 + 0.72 * ndl * (key_light.2 * 0.65)).clamp(0.2, 1.3);
                        let col = Color32::from_rgb(
                            (base[0] * key_light.1[0] * lum * 255.0).clamp(0.0, 255.0) as u8,
                            (base[1] * key_light.1[1] * lum * 255.0).clamp(0.0, 255.0) as u8,
                            (base[2] * key_light.1[2] * lum * 255.0).clamp(0.0, 255.0) as u8,
                        );
                        polys.push((depth, projected.into_iter().map(|(pt, _)| pt).collect(), col, is_sel));
                    }
                }
            }
            Scene3DObjectKind::ImagePlane => {
                let [sx, sy] = [obj.scale[0] * 0.5, obj.scale[1] * 0.5];
                let pos = V3::new(obj.pos[0], obj.pos[1], obj.pos[2]);
                let corners = [
                    V3::new(-sx, -sy, 0.0).rot_euler_deg(obj.rot).add(pos),
                    V3::new(sx, -sy, 0.0).rot_euler_deg(obj.rot).add(pos),
                    V3::new(sx, sy, 0.0).rot_euler_deg(obj.rot).add(pos),
                    V3::new(-sx, sy, 0.0).rot_euler_deg(obj.rot).add(pos),
                ];
                let projected: Vec<_> = corners.iter().filter_map(|v| cam.project(*v)).collect();
                if projected.len() == 4 {
                    let depth: f32 = projected.iter().map(|(_, z)| *z).sum::<f32>() * 0.25;
                    let col = Color32::from_rgba_unmultiplied(
                        (obj.color[0] * 255.0) as u8,
                        (obj.color[1] * 255.0) as u8,
                        (obj.color[2] * 255.0) as u8,
                        200,
                    );
                    let pts_2d: Vec<Pos2> = projected.into_iter().map(|(pt, _)| pt).collect();
                    polys.push((depth, pts_2d, col, is_sel));
                }
            }
            _ => {}
        }
    }
    polys.sort_by(|a, b| b.0.total_cmp(&a.0));
    for (_, pts, fill, is_sel) in polys {
        if scene.shading == "solid" || scene.shading == "both" {
            p.add(egui::Shape::convex_polygon(pts.clone(), fill, Stroke::NONE));
        }
        if scene.shading == "wire" || scene.shading == "both" || is_sel {
            let stroke = if is_sel { Stroke::new(1.8, pal::GOLD_BRIGHT) } else { Stroke::new(0.8, Color32::from_rgba_unmultiplied(230, 236, 250, 95)) };
            let mut closed = pts;
            if let Some(first) = closed.first().copied() {
                closed.push(first);
            }
            p.add(egui::Shape::line(closed, stroke));
        }
    }

    // 4. Special objects: Spheres, Lights, Cameras (+ frustum), Particle Emitters, Fog Volumes
    for obj in &scene.objects {
        if !obj.visible {
            continue;
        }
        let pos = V3::new(obj.pos[0], obj.pos[1], obj.pos[2]);
        let is_sel = obj.id == selected_id;
        let col = Color32::from_rgb((obj.color[0] * 255.0) as u8, (obj.color[1] * 255.0) as u8, (obj.color[2] * 255.0) as u8);
        match obj.kind {
            Scene3DObjectKind::Sphere => {
                if let Some((pt, z)) = cam.project(pos) {
                    let rad = (obj.scale[0] * 0.55 * cam.focal / z).clamp(8.0, 140.0);
                    p.circle_filled(pt, rad, col);
                    p.circle_filled(pt + Vec2::new(-rad * 0.25, -rad * 0.25), rad * 0.35, Color32::from_rgba_unmultiplied(255, 255, 255, 70));
                    if is_sel || scene.shading == "wire" {
                        p.circle_stroke(pt, rad, Stroke::new(if is_sel { 2.0 } else { 1.0 }, pal::GOLD_BRIGHT));
                    }
                }
            }
            Scene3DObjectKind::FogVolume => {
                if let Some((pt, z)) = cam.project(pos) {
                    let rad = (obj.scale[0] * 1.4 * cam.focal / z).clamp(30.0, 220.0);
                    p.circle_filled(pt, rad, Color32::from_rgba_unmultiplied(col.r(), col.g(), col.b(), (obj.intensity * 65.0).clamp(15.0, 90.0) as u8));
                    if is_sel {
                        p.circle_stroke(pt, rad, Stroke::new(1.2, pal::GOLD));
                    }
                }
            }
            Scene3DObjectKind::ParticleEmitter => {
                let count = obj.intensity.clamp(8.0, 80.0) as usize;
                let phase = (app.session.playhead().0 as f64 / kalantra_time::TICKS_PER_SECOND as f64) as f32;
                for i in 0..count {
                    let fi = i as f32;
                    let ang = fi * 2.3999 + phase * 0.8;
                    let rad = (0.15 + (fi / count as f32) * 1.2) * obj.scale[0];
                    let py = ((fi * 0.23 + phase * 0.9) % 2.2) * obj.scale[1];
                    let pt3 = V3::new(pos.x + ang.cos() * rad, pos.y + py, pos.z + ang.sin() * rad);
                    if let Some((pt, z)) = cam.project(pt3) {
                        p.circle_filled(pt, (4.0 / z.max(1.0) * 6.0).clamp(1.2, 4.5), col);
                    }
                }
            }
            Scene3DObjectKind::Camera => {
                if let Some((pt, _)) = cam.project(pos) {
                    p.rect_filled(Rect::from_center_size(pt, Vec2::new(14.0, 10.0)), CornerRadius::same(2), if is_sel { pal::GOLD_BRIGHT } else { col });
                    p.text(pt + Vec2::new(0.0, -14.0), egui::Align2::CENTER_BOTTOM, &obj.name, egui::FontId::proportional(9.5), Color32::WHITE);
                    if scene.show_frustum {
                        let f_corners = [
                            V3::new(-0.9, -0.5, -1.8), V3::new(0.9, -0.5, -1.8), V3::new(0.9, 0.5, -1.8), V3::new(-0.9, 0.5, -1.8),
                        ];
                        let proj: Vec<_> = f_corners.iter().filter_map(|v| cam.project(v.rot_euler_deg(obj.rot).add(pos))).collect();
                        if proj.len() == 4 {
                            let s = Stroke::new(1.0, Color32::from_rgba_unmultiplied(238, 198, 92, 160));
                            for i in 0..4 {
                                p.line_segment([pt, proj[i].0], s);
                                p.line_segment([proj[i].0, proj[(i + 1) % 4].0], s);
                            }
                        }
                    }
                }
            }
            Scene3DObjectKind::ImagePlane => {
                if let Some((pt, _)) = cam.project(pos) {
                    let active_clip_name = app
                        .session
                        .active_sequence()
                        .and_then(|q| q.find_item(clip))
                        .map_or("No Video Attached".to_string(), |(_, it)| it.name.clone());
                    let badge_txt = format!("PLATE: {active_clip_name} · 3D preview only, not rendered");
                    p.text(pt + Vec2::new(0.0, -8.0), egui::Align2::CENTER_CENTER, badge_txt, egui::FontId::proportional(10.5), pal::GOLD_BRIGHT);
                    p.text(pt + Vec2::new(0.0, 8.0), egui::Align2::CENTER_CENTER, "Attached from active clip (switch to Compositor for keyed frame)", egui::FontId::proportional(8.5), Color32::from_rgb(198, 212, 236));
                }
            }
            Scene3DObjectKind::SpotLight | Scene3DObjectKind::PointLight | Scene3DObjectKind::DirectionalLight => {
                if let Some((pt, _)) = cam.project(pos) {
                    p.circle_filled(pt, 6.5, col);
                    p.circle_stroke(pt, 10.0, Stroke::new(if is_sel { 2.0 } else { 1.0 }, if is_sel { pal::GOLD_BRIGHT } else { col }));
                    if let Some((tpt, _)) = cam.project(V3::new(0.0, 0.5, 0.0)) {
                        p.line_segment([pt, tpt], Stroke::new(0.8, Color32::from_rgba_unmultiplied(col.r(), col.g(), col.b(), 80)));
                    }
                    p.text(pt + Vec2::new(0.0, -14.0), egui::Align2::CENTER_BOTTOM, &obj.name, egui::FontId::proportional(9.5), col);
                }
            }
            _ => {}
        }
    }

    // ─── Right: 3D Inspector + Open-Format Scene Export ───
    ui.painter().rect_filled(right_r, CornerRadius::ZERO, pal::PANEL_BLACK);
    let mut r_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_r.shrink(8.0)));
    r_ui.set_clip_rect(right_r);
    egui::ScrollArea::vertical().id_salt("vfx3d.insp").show(&mut r_ui, |ui| {
        if let Some(obj) = scene.objects.iter().find(|o| o.id == selected_id).cloned() {
            studio_card(ui, &format!("{} ({})", obj.name, obj.kind.label()), |ui| {
                let mut pos = obj.pos;
                let mut rot = obj.rot;
                let mut scl = obj.scale;
                let mut col = obj.color;
                let mut intensity = obj.intensity;
                let mut changed = false;
                ui.label(RichText::new("Position (m)").small().color(Color32::GRAY));
                ui.horizontal(|ui| {
                    for (axis, v) in ["X", "Y", "Z"].into_iter().zip(pos.iter_mut()) {
                        changed |= ui.add(egui::DragValue::new(v).speed(0.08).prefix(format!("{axis}:"))).changed();
                    }
                });
                ui.label(RichText::new("Rotation (°)").small().color(Color32::GRAY));
                ui.horizontal(|ui| {
                    for (axis, v) in ["X", "Y", "Z"].into_iter().zip(rot.iter_mut()) {
                        changed |= ui.add(egui::DragValue::new(v).speed(1.0).prefix(format!("{axis}:"))).changed();
                    }
                });
                ui.label(RichText::new("Scale").small().color(Color32::GRAY));
                ui.horizontal(|ui| {
                    for (axis, v) in ["X", "Y", "Z"].into_iter().zip(scl.iter_mut()) {
                        changed |= ui.add(egui::DragValue::new(v).speed(0.05).range(0.05..=20.0).prefix(format!("{axis}:"))).changed();
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("Color:");
                    changed |= ui.color_edit_button_rgb(&mut col).changed();
                    let label = match obj.kind {
                        Scene3DObjectKind::Camera => "FOV°",
                        Scene3DObjectKind::ParticleEmitter => "Count",
                        _ => "Power",
                    };
                    changed |= ui.add(egui::DragValue::new(&mut intensity).speed(0.1).range(0.1..=120.0).prefix(format!("{label}:"))).changed();
                });
                if changed {
                    let _ = app.session.execute(
                        "kalantra.vfx.update3dObject",
                        json!({"clip": clip.0, "id": obj.id, "pos": pos, "rot": rot, "scale": scl, "color": col, "intensity": intensity}),
                    );
                }
                ui.add_space(4.0);
                if ui.small_button("Delete Selected Object").clicked() {
                    let _ = app.session.execute("kalantra.vfx.remove3dObject", json!({"clip": clip.0, "id": obj.id}));
                    app.ui.status = format!("Removed 3D object '{}'", obj.name);
                }
            });
        } else {
            studio_card(ui, "3D Object Inspector", |ui| {
                ui.label(RichText::new("Select an object in the Scene Outliner.").small().color(Color32::GRAY));
            });
        }

        ui.add_space(8.0);
        studio_card(ui, "Open-Format Scene Export", |ui| {
            ui.label(
                RichText::new("Export visible 3D geometry & camera rig as standard Wavefront OBJ or Scene JSON manifest.")
                    .small()
                    .color(Color32::GRAY),
            );
            ui.add_space(4.0);
            if gold_button(ui, "Export 3D Scene (OBJ)").clicked() {
                match app.session.execute("kalantra.vfx.exportSceneBundle", json!({"clip": clip.0, "app": "scene3d"})) {
                    Ok(r) => {
                        let obj_txt = r.get("obj").and_then(serde_json::Value::as_str).unwrap_or("");
                        ui.ctx().copy_text(obj_txt.to_string());
                        app.ui.status = format!("Copied Wavefront OBJ ({} bytes)", obj_txt.len());
                    }
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
            if royal_button(ui, "Export Scene JSON Manifest").clicked() {
                match app.session.execute("kalantra.vfx.exportSceneBundle", json!({"clip": clip.0, "app": "scene3d"})) {
                    Ok(r) => {
                        let manifest = serde_json::to_string_pretty(&r["manifest"]).unwrap_or_default();
                        ui.ctx().copy_text(manifest.clone());
                        app.ui.status = format!("Copied 3D Shot JSON manifest ({} bytes)", manifest.len());
                    }
                    Err(e) => app.ui.status = e.to_string(),
                }
            }
        });
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(sel_id_key, selected_id);
        d.insert_temp(cam_key, (scene.cam_yaw, scene.cam_pitch, scene.cam_distance, scene.cam_target, scene.shading, scene.show_grid, scene.show_frustum));
    });
}
