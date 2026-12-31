//! Integration check for all 16 Kalantra Studio pages and Black + Royal Blue + Gold theme tokens.

use kalantra_project::ClipId;
use kalantra_ui_egui::appearance::kalantra_palette as pal;
use kalantra_ui_egui::panels::kalantra::{KalantraPage, switch_page};
use serde_json::json;

use crate::support::{Drive, Launch, builder, demo_session, driver};

driver!(Driver);

/// The demo project. The pages use symbols the bundled test font does not have.
fn demo() -> Driver {
    Driver::open(demo_session(), builder().allow_missing_glyphs())
}

#[test]
fn all_16_kalantra_pages_switch_and_render_cleanly() {
    let mut d = demo();
    d.frames(2);
    for page in KalantraPage::ALL {
        switch_page(d.app(), page);
        d.frames(2);
        assert_eq!(d.app().ui.kalantra.page, page);
        d.snapshot(&format!("kalantra-{page:?}"), None);
    }
}

#[test]
fn kalantra_palette_has_obsidian_royal_blue_and_gold_tokens() {
    assert!(pal::OBSIDIAN_BG.r() < 15 && pal::OBSIDIAN_BG.b() < 15);
    assert!(pal::ROYAL_BLUE.b() > pal::ROYAL_BLUE.r());
    assert!(pal::GOLD.r() > 180 && pal::GOLD.g() > 150 && pal::GOLD.b() < 100);
}

/// Page `page` with the first clip of V1 selected.
fn page_with_clip(page: KalantraPage) -> (Driver, u64) {
    let mut d = demo();
    switch_page(d.app(), page);
    let clip = d.app().session.active_sequence().unwrap().video_tracks[0].items[0].id.0;
    d.exec("timeline.select", json!({"clips": [clip]}));
    d.frames(2);
    (d, clip)
}

fn float(d: &mut Driver, clip: u64, effect: &str, param: &str) -> f64 {
    let q = d.app().session.active_sequence().unwrap();
    let (_, it) = q.find_item(ClipId(clip)).unwrap();
    it.effects.iter().find(|e| e.effect == effect).unwrap().param(param).unwrap().value.as_f64().unwrap()
}

fn wheel(d: &mut Driver, clip: u64, param: &str) -> [f64; 2] {
    let q = d.app().session.active_sequence().unwrap();
    let (_, it) = q.find_item(ClipId(clip)).unwrap();
    let v = it.effects.iter().find(|e| e.effect == "lumetri").unwrap().param(param).unwrap().value.as_vec2().unwrap();
    [v.x, v.y]
}

#[test]
fn a_transition_tile_adds_one_transition_at_the_playhead_without_a_selected_clip() {
    let mut d = demo();
    switch_page(d.app(), KalantraPage::Effects);
    let q = d.app().session.active_sequence().unwrap();
    let track = q.video_tracks[0].clone();
    let cut = track.items.windows(2).find(|w| w[0].end() == w[1].start).map(|w| w[1].start).expect("the demo has a cut on V1");
    let old: Vec<u64> = track.transitions.iter().map(|x| x.id.0).collect();
    if !old.is_empty() {
        d.exec("sequence.removeTransition", json!({"transitions": old}));
    }
    d.exec("timeline.select", json!({"clips": []}));
    d.exec("playhead.set", json!({"time": cut.0}));
    d.frames(2);
    let before = d.app().session.history.undo.len();
    d.click("kalantra.effects.align.start");
    d.click("kalantra.effects.tile.push");
    let s = &d.app().session;
    let added = &s.active_sequence().unwrap().video_tracks[0].transitions;
    assert_eq!((added.len(), s.history.undo.len()), (1, before + 1), "{}", d.app().ui.status);
    let added = &d.app().session.active_sequence().unwrap().video_tracks[0].transitions[0];
    assert_eq!((added.effect.effect.as_str(), added.start), ("push", cut));
}

#[test]
fn the_offset_wheel_moves_the_three_tonal_wheels_together_and_lift_only_its_own() {
    let (mut d, clip) = page_with_clip(KalantraPage::Color);
    let drag = |d: &mut Driver, id: &str, by: f64| {
        let [x, y, w, h] = d.expect_rect(id);
        // the wheel is above its value, just above the middle of the widget
        let (cx, cy) = (x + w / 2.0, y + h * 0.46);
        d.ok("ui.drag", json!({"from": {"x": cx, "y": cy}, "to": {"x": cx + by, "y": cy}}));
        d.frames(2);
    };
    drag(&mut d, "kalantra.color.wheel.LIFT", 20.0);
    let lift = wheel(&mut d, clip, "wheel_shadows");
    assert!(lift[0] > 0.05, "{lift:?}");
    assert_eq!(wheel(&mut d, clip, "wheel_midtones"), [0.0, 0.0]);

    let undo = d.app().session.history.undo.len();
    drag(&mut d, "kalantra.color.wheel.OFFSET", 30.0);
    assert_eq!(d.app().session.history.undo.len(), undo + 1, "one drag is one undo step");
    let [s, m, h] = ["wheel_shadows", "wheel_midtones", "wheel_highlights"].map(|p| wheel(&mut d, clip, p)[0]);
    assert!(m > 0.05 && (m - h).abs() < 1e-6, "{m} {h}");
    assert!((s - m - lift[0]).abs() < 1e-6, "Offset keeps what Lift did: {s} {m}");

    d.click("kalantra.color.resetGrade");
    assert_eq!(wheel(&mut d, clip, "wheel_shadows"), [0.0, 0.0]);
}

/// The band under the press moves, and stays the one that moves when the drag passes another.
#[test]
fn an_eq_drag_keeps_its_band() {
    let (mut d, clip) = page_with_clip(KalantraPage::Audio);
    // the picture is selected: the EQ belongs to the sound linked to it
    let q = d.app().session.active_sequence().unwrap();
    let link = q.find_item(ClipId(clip)).unwrap().1.link;
    let clip = q.audio_tracks.iter().flat_map(|t| &t.items).find(|i| i.link.is_some() && i.link == link).expect("linked sound").id.0;
    d.exec("effects.apply", json!({"clips": [clip], "effect": "parametric_eq"}));
    d.frames(2);
    let before: Vec<f64> = ["b1", "b2", "b4", "b5", "high"].iter().map(|b| float(&mut d, clip, "parametric_eq", &format!("{b}_freq"))).collect();
    d.frames(2);
    let [x, y, w, h] = d.expect_rect("kalantra.audio.eq");
    let hz = float(&mut d, clip, "parametric_eq", "mid_freq");
    let at = x + 8.0 + (hz / 20.0).ln() / 1000f64.ln() * (w - 16.0);
    let mid = y + 6.0 + (h - 22.0) / 2.0;
    d.ok("ui.drag", json!({"from": {"x": at, "y": mid}, "to": {"x": x + w - 20.0, "y": mid - h * 0.2}}));
    d.frames(2);
    assert!(float(&mut d, clip, "parametric_eq", "mid_freq") > 5000.0);
    assert!(float(&mut d, clip, "parametric_eq", "mid_gain") > 1.0);
    let after: Vec<f64> = ["b1", "b2", "b4", "b5", "high"].iter().map(|b| float(&mut d, clip, "parametric_eq", &format!("{b}_freq"))).collect();
    assert_eq!(after, before, "the bands it passed did not move");
    let q = d.app().session.active_sequence().unwrap();
    let eqs = q.find_item(ClipId(clip)).unwrap().1.effects.iter().filter(|e| e.effect == "parametric_eq").count();
    assert_eq!(eqs, 1, "the drag changed the EQ that was there");
}

#[test]
fn the_motion_page_adds_a_template_animates_it_and_locks_its_track() {
    let mut d = demo();
    switch_page(d.app(), KalantraPage::Motion);
    d.frames(2);
    d.click("kalantra.motion.tab.templates");
    d.click("kalantra.motion.template.bars");
    let clip = d.app().session.state.selection[0].0;
    d.click("kalantra.motion.move.fade");
    d.click("kalantra.motion.ease.bounce");
    d.click("kalantra.motion.animateIn");
    let keys = |d: &mut Driver| {
        let q = d.app().session.active_sequence().unwrap();
        q.find_item(ClipId(clip)).unwrap().1.effects.iter().find(|e| e.effect == "opacity").unwrap().param("opacity").unwrap().keyframes.len()
    };
    assert!(keys(&mut d) >= 2, "{}", d.app().ui.status);
    d.click("kalantra.motion.removeEntrance");
    assert_eq!(keys(&mut d), 0);

    // the intro pin is the graphic's own protected intro
    let [x, y, w, h] = d.expect_rect("kalantra.motion.pins");
    d.ok("ui.drag", json!({"from": {"x": x + 3.0, "y": y + h / 2.0}, "to": {"x": x + w * 0.25, "y": y + h / 2.0}}));
    d.frames(2);
    let q = d.app().session.active_sequence().unwrap();
    let (track, it) = q.find_item(ClipId(clip)).unwrap();
    let meta = it.graphic.as_ref().expect("responsive time");
    assert!(meta.intro.0 > 0 && meta.intro < it.duration && meta.outro.0 == 0);

    d.click("kalantra.motion.tab.layers");
    d.click(&format!("kalantra.motion.layer.{clip}.show"));
    d.click(&format!("kalantra.motion.layer.{clip}.lock"));
    let q = d.app().session.active_sequence().unwrap();
    assert!(!q.find_item(ClipId(clip)).unwrap().1.enabled && q.track(track).unwrap().locked);
}
