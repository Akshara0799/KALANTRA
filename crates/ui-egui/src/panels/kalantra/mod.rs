//! Kalantra 16-Page DaVinci Resolve Studio Shell and page dispatcher.

use egui::{Color32, CornerRadius, Rect, RichText, Stroke, Vec2};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;
use crate::state::Mode;

pub mod page_audio_bar;
pub mod page_captions_bar;
pub mod page_collab;
pub mod page_collab_studio;
pub mod page_color_bar;
pub mod page_ecosystem;
pub mod page_edit_bar;
pub mod page_effects_bar;
pub mod page_export;
pub mod page_generative;
pub mod page_home_extras;
pub mod page_media;
pub mod page_media_studio;
pub mod page_org_studio;
pub mod page_motion;
pub mod page_motion_bar;
pub mod page_project;
pub mod page_review;
pub mod page_review_studio;
pub mod page_script;
pub mod page_settings;
pub mod page_settings_studio;
pub mod page_vfx;
pub mod page_vfx_3d;
pub mod page_vfx_spline;
pub mod studio_actions;

/// All 16 consolidated pages from the Kalantra Studio specification.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum KalantraPage {
    Home,
    Project,
    Media,
    Review,
    #[default]
    Edit,
    Effects,
    Color,
    Audio,
    Vfx,
    Motion,
    Script,
    Generative,
    Captions,
    Collab,
    Export,
    Settings,
}

impl KalantraPage {
    pub const ALL: [KalantraPage; 16] = [
        KalantraPage::Home,
        KalantraPage::Project,
        KalantraPage::Media,
        KalantraPage::Review,
        KalantraPage::Edit,
        KalantraPage::Effects,
        KalantraPage::Color,
        KalantraPage::Audio,
        KalantraPage::Vfx,
        KalantraPage::Motion,
        KalantraPage::Script,
        KalantraPage::Generative,
        KalantraPage::Captions,
        KalantraPage::Collab,
        KalantraPage::Export,
        KalantraPage::Settings,
    ];

    pub fn number(self) -> u8 {
        match self {
            Self::Home => 1,
            Self::Project => 2,
            Self::Media => 3,
            Self::Review => 4,
            Self::Edit => 5,
            Self::Effects => 6,
            Self::Color => 7,
            Self::Audio => 8,
            Self::Vfx => 9,
            Self::Motion => 10,
            Self::Script => 11,
            Self::Generative => 12,
            Self::Captions => 13,
            Self::Collab => 14,
            Self::Export => 15,
            Self::Settings => 16,
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Home => "Home",
            Self::Project => "Project",
            Self::Media => "Media",
            Self::Review => "Review",
            Self::Edit => "Edit",
            Self::Effects => "Effects",
            Self::Color => "Color",
            Self::Audio => "Audio",
            Self::Vfx => "VFX",
            Self::Motion => "Motion",
            Self::Script => "Script",
            Self::Generative => "Gen AI",
            Self::Captions => "Captions",
            Self::Collab => "Cloud",
            Self::Export => "Deliver",
            Self::Settings => "Settings",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Home => "Home & Project Launcher",
            Self::Project => "Project Setup & Management",
            Self::Media => "Media Ingest, Asset Library & Capture",
            Self::Review => "Source Viewer, Review & Collaboration",
            Self::Edit => "Timeline Editing & Multicam",
            Self::Effects => "Effects & Transitions Library",
            Self::Color => "Color, HDR & Photo Studio",
            Self::Audio => "Audio Post, Music & Sound Design",
            Self::Vfx => "VFX, Compositing & 3D Studio",
            Self::Motion => "Motion Graphics, Titles, Shapes & Vector",
            Self::Script => "Script, Breakdown & Storyboard",
            Self::Generative => "Generative Media Studio",
            Self::Captions => "Captions, Transcription & Localization",
            Self::Collab => "Collaboration, Review & Cloud Hub",
            Self::Export => "Export, Mastering & Quality Control",
            Self::Settings => "Profile, Settings & Security",
        }
    }

    pub fn glyph(self) -> &'static str {
        match self {
            Self::Home => "⌂",
            Self::Project => "❖",
            Self::Media => "▣",
            Self::Review => "◎",
            Self::Edit => "✂",
            Self::Effects => "✦",
            Self::Color => "◐",
            Self::Audio => "♫",
            Self::Vfx => "⬡",
            Self::Motion => "◈",
            Self::Script => "▤",
            Self::Generative => "✧",
            Self::Captions => "▤",
            Self::Collab => "☁",
            Self::Export => "▶",
            Self::Settings => "⚙",
        }
    }

    pub fn requires_project(self) -> bool {
        !matches!(self, Self::Home | Self::Settings)
    }

    pub fn workspace_name(self) -> Option<&'static str> {
        match self {
            Self::Edit => Some("Editing"),
            Self::Effects => Some("Effects"),
            Self::Color => Some("Color"),
            Self::Audio => Some("Audio"),
            Self::Motion => Some("Captions and Graphics"),
            Self::Captions => Some("Captions and Graphics"),
            _ => None,
        }
    }
}

/// Transient UI state for all Kalantra 16-page tools, drafts, and command palette.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct KalantraUiState {
    pub page: KalantraPage,
    pub palette_open: bool,
    pub palette_query: String,
    pub home_search: String,
    pub home_filter: String,
    pub home_sort: String,
    pub pinned_projects: Vec<String>,
    pub onboarding_dismissed: bool,
    pub project_name_draft: String,
    pub project_branch_draft: String,
    pub snapshot_label: String,
    pub snapshot_notes: String,
    pub compare_rev_a: Option<u64>,
    pub compare_result: String,
    pub meta_director: String,
    pub meta_client: String,
    pub meta_code: String,
    pub meta_reel_prefix: String,
    pub meta_naming: String,
    pub media_tag_input: String,
    pub media_filter: String,
    pub watch_folder_draft: String,
    pub media_reel_draft: String,
    pub media_scene_draft: String,
    pub media_take_draft: String,
    pub media_slate_draft: String,
    pub media_debayer: String,
    pub review_compare_mode: String,
    pub review_wipe: f32,
    pub review_range_mode: bool,
    pub review_ann_x: f32,
    pub review_ann_y: f32,
    pub review_comment_text: String,
    pub review_comment_category: String,
    pub review_author: String,
    pub review_shape: String,
    pub review_reply_draft: String,
    pub review_reply_target: Option<u64>,
    pub collab_name: String,
    pub collab_role: String,
    pub collab_download: bool,
    pub effect_macro_name: String,
    pub color_look_name: String,
    pub vfx_selected_node: Option<u64>,
    pub vfx_connect_from: Option<u64>,
    pub vfx_tab: String,
    pub script_tab: String,
    pub script_block_kind: String,
    pub script_block_text: String,
    pub script_scene_tag: String,
    pub sb_title: String,
    pub sb_scene: String,
    pub sb_shot: String,
    pub sb_angle: String,
    pub sb_size: String,
    pub gen_modality: String,
    /// Tantra's column on the Generative page (shown unless closed there).
    pub gen_tantra_open: bool,
    pub gen_operation: String,
    pub gen_prompt: String,
    pub gen_negative_prompt: String,
    pub gen_provider: String,
    pub gen_aspect: String,
    pub gen_duration: f64,
    pub gen_bpm: f64,
    pub gen_emotion: String,
    pub gen_lang: String,
    pub gen_insert_timeline: bool,
    pub gen_template_name: String,
    pub style_name: String,
    pub style_kind: String,
    pub style_notes: String,
    pub export_watermarked: bool,
    pub settings_section: String,
    pub profile_name: String,
    pub profile_email: String,
    pub profile_verified: bool,
    pub profile_mfa: bool,
    pub profile_plan: String,
    pub auth_signed_in: bool,
    pub auth_mode: String,
    #[serde(skip)]
    pub auth_password_draft: String,
    pub auth_token: String,
    pub active_sessions: Vec<String>,
    pub ai_monthly_budget_usd: f64,
    pub ai_local_only: bool,
    pub ai_training_consent: bool,
    pub vault_provider: String,
    #[serde(skip)]
    pub vault_key_masked: String,
    #[serde(skip)]
    pub gemini_key_masked: String,
    #[serde(skip)]
    pub caption_translate_lang: String,
    /// A request for the web page's media-generation script (apps/kalantra-web): API keys and
    /// generation jobs, handed over through localStorage.
    pub web_bridge_request: Option<String>,
    pub crop_left: f64,
    pub crop_top: f64,
    pub crop_right: f64,
    pub crop_bottom: f64,
    pub chroma_color: [f32; 4],
    pub chroma_tolerance: f64,
    pub chroma_soften: f64,
    pub chroma_choke: f64,
    pub chroma_output: u32,
    pub color_wheels_tab: String,
    pub audio_graph_tab: String,
    pub effects_cat_tab: String,
    pub last_mode: Mode,
}

impl Default for KalantraUiState {
    fn default() -> Self {
        Self {
            page: KalantraPage::Edit,
            palette_open: false,
            palette_query: String::new(),
            home_search: String::new(),
            home_filter: "All".into(),
            home_sort: "Last Opened".into(),
            pinned_projects: Vec::new(),
            onboarding_dismissed: false,
            project_name_draft: String::new(),
            project_branch_draft: "main".into(),
            snapshot_label: "Cut Checkpoint".into(),
            snapshot_notes: String::new(),
            compare_rev_a: None,
            compare_result: String::new(),
            meta_director: String::new(),
            meta_client: String::new(),
            meta_code: String::new(),
            meta_reel_prefix: "A001".into(),
            meta_naming: "{project}_{seq}_{date}".into(),
            media_tag_input: String::new(),
            media_filter: "All".into(),
            watch_folder_draft: String::new(),
            media_reel_draft: "A001".into(),
            media_scene_draft: "1".into(),
            media_take_draft: "1".into(),
            media_slate_draft: "S01".into(),
            media_debayer: "Full Quality".into(),
            review_compare_mode: "Side-by-Side".into(),
            review_wipe: 0.5,
            review_range_mode: false,
            review_ann_x: 0.5,
            review_ann_y: 0.45,
            review_comment_text: String::new(),
            review_comment_category: "Note".into(),
            review_author: "Director".into(),
            review_shape: "pin".into(),
            review_reply_draft: String::new(),
            review_reply_target: None,
            collab_name: String::new(),
            collab_role: "Reviewer".into(),
            collab_download: true,
            effect_macro_name: String::new(),
            color_look_name: String::new(),
            vfx_selected_node: Some(2),
            vfx_connect_from: None,
            vfx_tab: "chroma".into(),
            script_tab: "lined".into(),
            script_block_kind: "SceneHeading".into(),
            script_block_text: String::new(),
            script_scene_tag: "SC-01".into(),
            sb_title: String::new(),
            sb_scene: "1".into(),
            sb_shot: "A".into(),
            sb_angle: "Eye Level".into(),
            sb_size: "Medium Shot".into(),
            gen_modality: "Image".into(),
            gen_tantra_open: true,
            gen_operation: "Generate".into(),
            gen_prompt: String::new(),
            gen_negative_prompt: String::new(),
            gen_provider: "Gemini AI (Imagen / Veo / Audio)".into(),
            gen_aspect: "16:9".into(),
            gen_duration: 5.0,
            gen_bpm: 112.0,
            gen_emotion: "Neutral".into(),
            gen_lang: "es".into(),
            gen_insert_timeline: true,
            gen_template_name: String::new(),
            style_name: String::new(),
            style_kind: "VisualStyle".into(),
            style_notes: String::new(),
            export_watermarked: false,
            // The page opens on the account: the preferences window covers the page's tabs.
            settings_section: "account".into(),
            profile_name: "Kalantra Creator".into(),
            profile_email: "creator@kalantra.studio".into(),
            profile_verified: true,
            profile_mfa: true,
            profile_plan: "Kalantra Studio Pro".into(),
            auth_signed_in: false,
            auth_mode: "signin".into(),
            auth_password_draft: String::new(),
            auth_token: String::new(),
            active_sessions: vec!["This Browser / Desktop Session (Active)".into(), "Studio Workstation macOS (Idle)".into()],
            ai_monthly_budget_usd: 50.0,
            ai_local_only: false,
            ai_training_consent: false,
            vault_provider: "Gemini + OpenAI + Kalantra Studio".into(),
            vault_key_masked: String::new(),
            gemini_key_masked: String::new(),
            caption_translate_lang: "es".into(),
            web_bridge_request: None,
            crop_left: 0.0,
            crop_top: 0.0,
            crop_right: 0.0,
            crop_bottom: 0.0,
            chroma_color: [0.0, 0.69, 0.25, 1.0],
            chroma_tolerance: 48.0,
            chroma_soften: 15.0,
            chroma_choke: 8.0,
            chroma_output: 0,
            color_wheels_tab: "wheels".into(),
            audio_graph_tab: "eq".into(),
            effects_cat_tab: "transitions".into(),
            last_mode: Mode::Home,
        }
    }
}

/// The clip a page's bar acts on: the one selected on the timeline. With none selected it says so
/// and returns `None`; it never picks or makes a clip (it used to change the first clip on the
/// timeline, or place or generate one, and change that). It still opens a project and a sequence
/// when there are none, which changes no existing work.
pub(crate) fn ensure_clip_ready(app: &mut kalantraApp) -> Option<u64> {
    if !app.project_open() {
        let _ = app.session.execute("file.newProject", json!({"name": "Untitled Studio", "force": true}));
    }
    if app.session.active_sequence().is_none() {
        let _ = app.session.execute("file.newSequence", json!({"name": "Sequence 01", "width": 1920, "height": 1080, "fps": 29.97}));
    }
    let selected = app.session.state.selection.first().map(|c| c.0);
    if selected.is_none() {
        app.ui.status = "Select a clip on the timeline first".into();
    }
    selected
}

/// Give a widget its automation id, by which `ui.click` and `ui.elements` find it, and a name for screen readers if it
/// has none.
pub(crate) fn key(id: &str, response: &egui::Response, label: &str) {
    response.ctx.accesskit_node_builder(response.id, |node| {
        node.set_author_id(id.to_owned());
        if node.label().is_none_or(|name| name.trim().is_empty()) {
            node.set_label(label.to_owned());
        }
    });
}

/// The clip that has, or would get, `effect`: the first selected one of the effect's kind. With only
/// the picture of a clip selected, an audio effect goes on the sound linked to it.
pub(crate) fn effect_target(app: &kalantraApp, effect: &str) -> Option<kalantra_project::ClipId> {
    let q = app.session.active_sequence()?;
    let audio = kalantra_project::find_effect(effect)?.kind == kalantra_project::EffectKind::Audio;
    let kind = if audio { kalantra_project::TrackKind::Audio } else { kalantra_project::TrackKind::Video };
    let of_kind = |c: &kalantra_project::ClipId| q.find_item(*c).and_then(|(t, _)| q.track(t)).is_some_and(|t| t.kind == kind);
    let selected = &app.session.state.selection;
    selected.iter().copied().find(&of_kind).or_else(|| {
        let link = q.find_item(*selected.first()?)?.1.link?;
        q.tracks(kind).iter().flat_map(|t| &t.items).find(|it| it.link == Some(link)).map(|it| it.id)
    })
}

/// `param` of `effect` on the selected clip, at the playhead. `None` when no clip is selected or it
/// does not have the effect, so a panel never shows one clip's values and edits another.
pub(crate) fn selected_param(app: &kalantraApp, effect: &str, param: &str) -> Option<kalantra_project::ParamValue> {
    let clip = effect_target(app, effect)?;
    let (_, it) = app.session.active_sequence()?.find_item(clip)?;
    let last = (it.end() - kalantra_time::Tick(1)).max(it.start);
    let at = it.effect_time_at(app.session.playhead().clamp(it.start, last));
    Some(it.effects.iter().find(|e| e.effect == effect)?.param(param)?.value_at(at))
}

pub(crate) fn selected_float(app: &kalantraApp, effect: &str, param: &str, default: f64) -> f64 {
    selected_param(app, effect, param).and_then(|v| v.as_f64()).unwrap_or(default)
}

/// Set parameters of `effect` on the selected clip, adding the effect first if the clip lacks it.
/// One undo step; with `drag`, every call of the same drag is one step (`begin` on its first call).
pub(crate) fn set_selected_params(app: &mut kalantraApp, effect: &str, params: &[(&str, serde_json::Value)], drag: Option<&str>, begin: bool) {
    if ensure_clip_ready(app).is_none() {
        return;
    }
    let Some(target) = effect_target(app, effect) else {
        app.ui.status = "The selected clip has nothing this effect works on".into();
        return;
    };
    let clip = target.0;
    let missing = app
        .session
        .active_sequence()
        .and_then(|q| q.find_item(target))
        .is_some_and(|(_, it)| !it.effects.iter().any(|e| e.effect == effect));
    let set = |s: &mut kalantra_engine::Session| -> kalantra_engine::Result<()> {
        if missing {
            s.execute("effects.apply", json!({"clips": [clip], "effect": effect}))?;
        }
        for (i, (param, value)) in params.iter().enumerate() {
            let mut p = json!({"clip": clip, "effect": effect, "param": param, "value": value});
            if let Some(key) = drag {
                p["merge"] = json!(key);
                p["begin"] = json!(begin && i == 0);
            }
            s.execute("effects.setParam", p)?;
        }
        Ok(())
    };
    let result = match drag {
        Some(_) if !missing => set(&mut app.session),
        _ => app.session.edit_group("Change Effect Parameter", set),
    };
    if let Err(e) = result {
        app.ui.status = e.to_string();
    }
}

/// Switches to one of the 16 Kalantra pages, keeping `Mode` and workspace synchronized.
pub fn switch_page(app: &mut kalantraApp, page: KalantraPage) {
    if page.requires_project() && !app.project_open() {
        let _ = app.session.execute("file.newProject", json!({"name": "Untitled Studio", "force": true}));
        let _ = app.session.execute("file.newSequence", json!({"name": "Sequence 01", "width": 1920, "height": 1080, "fps": 29.97}));
    }
    app.ui.kalantra.page = page;
    match page {
        KalantraPage::Home => {
            app.ui.mode = Mode::Home;
            app.ui.kalantra.last_mode = Mode::Home;
        }
        KalantraPage::Export => {
            app.set_mode(Mode::Export);
            app.ui.kalantra.last_mode = Mode::Export;
        }
        _ => {
            if app.project_open() {
                app.set_mode(Mode::Edit);
                app.ui.kalantra.last_mode = Mode::Edit;
            }
            if let Some(ws) = page.workspace_name() {
                app.set_workspace(ws);
            }
            if page == KalantraPage::Captions {
                app.ui.text_tab = "Captions".into();
            } else if page == KalantraPage::Motion {
                app.ui.text_tab = "Graphics".into();
            }
        }
    }
}

/// Synchronizes `KalantraPage` when `app.ui.mode` changes from legacy header tabs or commands.
pub fn sync_from_mode(app: &mut kalantraApp) {
    if app.ui.mode != app.ui.kalantra.last_mode {
        app.ui.kalantra.last_mode = app.ui.mode;
        app.ui.kalantra.page = match app.ui.mode {
            Mode::Home => KalantraPage::Home,
            Mode::Import => KalantraPage::Media,
            Mode::Export => KalantraPage::Export,
            Mode::Edit => {
                if matches!(app.ui.kalantra.page, KalantraPage::Home | KalantraPage::Export) {
                    KalantraPage::Edit
                } else {
                    app.ui.kalantra.page
                }
            }
        };
    }
}

/// Renders the active page inside `rect`.
pub fn show_page(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    sync_from_mode(app);
    let page = app.ui.kalantra.page;
    match page {
        KalantraPage::Home => page_home_extras::show(app, ui, rect),
        KalantraPage::Project => page_project::show(app, ui, rect),
        KalantraPage::Media => page_media::show(app, ui, rect),
        KalantraPage::Review => page_review::show(app, ui, rect),
        KalantraPage::Edit => show_workspace_with_bar(app, ui, rect, 48.0, page_edit_bar::show),
        KalantraPage::Effects => show_workspace_with_bar(app, ui, rect, 152.0, page_effects_bar::show),
        KalantraPage::Color => page_color_bar::show_full(app, ui, rect),
        KalantraPage::Audio => page_audio_bar::show_full(app, ui, rect),
        KalantraPage::Vfx => page_vfx::show(app, ui, rect),
        KalantraPage::Motion => page_motion::show(app, ui, rect),
        KalantraPage::Script => page_script::show(app, ui, rect),
        KalantraPage::Generative => page_generative::show(app, ui, rect),
        KalantraPage::Captions => show_workspace_with_bar(app, ui, rect, 112.0, page_captions_bar::show),
        KalantraPage::Collab => page_collab::show(app, ui, rect),
        KalantraPage::Export => page_export::show(app, ui, rect),
        KalantraPage::Settings => page_settings::show(app, ui, rect),
    }
    show_command_palette(app, ui.ctx());
}

fn show_workspace_with_bar(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect, bar_h: f32, bar_fn: fn(&mut kalantraApp, &mut egui::Ui)) {
    let bar_h = bar_h.min((rect.height() * 0.36).max(64.0));
    let bar_rect = Rect::from_min_size(rect.min, Vec2::new(rect.width(), bar_h));
    let dock_rect = Rect::from_min_max(egui::pos2(rect.left(), bar_rect.bottom()), rect.max);

    ui.painter().rect_filled(bar_rect, CornerRadius::ZERO, pal::CHROME_BLACK);
    ui.painter().line_segment(
        [egui::pos2(bar_rect.left(), bar_rect.bottom() - 0.5), egui::pos2(bar_rect.right(), bar_rect.bottom() - 0.5)],
        Stroke::new(1.0, Color32::from_rgb(38, 43, 54)),
    );
    let mut bar_ui = ui.new_child(egui::UiBuilder::new().max_rect(bar_rect.shrink2(Vec2::new(10.0, 5.0))));
    bar_ui.vertical(|ui| {
        bar_fn(app, ui);
    });
    app.dock_area(ui, dock_rect);
}

/// Height of the floating bottom 16-page icon dock.
pub const PAGE_BAR_HEIGHT: f32 = 86.0;

fn drain_ui_queue(app: &mut kalantraApp, ctx: &egui::Context) {
    if app.session.project.studio.ui_queue.is_empty() {
        return;
    }
    let actions: Vec<String> = {
        let proj = std::sync::Arc::make_mut(&mut app.session.project);
        std::mem::take(&mut proj.studio.ui_queue)
    };
    for act in actions {
        if let Some(p) = act.strip_prefix("page:") {
            let target = KalantraPage::ALL.into_iter().find(|pg| format!("{pg:?}").eq_ignore_ascii_case(p) || pg.short_label().eq_ignore_ascii_case(p));
            if let Some(pg) = target {
                switch_page(app, pg);
            }
        } else if let Some(t) = act.strip_prefix("tab:") {
            match t {
                "lined" | "screenplay" | "storyboard" => app.ui.kalantra.script_tab = t.into(),
                "chroma" => app.ui.kalantra.vfx_tab = "chroma".into(),
                "nodes" => app.ui.kalantra.vfx_tab = "Nodes".into(),
                "masks" => app.ui.kalantra.vfx_tab = "Roto/3D".into(),
                "tracker" => app.ui.kalantra.vfx_tab = "Tracker".into(),
                "wheels" | "curves" | "hsl" | "looks" => app.ui.kalantra.color_wheels_tab = t.into(),
                "eq" | "dynamics" | "meters" => app.ui.kalantra.audio_graph_tab = t.into(),
                _ => app.ui.kalantra.effects_cat_tab = t.into(),
            }
        } else if let Some(cmd) = act.strip_prefix("menu:") {
            let _ = crate::menus::invoke(app, ctx, cmd, json!({}));
        } else if act == "playback:play" {
            app.play(1.0);
        } else if act == "playback:stop" {
            app.stop();
        } else if act == "playback:toggle" {
            app.toggle_play(1.0);
        }
    }
}

/// Paints a crisp DaVinci Resolve-style minimalist vector icon for each of the 16 workspace pages.
fn draw_page_icon(painter: &egui::Painter, r: Rect, page: KalantraPage, color: Color32) {
    let s = Stroke::new(1.65, color);
    let c = r.center();
    let hw = r.width() * 0.36;
    let hh = r.height() * 0.36;
    match page {
        KalantraPage::Home => {
            painter.line_segment([egui::pos2(c.x - hw, c.y), egui::pos2(c.x, c.y - hh)], s);
            painter.line_segment([egui::pos2(c.x, c.y - hh), egui::pos2(c.x + hw, c.y)], s);
            painter.rect_stroke(Rect::from_min_max(egui::pos2(c.x - hw * 0.65, c.y), egui::pos2(c.x + hw * 0.65, c.y + hh)), 1.0, s, egui::StrokeKind::Inside);
        }
        KalantraPage::Project => {
            painter.rect_stroke(Rect::from_center_size(c + Vec2::new(0.0, 1.5), Vec2::new(hw * 1.9, hh * 1.4)), 1.5, s, egui::StrokeKind::Inside);
            painter.line_segment([egui::pos2(c.x - hw * 0.9, c.y - hh * 0.55), egui::pos2(c.x - hw * 0.1, c.y - hh * 0.55)], s);
        }
        KalantraPage::Media => {
            let box_r = Rect::from_center_size(c, Vec2::new(hw * 1.8, hh * 1.5));
            painter.rect_stroke(box_r, 1.5, s, egui::StrokeKind::Inside);
            painter.line_segment([egui::pos2(box_r.left(), box_r.top() + 3.5), egui::pos2(box_r.right(), box_r.top() + 3.5)], s);
        }
        KalantraPage::Review => {
            painter.rect_stroke(Rect::from_center_size(c, Vec2::new(hw * 1.8, hh * 1.3)), 2.5, s, egui::StrokeKind::Inside);
            painter.circle_filled(c, 1.5, color);
        }
        KalantraPage::Edit => {
            painter.line_segment([egui::pos2(c.x - hw, c.y - hh * 0.55), egui::pos2(c.x + hw * 0.2, c.y - hh * 0.55)], s);
            painter.line_segment([egui::pos2(c.x - hw * 0.4, c.y), egui::pos2(c.x + hw, c.y)], s);
            painter.line_segment([egui::pos2(c.x - hw, c.y + hh * 0.55), egui::pos2(c.x + hw * 0.6, c.y + hh * 0.55)], s);
        }
        KalantraPage::Effects => {
            painter.line_segment([egui::pos2(c.x - hw * 0.8, c.y + hh * 0.8), egui::pos2(c.x + hw * 0.5, c.y - hh * 0.5)], s);
            painter.circle_filled(egui::pos2(c.x + hw * 0.7, c.y - hh * 0.7), 2.0, color);
        }
        KalantraPage::Color => {
            let rad = hw * 0.48;
            painter.circle_stroke(egui::pos2(c.x, c.y - rad * 0.65), rad, s);
            painter.circle_stroke(egui::pos2(c.x - rad * 0.65, c.y + rad * 0.55), rad, s);
            painter.circle_stroke(egui::pos2(c.x + rad * 0.65, c.y + rad * 0.55), rad, s);
        }
        KalantraPage::Audio => {
            for (dx, h_mul) in [(-0.7, 0.45), (-0.25, 0.95), (0.2, 0.65), (0.65, 0.85)] {
                let x = c.x + hw * dx;
                painter.line_segment([egui::pos2(x, c.y - hh * h_mul), egui::pos2(x, c.y + hh * h_mul)], s);
            }
        }
        KalantraPage::Vfx => {
            let pts = [
                egui::pos2(c.x, c.y - hh),
                egui::pos2(c.x + hw * 0.9, c.y),
                egui::pos2(c.x, c.y + hh),
                egui::pos2(c.x - hw * 0.9, c.y),
                egui::pos2(c.x, c.y - hh),
            ];
            for w in pts.windows(2) {
                painter.line_segment([w[0], w[1]], s);
            }
            painter.circle_filled(c, 2.0, pal::GOLD_BRIGHT);
        }
        KalantraPage::Motion => {
            painter.line_segment([egui::pos2(c.x - hw, c.y + hh * 0.7), egui::pos2(c.x, c.y - hh * 0.7)], s);
            painter.line_segment([egui::pos2(c.x, c.y - hh * 0.7), egui::pos2(c.x + hw, c.y + hh * 0.3)], s);
            painter.circle_filled(egui::pos2(c.x, c.y - hh * 0.7), 2.2, color);
        }
        KalantraPage::Script => {
            painter.rect_stroke(Rect::from_center_size(c, Vec2::new(hw * 1.45, hh * 1.85)), 1.0, s, egui::StrokeKind::Inside);
            painter.line_segment([egui::pos2(c.x - hw * 0.4, c.y - 2.0), egui::pos2(c.x + hw * 0.4, c.y - 2.0)], s);
            painter.line_segment([egui::pos2(c.x - hw * 0.4, c.y + 2.0), egui::pos2(c.x + hw * 0.4, c.y + 2.0)], s);
        }
        KalantraPage::Generative => {
            painter.line_segment([egui::pos2(c.x, c.y - hh), egui::pos2(c.x, c.y + hh)], s);
            painter.line_segment([egui::pos2(c.x - hw, c.y), egui::pos2(c.x + hw, c.y)], s);
            painter.circle_stroke(c, hw * 0.45, s);
        }
        KalantraPage::Captions => {
            painter.rect_stroke(Rect::from_center_size(c, Vec2::new(hw * 1.9, hh * 1.35)), 1.5, s, egui::StrokeKind::Inside);
            painter.line_segment([egui::pos2(c.x - hw * 0.55, c.y + 1.5), egui::pos2(c.x - hw * 0.05, c.y + 1.5)], s);
            painter.line_segment([egui::pos2(c.x + hw * 0.1, c.y + 1.5), egui::pos2(c.x + hw * 0.55, c.y + 1.5)], s);
        }
        KalantraPage::Collab => {
            // Crisp minimalist outline cloud icon (no opaque fill, matches nav stroke weight on hover/active).
            let pts = [
                egui::pos2(c.x - hw * 0.62, c.y + hh * 0.42),
                egui::pos2(c.x + hw * 0.65, c.y + hh * 0.42),
                egui::pos2(c.x + hw * 0.88, c.y + hh * 0.25),
                egui::pos2(c.x + hw * 0.88, c.y - hh * 0.02),
                egui::pos2(c.x + hw * 0.60, c.y - hh * 0.16),
                egui::pos2(c.x + hw * 0.42, c.y - hh * 0.48),
                egui::pos2(c.x + hw * 0.05, c.y - hh * 0.56),
                egui::pos2(c.x - hw * 0.30, c.y - hh * 0.38),
                egui::pos2(c.x - hw * 0.42, c.y - hh * 0.10),
                egui::pos2(c.x - hw * 0.72, c.y - hh * 0.06),
                egui::pos2(c.x - hw * 0.88, c.y + hh * 0.14),
                egui::pos2(c.x - hw * 0.82, c.y + hh * 0.34),
                egui::pos2(c.x - hw * 0.62, c.y + hh * 0.42),
            ];
            painter.add(egui::Shape::line(pts.to_vec(), s));
        }
        KalantraPage::Export => {
            painter.line_segment([egui::pos2(c.x, c.y + hh * 0.7), egui::pos2(c.x, c.y - hh * 0.8)], s);
            painter.line_segment([egui::pos2(c.x - hw * 0.5, c.y - hh * 0.25), egui::pos2(c.x, c.y - hh * 0.8)], s);
            painter.line_segment([egui::pos2(c.x + hw * 0.5, c.y - hh * 0.25), egui::pos2(c.x, c.y - hh * 0.8)], s);
        }
        KalantraPage::Settings => {
            painter.circle_stroke(c, hw * 0.75, s);
            painter.circle_filled(c, hw * 0.26, color);
        }
    }
}

fn nav_icon_bytes(page: KalantraPage) -> Option<&'static [u8]> {
    Some(match page {
        KalantraPage::Home => include_bytes!("../../../assets/nav-icons/home.png"),
        KalantraPage::Project => include_bytes!("../../../assets/nav-icons/project.png"),
        KalantraPage::Media => include_bytes!("../../../assets/nav-icons/media.png"),
        KalantraPage::Review => include_bytes!("../../../assets/nav-icons/review.png"),
        KalantraPage::Edit => include_bytes!("../../../assets/nav-icons/edit.png"),
        KalantraPage::Effects => include_bytes!("../../../assets/nav-icons/effects.png"),
        KalantraPage::Color => include_bytes!("../../../assets/nav-icons/color.png"),
        KalantraPage::Audio => include_bytes!("../../../assets/nav-icons/audio.png"),
        KalantraPage::Vfx => include_bytes!("../../../assets/nav-icons/vfx.png"),
        KalantraPage::Motion => include_bytes!("../../../assets/nav-icons/motion.png"),
        KalantraPage::Script => include_bytes!("../../../assets/nav-icons/script.png"),
        KalantraPage::Generative => include_bytes!("../../../assets/nav-icons/generative.png"),
        KalantraPage::Captions => include_bytes!("../../../assets/nav-icons/captions.png"),
        KalantraPage::Collab => return None,
        KalantraPage::Export => include_bytes!("../../../assets/nav-icons/export.png"),
        KalantraPage::Settings => include_bytes!("../../../assets/nav-icons/settings.png"),
    })
}

fn nav_icon_texture(ctx: &egui::Context, page: KalantraPage) -> Option<egui::TextureId> {
    use std::cell::RefCell;
    use std::collections::HashMap;
    thread_local! {
        static CACHE: RefCell<HashMap<KalantraPage, egui::TextureHandle>> = RefCell::new(HashMap::new());
    }
    CACHE.with(|cache| {
        let mut map = cache.borrow_mut();
        if let Some(handle) = map.get(&page) {
            return Some(handle.id());
        }
        let img = image::load_from_memory(nav_icon_bytes(page)?).ok()?.to_rgba8();
        let size = [img.width() as usize, img.height() as usize];
        let color_image = egui::ColorImage::from_rgba_unmultiplied(size, img.as_raw());
        let handle = ctx.load_texture(format!("kalantra.nav.{page:?}"), color_image, egui::TextureOptions::LINEAR);
        let id = handle.id();
        map.insert(page, handle);
        Some(id)
    })
}

/// Renders a sleek, compact, centered floating pill Bottom Icon Navigation Bar (icons only, Color Grading in full color).
pub fn page_dock_bar(app: &mut kalantraApp, ui: &mut egui::Ui, rect: Rect) {
    sync_from_mode(app);
    drain_ui_queue(app, ui.ctx());
    let active = app.ui.kalantra.page;

    ui.painter().rect_filled(rect, CornerRadius::ZERO, pal::OBSIDIAN_BG);

    // Compact centered floating pill tightly fitted around all 16 unique pages (1..=16).
    let tile_w = 40.0_f32;
    let gap = 4.0_f32;
    let pad_x = 12.0_f32;
    let icon_count = KalantraPage::ALL.len() as f32;
    let content_w = icon_count * tile_w + (icon_count - 1.0) * gap;
    let pill_w = (content_w + pad_x * 2.0 + 62.0).min((rect.width() - 16.0).max(320.0));
    let pill_rect = Rect::from_center_size(egui::pos2(rect.center().x, rect.center().y), Vec2::new(pill_w, 52.0));
    ui.painter().rect_filled(pill_rect, CornerRadius::same(14), Color32::from_rgb(18, 21, 28));
    ui.painter().rect_stroke(pill_rect, CornerRadius::same(14), Stroke::new(1.0, Color32::from_rgb(42, 48, 60)), egui::StrokeKind::Inside);

    let mut bar_ui = ui.new_child(egui::UiBuilder::new().max_rect(pill_rect.shrink2(Vec2::new(pad_x, 4.0))));
    bar_ui.horizontal_centered(|ui| {
        ui.spacing_mut().item_spacing.x = gap;
        let scroll_w = (ui.available_width() - 50.0).max(180.0);
        ui.allocate_ui_with_layout(Vec2::new(scroll_w, 44.0), egui::Layout::left_to_right(egui::Align::Center), |ui| {
            egui::ScrollArea::horizontal().id_salt("kalantra.pageBar.scroll").show(ui, |ui| {
                ui.horizontal_centered(|ui| {
                    ui.spacing_mut().item_spacing.x = gap;
                    for page in KalantraPage::ALL {
                        let is_active = page == active;
                        let (tile_rect, resp) = ui.allocate_exact_size(Vec2::new(tile_w, 42.0), egui::Sense::click());
                        let hovered = resp.hovered();
                        if is_active {
                            ui.painter().rect_filled(tile_rect, CornerRadius::same(9), Color32::from_rgba_unmultiplied(212, 168, 83, 32));
                            ui.painter().line_segment(
                                [egui::pos2(tile_rect.left() + 8.0, tile_rect.bottom() - 2.0), egui::pos2(tile_rect.right() - 8.0, tile_rect.bottom() - 2.0)],
                                Stroke::new(2.5, pal::GOLD_BRIGHT),
                            );
                        } else if hovered {
                            ui.painter().rect_filled(tile_rect, CornerRadius::same(9), Color32::from_rgb(28, 33, 44));
                        }
                        // All monochrome icons share the exact same color; Color Grading keeps its full-color wheel.
                        let tint = if page == KalantraPage::Color {
                            Color32::WHITE
                        } else if is_active {
                            pal::GOLD_BRIGHT
                        } else if hovered {
                            Color32::WHITE
                        } else {
                            Color32::from_rgb(208, 216, 232)
                        };
                        let icon_r = Rect::from_center_size(tile_rect.center(), Vec2::splat(24.0));
                        if let Some(tex_id) = nav_icon_texture(ui.ctx(), page) {
                            let uv = Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0));
                            ui.painter().image(tex_id, icon_r, uv, tint);
                        } else {
                            draw_page_icon(ui.painter(), icon_r.shrink(4.0), page, tint);
                        }
                        let resp = resp.on_hover_text(format!("{:02}. {}", page.number(), page.title()));
                        resp.widget_info(|| {
                            egui::WidgetInfo::selected(egui::Role::Button, true, is_active, format!("{} ({})", page.short_label(), page.title()))
                        });
                        if resp.clicked() || (resp.has_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter) || i.key_pressed(egui::Key::Space))) {
                            switch_page(app, page);
                        }
                    }
                });
            });
        });

        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            let cmd_btn = egui::Button::new(RichText::new("⌘P").size(11.5).color(Color32::from_rgb(208, 216, 232)))
                .fill(Color32::from_rgb(26, 30, 40))
                .stroke(Stroke::new(1.0, Color32::from_rgb(46, 52, 66)))
                .corner_radius(CornerRadius::same(6))
                .min_size(Vec2::new(40.0, 30.0));
            if ui.add(cmd_btn).on_hover_text("Global Command & Page Palette").clicked() {
                app.ui.kalantra.palette_open = !app.ui.kalantra.palette_open;
            }
        });
    });
}

/// Global Command Palette & Workspace Search (ENG-002).
fn show_command_palette(app: &mut kalantraApp, ctx: &egui::Context) {
    if ctx.input(|i| i.modifiers.command && i.modifiers.shift && i.key_pressed(egui::Key::P)) {
        app.ui.kalantra.palette_open = !app.ui.kalantra.palette_open;
    }
    if !app.ui.kalantra.palette_open {
        return;
    }
    let mut open = app.ui.kalantra.palette_open;
    let mut run_cmd: Option<String> = None;
    let mut goto_page: Option<KalantraPage> = None;
    egui::Window::new("Kalantra Command Palette")
        .open(&mut open)
        .collapsible(false)
        .resizable(true)
        .default_width(520.0)
        .anchor(egui::Align2::CENTER_TOP, [0.0, 72.0])
        .frame(egui::Frame::window(&ctx.global_style()).fill(pal::PANEL_BLACK).stroke(Stroke::new(1.5, pal::GOLD)))
        .show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("⌘").color(pal::GOLD_BRIGHT).strong());
                ui.add(egui::TextEdit::singleline(&mut app.ui.kalantra.palette_query).hint_text("Search pages and commands…").desired_width(f32::INFINITY));
            });
            ui.separator();
            let q = app.ui.kalantra.palette_query.trim().to_ascii_lowercase();
            egui::ScrollArea::vertical().max_height(320.0).show(ui, |ui| {
                ui.label(RichText::new("STUDIO PAGES").size(10.5).color(pal::GOLD));
                for page in KalantraPage::ALL {
                    let title = format!("{:02}. {} ({})", page.number(), page.title(), page.short_label());
                    if !q.is_empty() && !title.to_ascii_lowercase().contains(&q) {
                        continue;
                    }
                    let enabled = !page.requires_project() || app.project_open();
                    if ui.add_enabled(enabled, egui::Button::new(RichText::new(title).color(Color32::WHITE)).frame(false)).clicked() {
                        goto_page = Some(page);
                    }
                }
                ui.add_space(6.0);
                ui.label(RichText::new("ENGINE COMMANDS").size(10.5).color(pal::ROYAL_BLUE_BRIGHT));
                let mut count = 0usize;
                for spec in kalantra_engine::command_specs() {
                    if spec.id.contains("Demo") || spec.id.contains("demo") {
                        continue;
                    }
                    if !q.is_empty() && !spec.label.to_ascii_lowercase().contains(&q) && !spec.id.to_ascii_lowercase().contains(&q) {
                        continue;
                    }
                    if (spec.enabled)(&app.session).is_err() {
                        continue;
                    }
                    let row = format!("{}  [{}]", spec.label, spec.id);
                    if ui.button(row).clicked() {
                        run_cmd = Some(spec.id.to_string());
                    }
                    count += 1;
                    if count >= 24 {
                        break;
                    }
                }
            });
        });
    app.ui.kalantra.palette_open = open;
    if let Some(page) = goto_page {
        app.ui.kalantra.palette_open = false;
        switch_page(app, page);
    }
    if let Some(cmd) = run_cmd {
        app.ui.kalantra.palette_open = false;
        if let Err(e) = crate::menus::invoke(app, ctx, &cmd, json!({})) {
            app.ui.status = e;
        }
    }
}

/// Roomy, device-adaptive studio panel card with crisp contrast and larger typography.
pub fn studio_card(ui: &mut egui::Ui, title: &str, body: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::new()
        .fill(Color32::from_rgb(18, 22, 30))
        .stroke(Stroke::new(1.0, Color32::from_rgb(42, 50, 66)))
        .corner_radius(CornerRadius::same(10))
        .inner_margin(egui::Margin::same(16))
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width().max(180.0));
            ui.horizontal(|ui| {
                ui.label(RichText::new(title).strong().size(14.0).color(pal::GOLD_BRIGHT));
            });
            ui.add_space(4.0);
            ui.separator();
            ui.add_space(8.0);
            body(ui);
        });
}

/// Primary muted Steel-Teal action button (larger comfortable click target).
pub fn royal_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).strong().size(12.0).color(Color32::WHITE))
        .fill(pal::ROYAL_BLUE)
        .stroke(Stroke::new(1.0, Color32::from_rgb(66, 136, 164)))
        .corner_radius(CornerRadius::same(6))
        .min_size(Vec2::new(0.0, 28.0));
    ui.add(btn)
}

/// Cinema Gold primary accent button (larger comfortable click target).
pub fn gold_button(ui: &mut egui::Ui, label: &str) -> egui::Response {
    let btn = egui::Button::new(RichText::new(label).strong().size(12.0).color(pal::OBSIDIAN_BG))
        .fill(pal::GOLD)
        .stroke(Stroke::new(1.0, pal::GOLD_BRIGHT))
        .corner_radius(CornerRadius::same(6))
        .min_size(Vec2::new(0.0, 28.0));
    ui.add(btn)
}
