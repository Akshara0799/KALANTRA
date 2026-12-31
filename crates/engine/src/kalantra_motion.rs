//! Motion Studio commands (page 10): ready-made animated titles, and entrances with an easing.
//!
//! - `kalantra.motion.template` adds one of [`TEMPLATES`] as a graphic clip. Its parts are ordinary
//!   text and shape layers with ordinary keyframes, so everything in it can be edited.
//! - `kalantra.motion.entrance` animates how a clip comes on: a move, an easing and a length. The
//!   Program monitor and exports show it because it is keyframes on Motion and Opacity.
//!
//! Each command is one undo step.

use kalantra_geom::Vec2;
use kalantra_project::graphic::{STROKE_OPTS, new_shape_layer, new_text_layer};
use kalantra_project::keyframe::cubic_bezier_y_for_x;
use kalantra_project::{ClipId, EffectInstance, Interpolation, Param, ParamValue};
use kalantra_time::Tick;
use serde_json::{Value, json};

use crate::commands::{CommandSpec, NamedKeys, always, bad, f64_p, has_seq, str_p, u64_p};
use crate::{EngineError, Result, Session};

const TEMPLATE: &str = "kalantra.motion.template";
const ENTRANCE: &str = "kalantra.motion.entrance";

/// The longest entrance. A new entrance replaces the keyframes in this much of the clip's start,
/// so changing the easing or the length never leaves parts of the last entrance behind.
pub const MAX_ENTRANCE_SECONDS: f64 = 3.0;

/// How far along (0 to 1) a move is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ease {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Smooth,
    Overshoot,
    Spring,
    Bounce,
    Expo,
}

impl Ease {
    /// Every easing: its id in `kalantra.motion.entrance` and its name.
    pub const ALL: [(Ease, &str, &str); 9] = [
        (Ease::Linear, "linear", "Linear"),
        (Ease::EaseIn, "easeIn", "Ease In"),
        (Ease::EaseOut, "easeOut", "Ease Out"),
        (Ease::EaseInOut, "easeInOut", "Ease In-Out"),
        (Ease::Smooth, "smooth", "Smooth"),
        (Ease::Overshoot, "overshoot", "Overshoot"),
        (Ease::Spring, "spring", "Spring"),
        (Ease::Bounce, "bounce", "Bounce"),
        (Ease::Expo, "expo", "Expo Out"),
    ];

    pub fn from_id(id: &str) -> Option<Ease> {
        Self::ALL.iter().find(|(_, i, _)| i.eq_ignore_ascii_case(id)).map(|(e, _, _)| *e)
    }

    /// Progress at time `u` of the move, both 0 to 1. Overshoot and Spring pass 1 on the way.
    pub fn at(self, u: f64) -> f64 {
        if u <= 0.0 {
            return 0.0;
        }
        if u >= 1.0 {
            return 1.0;
        }
        match self {
            Ease::Linear => u,
            Ease::EaseIn => cubic_bezier_y_for_x(0.42, 0.0, 2.0 / 3.0, 2.0 / 3.0, u),
            Ease::EaseOut => cubic_bezier_y_for_x(1.0 / 3.0, 1.0 / 3.0, 0.58, 1.0, u),
            Ease::EaseInOut => cubic_bezier_y_for_x(0.42, 0.0, 0.58, 1.0, u),
            Ease::Smooth => cubic_bezier_y_for_x(0.22, 0.8, 0.3, 1.0, u),
            Ease::Overshoot => cubic_bezier_y_for_x(0.34, 1.56, 0.64, 1.0, u),
            Ease::Expo => cubic_bezier_y_for_x(0.16, 1.0, 0.3, 1.0, u),
            Ease::Spring => 1.0 - (-6.0 * u).exp() * (12.0 * u).cos(),
            Ease::Bounce => bounce(u),
        }
    }

    /// The keyframe interpolation that plays this easing, for (the first key, the second key).
    /// `None`: keyframes have no such curve, so it is written as a run of keyframes.
    fn native(self) -> Option<(Interpolation, Interpolation)> {
        match self {
            Ease::Linear => Some((Interpolation::Linear, Interpolation::Linear)),
            // a keyframe that leaves slowly, and one that is reached slowly
            Ease::EaseIn => Some((Interpolation::EaseOut, Interpolation::Linear)),
            Ease::EaseOut => Some((Interpolation::Linear, Interpolation::EaseIn)),
            Ease::EaseInOut => Some((Interpolation::EaseOut, Interpolation::EaseIn)),
            _ => None,
        }
    }
}

/// A ball dropped on the target: it lands early and bounces three times.
fn bounce(u: f64) -> f64 {
    let hop = |from: f64, floor: f64| 7.5625 * (u - from).powi(2) + floor;
    if u < 1.0 / 2.75 {
        hop(0.0, 0.0)
    } else if u < 2.0 / 2.75 {
        hop(1.5 / 2.75, 0.75)
    } else if u < 2.5 / 2.75 {
        hop(2.25 / 2.75, 0.9375)
    } else {
        hop(2.625 / 2.75, 0.984_375)
    }
}

/// Where a layer or clip comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Move {
    Fade,
    Rise,
    Slide,
    Grow,
}

impl Move {
    /// Every move: its id in `kalantra.motion.entrance` and its name.
    pub const ALL: [(Move, &str, &str); 4] =
        [(Move::Fade, "fade", "Fade"), (Move::Rise, "rise", "Rise"), (Move::Slide, "slide", "Slide"), (Move::Grow, "grow", "Grow")];

    pub fn from_id(id: &str) -> Option<Move> {
        Self::ALL.iter().find(|(_, i, _)| i.eq_ignore_ascii_case(id)).map(|(m, _, _)| *m)
    }

    /// The start position relative to the resting one, for a frame `(w, h)`.
    fn offset(self, (w, h): (f64, f64)) -> Option<Vec2> {
        match self {
            Move::Rise => Some(Vec2::new(0.0, h * 0.12)),
            Move::Slide => Some(Vec2::new(-w * 0.3, 0.0)),
            Move::Fade | Move::Grow => None,
        }
    }
}

fn lerp(a: &ParamValue, b: &ParamValue, u: f64, max: f64) -> ParamValue {
    match (a, b) {
        (ParamValue::Vec2(a), ParamValue::Vec2(b)) => ParamValue::Vec2(Vec2::new(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u)),
        (ParamValue::Float(a), ParamValue::Float(b)) => ParamValue::Float((a + (b - a) * u).clamp(0.0, max)),
        _ => b.clone(),
    }
}

/// The time of a ramp: its length, and the keyframe time at an offset into it.
struct Span<'a> {
    length: Tick,
    at: &'a dyn Fn(Tick) -> Tick,
}

/// Key `param` from `from` to `to` over `span`. Numbers stay between 0 and `max`.
fn ramp(param: &mut Param, span: &Span, from: ParamValue, to: ParamValue, ease: Ease, max: f64) {
    let key = |param: &mut Param, off: Tick, value: ParamValue, interp: Interpolation| {
        let t = (span.at)(off);
        param.put_keyframe(t, value);
        if let Some(k) = param.keyframes.iter_mut().find(|k| k.time == t) {
            k.interp = interp;
            // the handles of the CSS ease curves, as `Ease::at` has them
            (k.out_influence, k.in_influence) = (0.42, 0.42);
        }
    };
    // a reversed clip plays its keyframes backwards, which would turn a native curve round
    let forward = (span.at)(span.length) > (span.at)(Tick::ZERO);
    if let Some((first, last)) = ease.native().filter(|_| forward) {
        key(param, Tick::ZERO, from, first);
        key(param, span.length, to, last);
        return;
    }
    let steps = ((span.length.seconds() * 30.0).round() as i64).clamp(8, 90);
    for i in 0..=steps {
        let u = i as f64 / steps as f64;
        key(param, Tick(span.length.0 * i / steps), lerp(&from, &to, ease.at(u), max), Interpolation::Linear);
    }
}

fn entrance(s: &mut Session, p: &Value) -> Result<Value> {
    let clip = u64_p(p, "clip").map(ClipId).or_else(|| s.state.selection.first().copied()).ok_or_else(|| bad(ENTRANCE, "select a clip first"))?;
    let move_id = str_p(p, "move").unwrap_or("rise");
    let mv = match move_id {
        "none" => None,
        id => Some(Move::from_id(id).ok_or_else(|| bad(ENTRANCE, format!("unknown move `{id}`")))?),
    };
    let ease_id = str_p(p, "ease").unwrap_or("smooth");
    let ease = Ease::from_id(ease_id).ok_or_else(|| bad(ENTRANCE, format!("unknown ease `{ease_id}`")))?;
    let seconds = f64_p(p, "seconds").unwrap_or(0.8);
    if !(seconds > 0.0 && seconds <= MAX_ENTRANCE_SECONDS) {
        return Err(bad(ENTRANCE, format!("`seconds` is more than 0 and at most {MAX_ENTRANCE_SECONDS}")));
    }
    let rate = s.sequence_rate();
    let label = if mv.is_some() { "Entrance Animation" } else { "Remove Entrance" };
    let keyframes = s.edit_sequence(label, |q, _, _| {
        let (w, h) = (f64::from(q.settings.width), f64::from(q.settings.height));
        let track = q.find_item(clip).ok_or(kalantra_edit::EditError::NoItem(clip))?.0;
        if q.track(track).is_some_and(|t| t.locked) {
            return Err(kalantra_edit::EditError::Locked.into());
        }
        let (_, it) = q.find_item_mut(clip).ok_or(kalantra_edit::EditError::NoItem(clip))?;
        let (start, last) = (it.start, (it.end() - rate.frame_duration()).max(it.start));
        let clock = it.clone();
        let at = |off: Tick| clock.effect_time_at((start + off).min(last));
        let window = Tick::from_seconds_f64(MAX_ENTRANCE_SECONDS).min(last - start);
        let length = rate.snap_nearest(Tick::from_seconds_f64(seconds)).max(rate.frame_duration()).min(window);
        if at(Tick::ZERO) == at(length) {
            return Err(bad(ENTRANCE, "the clip is too short or its frame is held, so it has no time to animate"));
        }
        let (a, b) = (at(Tick::ZERO).min(at(window)), at(Tick::ZERO).max(at(window)));
        // Where the clip rests once it is on, with the last entrance's keyframes taken out.
        let settle = |prm: &mut Param| {
            let rest = prm.value_at(at(window));
            let had = prm.keyframes.len();
            prm.keyframes.retain(|k| k.time < a || k.time > b);
            if prm.keyframes.is_empty() {
                prm.value = rest.clone();
            } else if prm.keyframes.len() < had {
                // the clip's own later animation starts from the same place as before
                prm.put_keyframe(at(window), rest.clone());
            }
            rest
        };
        let mut n = 0;
        let mut found = false;
        for e in &mut it.effects {
            let ids: &[&str] = match e.effect.as_str() {
                "motion" => &["position", "scale", "scale_width"],
                "opacity" => &["opacity"],
                _ => continue,
            };
            found = true;
            for id in ids {
                let Some(prm) = e.param_mut(id) else { continue };
                let rest = settle(prm);
                let Some(mv) = mv else { continue };
                let (from, max) = match (*id, &rest) {
                    ("position", ParamValue::Vec2(r)) => {
                        let Some(o) = mv.offset((w, h)) else { continue };
                        // a clip that was never moved rests in the middle of the frame
                        let r = if r.x.is_finite() && r.y.is_finite() { *r } else { Vec2::new(w / 2.0, h / 2.0) };
                        let span = Span { length, at: &at };
                        ramp(prm, &span, ParamValue::Vec2(Vec2::new(r.x + o.x, r.y + o.y)), ParamValue::Vec2(r), ease, f64::MAX);
                        n += prm.keyframes.len();
                        continue;
                    }
                    ("scale" | "scale_width", _) if mv == Move::Grow => (ParamValue::Float(0.0), 10_000.0),
                    ("opacity", _) => (ParamValue::Float(0.0), 100.0),
                    _ => continue,
                };
                ramp(prm, &Span { length, at: &at }, from, rest, ease, max);
                n += prm.keyframes.len();
            }
        }
        if !found {
            return Err(bad(ENTRANCE, "the clip has no picture to animate"));
        }
        Ok(n)
    })?;
    Ok(json!({"clip": clip.0, "move": move_id, "ease": ease_id, "keyframes": keyframes}))
}

/// What a template's layer shows. Lengths are for a 960 × 540 frame.
#[derive(Clone, Copy)]
enum Part {
    Text {
        text: &'static str,
        size: f64,
        bold: bool,
    },
    Shape {
        shape: u32,
        size: (f64, f64),
        corner: f64,
    },
    /// The part of a ring that is filled, clockwise from the top.
    Arc {
        radius: f64,
        thick: f64,
        share: f64,
    },
    /// A bar that grows up from its foot, at the layer's position.
    Bar {
        size: (f64, f64),
    },
    /// Whole seconds counting down to 1.
    Countdown {
        size: f64,
    },
}

const RECTANGLE: u32 = 0;
const ELLIPSE: u32 = 1;
const POLYGON: u32 = 2;
const PATH: u32 = 3;

#[derive(Clone, Copy)]
struct Piece {
    name: &'static str,
    part: Part,
    /// The centre, in a 960 × 540 frame.
    at: (f64, f64),
    /// Fill, sRGB. `None` draws the outline only.
    fill: Option<[f32; 3]>,
    /// Outline colour and width.
    stroke: Option<([f32; 3], f64)>,
    opacity: f64,
    enter: Option<Move>,
    /// Seconds after the clip starts.
    delay: f64,
}

const GOLD: [f32; 3] = [0.91, 0.66, 0.25];
const PALE_GOLD: [f32; 3] = [0.96, 0.78, 0.45];
const INK: [f32; 3] = [0.06, 0.08, 0.12];
const PAPER: [f32; 3] = [0.93, 0.95, 0.96];
const BLUE: [f32; 3] = [0.36, 0.69, 0.91];
const RED: [f32; 3] = [0.9, 0.22, 0.23];

const fn text(name: &'static str, text: &'static str, size: f64, bold: bool, at: (f64, f64), enter: Move, delay: f64) -> Piece {
    Piece { name, part: Part::Text { text, size, bold }, at, fill: Some(PAPER), stroke: None, opacity: 100.0, enter: Some(enter), delay }
}
const fn shape(name: &'static str, shape: u32, size: (f64, f64), at: (f64, f64), fill: [f32; 3], enter: Move, delay: f64) -> Piece {
    Piece { name, part: Part::Shape { shape, size, corner: 0.0 }, at, fill: Some(fill), stroke: None, opacity: 100.0, enter: Some(enter), delay }
}
const fn bar(name: &'static str, x: f64, height: f64, delay: f64) -> Piece {
    Piece { name, part: Part::Bar { size: (58.0, height) }, at: (x, 420.0), fill: Some(BLUE), stroke: None, opacity: 100.0, enter: Some(Move::Grow), delay }
}

/// A ready-made animated title.
pub struct MotionTemplate {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    /// How long it lasts unless the command says otherwise.
    seconds: f64,
    /// Back to front.
    pieces: &'static [Piece],
}

pub const TEMPLATES: &[MotionTemplate] = &[
    MotionTemplate {
        id: "hero",
        name: "Kinetic Hero Title",
        category: "Titles",
        seconds: 5.0,
        pieces: &[
            text("Word 1", "MAKE", 92.0, true, (250.0, 270.0), Move::Rise, 0.0),
            text("Word 2", "IT", 92.0, true, (460.0, 270.0), Move::Rise, 0.12),
            text("Word 3", "MOVE", 92.0, true, (664.0, 270.0), Move::Rise, 0.24),
        ],
    },
    MotionTemplate {
        id: "lowerThird",
        name: "Minimal Lower Third",
        category: "Lower Thirds",
        seconds: 5.0,
        pieces: &[
            text("Name", "Your Name", 30.0, true, (480.0, 424.0), Move::Slide, 0.0),
            shape("Line", RECTANGLE, (260.0, 2.0), (480.0, 446.0), GOLD, Move::Slide, 0.1),
            Piece { fill: Some(GOLD), ..text("Role", "Role or company", 19.0, false, (480.0, 464.0), Move::Slide, 0.2) },
        ],
    },
    MotionTemplate {
        id: "plate",
        name: "Plate Lower Third",
        category: "Lower Thirds",
        seconds: 5.0,
        pieces: &[
            Piece { opacity: 90.0, ..shape("Plate", RECTANGLE, (280.0, 78.0), (210.0, 440.0), INK, Move::Rise, 0.0) },
            shape("Accent", RECTANGLE, (7.0, 78.0), (73.5, 440.0), GOLD, Move::Rise, 0.0),
            text("Name", "Your Name", 30.0, true, (213.0, 426.0), Move::Rise, 0.1),
            Piece { fill: Some(GOLD), ..text("Role", "Role or company", 19.0, false, (213.0, 458.0), Move::Rise, 0.2) },
        ],
    },
    MotionTemplate {
        id: "callout",
        name: "Glass Callout",
        category: "Callouts",
        seconds: 5.0,
        pieces: &[
            Piece { fill: None, stroke: Some((PALE_GOLD, 3.0)), ..shape("Target", ELLIPSE, (34.0, 34.0), (330.0, 330.0), PALE_GOLD, Move::Grow, 0.0) },
            shape("Line", RECTANGLE, (92.0, 2.0), (410.0, 284.0), PALE_GOLD, Move::Fade, 0.15),
            Piece {
                part: Part::Shape { shape: RECTANGLE, size: (270.0, 96.0), corner: 14.0 },
                stroke: Some((PAPER, 2.0)),
                opacity: 35.0,
                ..shape("Glass", RECTANGLE, (0.0, 0.0), (600.0, 236.0), BLUE, Move::Grow, 0.3)
            },
            text("Detail", "Detail to point out", 24.0, true, (600.0, 236.0), Move::Fade, 0.45),
        ],
    },
    MotionTemplate {
        id: "bars",
        name: "Animated Bar Chart",
        category: "Infographics",
        seconds: 5.0,
        pieces: &[
            text("Heading", "Growth by quarter", 34.0, true, (480.0, 150.0), Move::Rise, 0.0),
            bar("Bar 1", 312.0, 69.0, 0.2),
            bar("Bar 2", 396.0, 110.0, 0.3),
            bar("Bar 3", 480.0, 142.0, 0.4),
            bar("Bar 4", 564.0, 186.0, 0.5),
            bar("Bar 5", 648.0, 220.0, 0.6),
        ],
    },
    MotionTemplate {
        id: "progress",
        name: "Progress Ring",
        category: "Infographics",
        seconds: 5.0,
        pieces: &[
            Piece { fill: None, stroke: Some((PAPER, 14.0)), opacity: 20.0, ..shape("Track", ELLIPSE, (216.0, 216.0), (480.0, 270.0), PAPER, Move::Grow, 0.0) },
            Piece { part: Part::Arc { radius: 108.0, thick: 14.0, share: 0.72 }, ..shape("Ring", PATH, (0.0, 0.0), (480.0, 270.0), GOLD, Move::Grow, 0.1) },
            text("Value", "72%", 58.0, true, (480.0, 270.0), Move::Fade, 0.25),
        ],
    },
    MotionTemplate {
        id: "banner",
        name: "Split Wipe Banner",
        category: "Titles",
        seconds: 5.0,
        pieces: &[
            shape("Banner", RECTANGLE, (620.0, 96.0), (480.0, 270.0), GOLD, Move::Slide, 0.0),
            Piece { fill: Some(INK), ..text("Text", "NEW EPISODE", 52.0, true, (480.0, 270.0), Move::Rise, 0.3) },
        ],
    },
    MotionTemplate {
        id: "subscribe",
        name: "Social Subscribe",
        category: "Callouts",
        seconds: 5.0,
        pieces: &[
            Piece {
                part: Part::Shape { shape: RECTANGLE, size: (300.0, 78.0), corner: 39.0 },
                ..shape("Button", RECTANGLE, (0.0, 0.0), (480.0, 420.0), RED, Move::Grow, 0.0)
            },
            text("Text", "SUBSCRIBE", 32.0, true, (480.0, 420.0), Move::Fade, 0.2),
        ],
    },
    MotionTemplate {
        id: "countdown",
        name: "Countdown Timer",
        category: "Titles",
        seconds: 3.0,
        pieces: &[
            Piece {
                fill: None,
                stroke: Some((PALE_GOLD, 5.0)),
                enter: None,
                ..shape("Ring", ELLIPSE, (220.0, 220.0), (480.0, 270.0), PALE_GOLD, Move::Fade, 0.0)
            },
            Piece { part: Part::Countdown { size: 130.0 }, ..text("Number", "", 0.0, true, (480.0, 270.0), Move::Grow, 0.0) },
        ],
    },
    MotionTemplate {
        id: "logo",
        name: "Logo Reveal",
        category: "Logo Reveals",
        seconds: 5.0,
        pieces: &[
            shape("Mark", POLYGON, (130.0, 130.0), (480.0, 220.0), PALE_GOLD, Move::Grow, 0.0),
            text("Name", "YOUR BRAND", 44.0, true, (480.0, 340.0), Move::Rise, 0.3),
            shape("Rule", RECTANGLE, (120.0, 3.0), (480.0, 380.0), GOLD, Move::Grow, 0.5),
        ],
    },
];

/// How long a layer of a template takes to come on.
const PIECE_SECONDS: f64 = 0.8;

fn put(e: &mut EffectInstance, id: &str, value: ParamValue) {
    e.params.insert(id.into(), Param::new(value));
}

/// The layer of `piece` in a frame `(w, h)`, on a clip `seconds` long.
fn layer(piece: &Piece, (w, h): (f64, f64), seconds: f64) -> EffectInstance {
    let k = (w / 960.0).min(h / 540.0);
    let pos = Vec2::new(w / 2.0 + (piece.at.0 - 480.0) * k, h / 2.0 + (piece.at.1 - 270.0) * k);
    let at_baseline = |size: f64| Vec2::new(pos.x, pos.y + size * k * 0.36);
    let text_layer = |text: &str, size: f64, bold: bool| {
        let mut e = new_text_layer(text, at_baseline(size), size * k);
        put(&mut e, "align", ParamValue::Choice(1));
        put(&mut e, "font_style", ParamValue::Text(if bold { "Bold" } else { "Regular" }.into()));
        e
    };
    let mut e = match piece.part {
        Part::Text { text, size, bold } => text_layer(text, size, bold),
        Part::Countdown { size } => {
            let mut e = text_layer("", size, true);
            let from = (seconds.ceil() as i64).max(1);
            let mut prm = Param::new(ParamValue::Text(from.to_string()));
            for i in 0..from {
                prm.put_keyframe(Tick::from_seconds_f64(i as f64), ParamValue::Text((from - i).to_string()));
            }
            e.params.insert("text".into(), prm);
            e
        }
        Part::Shape { shape, size, corner } => {
            let mut e = new_shape_layer(shape, pos, Vec2::new(size.0 * k, size.1 * k), vec![]);
            put(&mut e, "corner_radius", ParamValue::Float(corner * k));
            e
        }
        Part::Bar { size } => {
            let mut e = new_shape_layer(RECTANGLE, pos, Vec2::new(size.0 * k, size.1 * k), vec![]);
            // the foot stays put while the height grows
            put(&mut e, "anchor", ParamValue::Vec2(Vec2::new(0.0, size.1 * k / 2.0)));
            put(&mut e, "uniform_scale", ParamValue::Bool(false));
            e
        }
        Part::Arc { radius, thick, share } => {
            let steps = 72;
            let at = |r: f64, i: i32| {
                let a = share * f64::from(i) / f64::from(steps) * std::f64::consts::TAU;
                [(r * k * a.sin()) as f32, (-r * k * a.cos()) as f32]
            };
            let (inner, outer) = (radius - thick / 2.0, radius + thick / 2.0);
            let points = (0..=steps).map(|i| at(outer, i)).chain((0..=steps).rev().map(|i| at(inner, i))).collect();
            new_shape_layer(PATH, pos, Vec2::new(outer * 2.0 * k, outer * 2.0 * k), points)
        }
    };
    let rgb = |c: [f32; 3]| ParamValue::Color([c[0], c[1], c[2], 1.0]);
    put(&mut e, "name", ParamValue::Text(piece.name.into()));
    put(&mut e, "fill", ParamValue::Bool(piece.fill.is_some()));
    if let Some(c) = piece.fill {
        put(&mut e, "fill_color", rgb(c));
    }
    if let Some((c, width)) = piece.stroke {
        put(&mut e, "stroke", ParamValue::Bool(true));
        put(&mut e, "stroke_color", rgb(c));
        put(&mut e, "stroke_width", ParamValue::Float(width * k));
        // the outline runs along the edge, half inside and half outside
        let center = STROKE_OPTS.iter().position(|o| *o == "Center").unwrap_or(0);
        put(&mut e, "stroke_type", ParamValue::Choice(center as u32));
    }
    put(&mut e, "opacity", ParamValue::Float(piece.opacity));
    animate(&mut e, piece, (w, h), seconds);
    e
}

fn animate(e: &mut EffectInstance, piece: &Piece, frame: (f64, f64), seconds: f64) {
    let Some(mv) = piece.enter else { return };
    // Each number of a countdown pops on; anything else comes on once.
    let starts: Vec<f64> = match piece.part {
        Part::Countdown { .. } => (0..(seconds.ceil() as i64).max(1)).map(|i| i as f64).collect(),
        _ => vec![piece.delay],
    };
    let length = match piece.part {
        Part::Countdown { .. } => 0.3,
        // a short clip still shows the whole entrance
        _ => PIECE_SECONDS.min((seconds - piece.delay).max(0.1)),
    };
    for start in starts {
        let start = Tick::from_seconds_f64(start);
        // the last number stays as it was until the next one starts
        if start > Tick::ZERO && matches!(piece.part, Part::Countdown { .. }) {
            for id in ["opacity", "scale"] {
                if let Some(prm) = e.param_mut(id) {
                    let rest = prm.value_at(start);
                    prm.put_keyframe(start - Tick(1), rest);
                }
            }
        }
        let at = |off: Tick| start + off;
        let span = Span { length: Tick::from_seconds_f64(length), at: &at };
        if let Some(prm) = e.param_mut("opacity") {
            let rest = ParamValue::Float(piece.opacity);
            ramp(prm, &span, ParamValue::Float(0.0), rest, Ease::EaseOut, 100.0);
        }
        if mv == Move::Grow
            && let Some(prm) = e.param_mut("scale")
        {
            ramp(prm, &span, ParamValue::Float(0.0), ParamValue::Float(100.0), Ease::Overshoot, 100_000.0);
        }
        if let Some(o) = mv.offset(frame)
            && let Some(prm) = e.param_mut("position")
            && let ParamValue::Vec2(rest) = prm.value
        {
            ramp(prm, &span, ParamValue::Vec2(Vec2::new(rest.x + o.x, rest.y + o.y)), ParamValue::Vec2(rest), Ease::Smooth, f64::MAX);
        }
    }
}

fn template(s: &mut Session, p: &Value) -> Result<Value> {
    let id = str_p(p, "template").ok_or_else(|| bad(TEMPLATE, "need `template`"))?;
    let t = TEMPLATES
        .iter()
        .find(|t| t.id.eq_ignore_ascii_case(id) || t.name.eq_ignore_ascii_case(id))
        .ok_or_else(|| bad(TEMPLATE, format!("unknown template `{id}`")))?;
    let seconds = f64_p(p, "seconds").unwrap_or(t.seconds);
    if !(0.5..=600.0).contains(&seconds) {
        return Err(bad(TEMPLATE, "`seconds` is from 0.5 to 600"));
    }
    let q = s.active_sequence().ok_or(EngineError::NoSequence)?;
    let frame = (f64::from(q.settings.width), f64::from(q.settings.height));
    let layers: Vec<_> = t.pieces.iter().map(|piece| layer(piece, frame, seconds)).collect();
    let n = layers.len();
    let clip = crate::graphics::new_layers_clip(s, TEMPLATE, layers, t.name, seconds, p)?;
    Ok(json!({"clip": clip.0, "template": t.id, "layers": n}))
}

pub fn commands() -> Vec<CommandSpec> {
    let spec =
        |id, label, params, run, enabled, journal| CommandSpec { id, label, menu: &[], shortcut: None, params, enabled, run, journal, named: NamedKeys::NONE };
    vec![
        spec(
            TEMPLATE,
            "Add Motion Template",
            r#"{"template":"hero|lowerThird|plate|callout|bars|progress|banner|subscribe|countdown|logo","seconds":f64?,"track":index?,"time":ticks?}"#,
            template,
            has_seq,
            true,
        ),
        spec(
            ENTRANCE,
            "Entrance Animation",
            r#"{"clip":id?,"move":"fade|rise|slide|grow|none"="rise","ease":"linear|easeIn|easeOut|easeInOut|smooth|overshoot|spring|bounce|expo"="smooth","seconds":f64=0.8} (replaces the position, scale and opacity keyframes in the clip's first 3 seconds; "none" removes them)"#,
            entrance,
            has_seq,
            true,
        ),
        spec(
            "kalantra.motion.templates",
            "List Motion Templates",
            "{}",
            |_, _| Ok(TEMPLATES.iter().map(|t| json!({"id": t.id, "name": t.name, "category": t.category, "seconds": t.seconds})).collect()),
            always,
            false,
        ),
    ]
}
