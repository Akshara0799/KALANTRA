//! Motion Studio: templates are ordinary animated layers, and an entrance ends where the clip was.

use kalantra_project::graphic::{eval_layer, is_layer};
use kalantra_project::{ClipId, TrackItem};
use kalantra_time::Tick;
use serde_json::{Value, json};

use crate::Session;
use crate::kalantra_motion::{Ease, TEMPLATES};

fn demo() -> Session {
    let mut s = Session::default();
    s.execute("file.openDemoProject", json!({})).unwrap();
    s
}

fn run(s: &mut Session, cmd: &str, p: Value) -> Value {
    s.execute(cmd, p).unwrap_or_else(|e| panic!("{cmd}: {e}"))
}

fn item(s: &Session, clip: u64) -> TrackItem {
    s.active_sequence().unwrap().find_item(ClipId(clip)).unwrap().1.clone()
}

/// A property of the clip as it plays, `seconds` after the clip starts.
fn number(s: &Session, clip: u64, effect: &str, param: &str, seconds: f64) -> f64 {
    let it = item(s, clip);
    let t = it.effect_time_at(it.start + Tick::from_seconds_f64(seconds));
    it.effects.iter().find(|e| e.effect == effect).unwrap().param(param).unwrap().f64_at(t)
}

fn x(s: &Session, clip: u64, seconds: f64) -> f64 {
    let it = item(s, clip);
    let t = it.effect_time_at(it.start + Tick::from_seconds_f64(seconds));
    it.effects.iter().find(|e| e.effect == "motion").unwrap().param("position").unwrap().vec2_at(t).x
}

fn title(s: &mut Session) -> u64 {
    run(s, "graphics.newText", json!({"text": "Hello", "seconds": 6.0}))["clip"].as_u64().unwrap()
}

#[test]
fn every_template_comes_on_and_stays_in_the_frame() {
    for t in TEMPLATES {
        for size in [(1920, 1080), (1080, 1920)] {
            let mut s = demo();
            run(&mut s, "file.newSequence", json!({"name": "S", "width": size.0, "height": size.1, "fps": 30.0}));
            let before = std::sync::Arc::clone(&s.project);
            let r = run(&mut s, "kalantra.motion.template", json!({"template": t.id}));
            let it = item(&s, r["clip"].as_u64().unwrap());
            let layers: Vec<_> = it.effects.iter().filter(|e| is_layer(e)).collect();
            assert_eq!(layers.len() as u64, r["layers"].as_u64().unwrap(), "{}", t.id);
            let at = |k: usize, sec: f64| eval_layer(layers[k], Tick::from_seconds_f64(sec), size).unwrap().transform;
            for k in 0..layers.len() {
                let rest = at(k, 1.9);
                assert!(rest.opacity > 0.1 && rest.scale.x > 0.5, "{} layer {k} shows once it is on", t.id);
                assert!((0.0..=f64::from(size.0)).contains(&rest.position.x), "{} layer {k}", t.id);
                assert!((0.0..=f64::from(size.1)).contains(&rest.position.y), "{} layer {k}", t.id);
            }
            assert!((0..layers.len()).any(|k| at(k, 0.0).opacity < 0.01), "{} is animated", t.id);
            run(&mut s, "edit.undo", json!({}));
            assert!(*s.project == *before, "{} is one undo step", t.id);
        }
    }
}

#[test]
fn a_countdown_counts_whole_seconds_down_to_one() {
    let mut s = demo();
    let c = run(&mut s, "kalantra.motion.template", json!({"template": "countdown", "seconds": 5.0}))["clip"].as_u64().unwrap();
    let it = item(&s, c);
    let text = it.effects.iter().find_map(|e| e.param("text").filter(|_| is_layer(e))).unwrap();
    let shown: Vec<_> = (0..5).map(|i| text.text_ref_at(Tick::from_seconds_f64(f64::from(i) + 0.5)).unwrap().to_string()).collect();
    assert_eq!(shown, ["5", "4", "3", "2", "1"]);
}

#[test]
fn an_entrance_ends_where_the_clip_was_and_replaces_the_last_one() {
    let mut s = demo();
    let c = title(&mut s);
    run(&mut s, "effects.setParam", json!({"clip": c, "effect": "motion", "param": "position", "value": [700.0, 300.0]}));
    let before = std::sync::Arc::clone(&s.project);
    run(&mut s, "kalantra.motion.entrance", json!({"clip": c, "move": "slide", "ease": "spring", "seconds": 2.0}));
    assert!(x(&s, c, 0.0) < 700.0 && number(&s, c, "opacity", "opacity", 0.0) < 1.0);
    assert!((x(&s, c, 2.5) - 700.0).abs() < 0.01);
    run(&mut s, "edit.undo", json!({}));
    assert!(*s.project == *before, "one undo step");
    run(&mut s, "edit.redo", json!({}));

    // another move leaves nothing of the longer slide behind
    run(&mut s, "kalantra.motion.entrance", json!({"clip": c, "move": "grow", "ease": "easeOut", "seconds": 0.5}));
    assert!((x(&s, c, 0.0) - 700.0).abs() < 0.01);
    assert!(number(&s, c, "motion", "scale", 0.0) < 1.0);
    assert!((number(&s, c, "motion", "scale", 1.0) - 100.0).abs() < 0.01);

    run(&mut s, "kalantra.motion.entrance", json!({"clip": c, "move": "none"}));
    assert!(*s.project == *before, "removing the entrance gives the clip back as it was");
}

#[test]
fn an_entrance_keeps_the_clips_later_animation() {
    let mut s = demo();
    let c = title(&mut s);
    let start = item(&s, c).start;
    for (sec, v) in [(4.0, 100.0), (5.0, 20.0)] {
        let t = start + Tick::from_seconds_f64(sec);
        run(&mut s, "playhead.set", json!({"time": t.0}));
        run(&mut s, "effects.setParam", json!({"clip": c, "effect": "opacity", "param": "opacity", "value": v, "keyframe": true}));
    }
    run(&mut s, "kalantra.motion.entrance", json!({"clip": c, "move": "fade"}));
    assert!(number(&s, c, "opacity", "opacity", 0.0) < 1.0);
    assert!((number(&s, c, "opacity", "opacity", 3.5) - 100.0).abs() < 0.01);
    assert!((number(&s, c, "opacity", "opacity", 5.5) - 20.0).abs() < 0.01);
}

/// Keyframes are in media time, which a reversed or faster clip plays differently.
#[test]
fn an_entrance_plays_at_the_start_of_a_retimed_clip() {
    for speed in [json!({"speed": 200}), json!({"speed": 100, "reverse": true})] {
        let mut s = demo();
        let c = title(&mut s);
        run(&mut s, "clip.speedDuration", speed.clone());
        run(&mut s, "kalantra.motion.entrance", json!({"clip": c, "move": "fade", "ease": "easeIn", "seconds": 1.0}));
        let at = |sec| number(&s, c, "opacity", "opacity", sec);
        assert!(at(0.0) < 1.0, "{speed}");
        assert!(at(0.5) > 5.0 && at(0.5) < 45.0, "{speed}: ease in starts slowly, {}", at(0.5));
        assert!((at(1.2) - 100.0).abs() < 1.0, "{speed}");
    }
}

#[test]
fn a_locked_track_and_a_bad_easing_are_refused() {
    let mut s = demo();
    let c = title(&mut s);
    assert!(s.execute("kalantra.motion.entrance", json!({"clip": c, "ease": "wobbly"})).is_err());
    assert!(s.execute("kalantra.motion.entrance", json!({"clip": c, "seconds": 0})).is_err());
    let track = s.active_sequence().unwrap().find_item(ClipId(c)).unwrap().0;
    run(&mut s, "timeline.setTrack", json!({"track": track.0, "locked": true}));
    let before = std::sync::Arc::clone(&s.project);
    assert!(s.execute("kalantra.motion.entrance", json!({"clip": c})).is_err());
    assert!(*s.project == *before);
}

#[test]
fn easings_start_and_end_on_the_mark() {
    for (e, id, _) in Ease::ALL {
        assert!(e.at(0.001).abs() < 0.05 && (e.at(0.999) - 1.0).abs() < 0.05, "{id}");
    }
    let passes = |e: Ease| (0..100).any(|i| e.at(f64::from(i) / 100.0) > 1.001);
    assert!(passes(Ease::Overshoot) && passes(Ease::Spring) && !passes(Ease::Bounce));
}
