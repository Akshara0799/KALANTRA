//! Interactive Cubic Bezier Spline & Keyframe Curve Editor for Page 09 `Compositor`.

use egui::{Color32, CornerRadius, Pos2, Rect, RichText, Sense, Stroke, Vec2};
use kalantra_project::ClipId;
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

fn eval_cubic(t: f32, h: [f32; 4]) -> (f32, f32) {
    let u = 1.0 - t;
    let x = 3.0 * u * u * t * h[0] + 3.0 * u * t * t * h[2] + t * t * t;
    let y = 3.0 * u * u * t * h[1] + 3.0 * u * t * t * h[3] + t * t * t;
    (x, y)
}

pub fn show(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect, clip: ClipId) {
    let (mut mode, mut h) = app
        .session
        .project
        .studio
        .node_graphs
        .get(&clip)
        .map_or(("EaseInOut".to_string(), [0.42f32, 0.0, 0.58, 1.0]), |g| (g.spline_mode.clone(), g.spline_handles));

    ui.painter().rect_filled(rect, CornerRadius::same(6), Color32::from_rgb(15, 18, 25));
    ui.painter().rect_stroke(rect, CornerRadius::same(6), Stroke::new(1.0, pal::BORDER_ROYAL), egui::StrokeKind::Inside);

    let mut sp_ui = ui.new_child(egui::UiBuilder::new().max_rect(rect.shrink(6.0)));
    sp_ui.vertical(|ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new("SPLINE CURVE").strong().size(10.0).color(pal::GOLD_BRIGHT));
            for (name, preset) in [
                ("Linear", [0.0, 0.0, 1.0, 1.0]),
                ("EaseIn", [0.42, 0.0, 1.0, 1.0]),
                ("EaseOut", [0.0, 0.0, 0.58, 1.0]),
                ("EaseInOut", [0.42, 0.0, 0.58, 1.0]),
                ("Spring", [0.22, 1.25, 0.36, 1.0]),
                ("Loop", [0.42, 0.0, 0.58, 1.0]),
            ] {
                if ui.selectable_label(mode == name, RichText::new(name).size(9.5)).clicked() {
                    mode = name.into();
                    h = preset;
                    let _ = app.session.execute("kalantra.vfx.setSpline", json!({"clip": clip.0, "mode": mode, "handles": h}));
                }
            }
        });

        let avail = Vec2::new(ui.available_width().max(110.0), (ui.available_height() - 4.0).max(60.0));
        let (gr, resp) = ui.allocate_exact_size(avail, Sense::click_and_drag());
        let p = ui.painter_at(gr);
        let pad = 12.0;
        let inner = gr.shrink(pad);
        let to_screen = |nx: f32, ny: f32| Pos2::new(inner.left() + nx * inner.width(), inner.bottom() - ny.clamp(-0.3, 1.3) * inner.height());
        let from_screen = |pt: Pos2| {
            (
                ((pt.x - inner.left()) / inner.width().max(1.0)).clamp(0.0, 1.0),
                ((inner.bottom() - pt.y) / inner.height().max(1.0)).clamp(-0.3, 1.3),
            )
        };

        // Subtle grid
        for i in 0..=4 {
            let t = i as f32 / 4.0;
            let gx = inner.left() + t * inner.width();
            let gy = inner.top() + t * inner.height();
            p.line_segment([Pos2::new(gx, inner.top()), Pos2::new(gx, inner.bottom())], Stroke::new(0.5, Color32::from_rgb(30, 35, 48)));
            p.line_segment([Pos2::new(inner.left(), gy), Pos2::new(inner.right(), gy)], Stroke::new(0.5, Color32::from_rgb(30, 35, 48)));
        }

        let p0 = to_screen(0.0, 0.0);
        let p1 = to_screen(h[0], h[1]);
        let p2 = to_screen(h[2], h[3]);
        let p3 = to_screen(1.0, 1.0);

        // Tangent lines
        p.line_segment([p0, p1], Stroke::new(1.0, Color32::from_rgba_unmultiplied(92, 168, 255, 160)));
        p.line_segment([p3, p2], Stroke::new(1.0, Color32::from_rgba_unmultiplied(92, 168, 255, 160)));

        // Curve path
        let pts: Vec<Pos2> = (0..=28).map(|i| { let (x, y) = eval_cubic(i as f32 / 28.0, h); to_screen(x, y) }).collect();
        p.add(egui::Shape::line(pts, Stroke::new(2.0, pal::GOLD_BRIGHT)));

        // Playhead indicator on curve
        let phase = ((app.session.playhead().0 as f64 / kalantra_time::TICKS_PER_SECOND as f64) % 1.0) as f32;
        let (dx, dy) = eval_cubic(phase, h);
        p.circle_filled(to_screen(dx, dy), 3.6, Color32::from_rgb(120, 232, 178));

        // Draggable tangent handles
        p.circle_filled(p1, 5.0, pal::ROYAL_BLUE_BRIGHT);
        p.circle_filled(p2, 5.0, pal::ROYAL_BLUE_BRIGHT);

        if resp.dragged()
            && let Some(pos) = resp.interact_pointer_pos()
        {
            let d1 = pos.distance(p1);
            let d2 = pos.distance(p2);
            let (nx, ny) = from_screen(pos);
            if d1 <= d2 {
                h[0] = nx;
                h[1] = ny;
            } else {
                h[2] = nx;
                h[3] = ny;
            }
            mode = "Bezier".into();
            let _ = app.session.execute("kalantra.vfx.setSpline", json!({"clip": clip.0, "mode": mode, "handles": h}));
        }
    });
}
