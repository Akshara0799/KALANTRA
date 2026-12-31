//! Phase 5 Ecosystem, Broadcast Finishing, Hardware I/O & Enterprise helper panels.
//! Keeps page modules concise while exposing honest configuration & manifest controls for:
//! - Third-party plugin hosting (VST3 / AU / OpenFX out-of-process sandbox status)
//! - Hardware video I/O (DeckLink / AJA SDI / Apple EDR) & genlock reference
//! - Audio driver (CoreAudio / WASAPI / ALSA / ASIO) & control surfaces (EUCON / Mackie / MIDI)
//! - Enterprise SSO (SAML 2.0 / OIDC), SCIM 2.0, SOC 2 hash-chained audit ledger, S3/R2 driver

use egui::{Color32, CornerRadius, RichText, Stroke};

use crate::appearance::kalantra_palette as pal;
use crate::kalantraApp;

use super::{gold_button, royal_button, studio_card};

fn badge(ui: &mut egui::Ui, text: &str, ok: bool) {
    let (bg, border, fg) = if ok {
        (Color32::from_rgb(20, 46, 36), Color32::from_rgb(48, 130, 88), Color32::from_rgb(138, 232, 180))
    } else {
        (Color32::from_rgb(48, 38, 22), Color32::from_rgb(138, 108, 48), Color32::from_rgb(245, 210, 128))
    };
    egui::Frame::new()
        .fill(bg)
        .stroke(Stroke::new(1.0, border))
        .corner_radius(CornerRadius::same(4))
        .inner_margin(egui::Margin::symmetric(6, 2))
        .show(ui, |ui| {
            ui.label(RichText::new(text).size(10.0).strong().color(fg));
        });
}

/// Settings tab: Third-Party Plugins (VST3 / AU / OpenFX), Hardware Video I/O & Control Surfaces.
pub fn show_plugins_and_io(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let host_id = egui::Id::unique("kalantra.eco.state");
    let mut sdi_dev: String = ui.ctx().data_mut(|d| d.get_temp(host_id.with("sdi"))).unwrap_or_else(|| "None (Software Preview)".into());
    let mut genlock: String = ui.ctx().data_mut(|d| d.get_temp(host_id.with("genlock"))).unwrap_or_else(|| "Free Run".into());
    let mut sdi_depth: String = ui.ctx().data_mut(|d| d.get_temp(host_id.with("depth"))).unwrap_or_else(|| "10-bit 4:2:2".into());
    let mut audio_drv: String = ui.ctx().data_mut(|d| d.get_temp(host_id.with("audiodrv"))).unwrap_or_else(|| "System Default (CoreAudio/WASAPI/ALSA)".into());
    let mut buffer_sz: u32 = ui.ctx().data_mut(|d| d.get_temp(host_id.with("buf"))).unwrap_or(256);
    let mut surface: String = ui.ctx().data_mut(|d| d.get_temp(host_id.with("surf"))).unwrap_or_else(|| "None".into());
    let mut sandbox_on: bool = ui.ctx().data_mut(|d| d.get_temp(host_id.with("sandbox"))).unwrap_or(true);

    ui.columns(2, |cols| {
        studio_card(&mut cols[0], "Third-Party Plugin Host (VST3 / AU / OpenFX)", |ui| {
            ui.horizontal(|ui| {
                badge(ui, "OUT-OF-PROCESS SANDBOX", sandbox_on);
                badge(ui, "SDK HOST PENDING", false);
            });
            ui.add_space(4.0);
            ui.checkbox(&mut sandbox_on, "Isolate external plugins in out-of-process worker");
            ui.label(RichText::new("Scan paths (saved on this computer; plugins are not run yet):").small().color(Color32::GRAY));
            for (kind, path) in [
                ("VST3", "/Library/Audio/Plug-Ins/VST3"),
                ("Audio Unit", "/Library/Audio/Plug-Ins/Components"),
                ("OpenFX", "/Library/OFX/Plugins"),
            ] {
                ui.label(RichText::new(format!("• {kind}: {path}")).small().color(Color32::from_rgb(200, 208, 224)));
            }
            ui.add_space(4.0);
            ui.label(
                RichText::new("Note: Native VST3/AU/OpenFX execution requires the sandboxed helper host binary (not bundled in the browser WASM build).")
                    .small()
                    .color(Color32::from_rgb(235, 198, 120)),
            );
            if royal_button(ui, "Sync Plugin Manifests").clicked() {
                app.ui.status = "Plugin manifests are not synced with Kalantra Studio yet".into();
            }
        });

        studio_card(&mut cols[1], "Hardware Video I/O & Reference Monitoring", |ui| {
            ui.horizontal(|ui| {
                badge(ui, "EDR / SECONDARY READY", true);
                badge(ui, "DECKLINK / AJA SDK OPT-IN", false);
            });
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label("Output Device:");
                egui::ComboBox::from_id_salt("eco.sdi.dev").selected_text(&sdi_dev).show_ui(ui, |ui| {
                    for dev in [
                        "None (Software Preview)",
                        "Apple EDR / Secondary Display",
                        "Blackmagic DeckLink (SDK required)",
                        "AJA Kona / Corvid (SDK required)",
                    ] {
                        ui.selectable_value(&mut sdi_dev, dev.into(), dev);
                    }
                });
            });
            ui.horizontal(|ui| {
                ui.label("Genlock / Ref:");
                egui::ComboBox::from_id_salt("eco.sdi.genlock").selected_text(&genlock).show_ui(ui, |ui| {
                    for mode in ["Free Run", "Tri-Level Sync", "Blackburst"] {
                        ui.selectable_value(&mut genlock, mode.into(), mode);
                    }
                });
                ui.label("SDI:");
                egui::ComboBox::from_id_salt("eco.sdi.depth").selected_text(&sdi_depth).show_ui(ui, |ui| {
                    for d in ["10-bit 4:2:2", "12-bit 4:4:4 HDR"] {
                        ui.selectable_value(&mut sdi_depth, d.into(), d);
                    }
                });
            });
            if gold_button(ui, "Apply Video I/O Config").clicked() {
                app.ui.status = format!("Video I/O set: {sdi_dev} · {genlock} · {sdi_depth}");
            }
        });
    });

    ui.add_space(8.0);
    studio_card(ui, "Low-Latency Audio Driver & Control Surfaces", |ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label("Audio Driver:");
            egui::ComboBox::from_id_salt("eco.audio.drv").selected_text(&audio_drv).show_ui(ui, |ui| {
                for drv in [
                    "System Default (CoreAudio/WASAPI/ALSA)",
                    "ASIO Low-Latency (Windows SDK opt-in)",
                    "JACK / PipeWire Pro Audio",
                ] {
                    ui.selectable_value(&mut audio_drv, drv.into(), drv);
                }
            });
            ui.label("Buffer:");
            egui::ComboBox::from_id_salt("eco.audio.buf").selected_text(format!("{buffer_sz} smp")).show_ui(ui, |ui| {
                for b in [64u32, 128, 256, 512, 1024] {
                    ui.selectable_value(&mut buffer_sz, b, format!("{b} smp"));
                }
            });
            ui.label("Control Surface:");
            egui::ComboBox::from_id_salt("eco.surface").selected_text(&surface).show_ui(ui, |ui| {
                for s in ["None", "EUCON (Avid S1/S3)", "Mackie Control Universal", "Generic MIDI Fader Bank"] {
                    ui.selectable_value(&mut surface, s.into(), s);
                }
            });
            if royal_button(ui, "Apply Audio & Surface").clicked() {
                app.ui.status = format!("Audio: {audio_drv} ({buffer_sz} smp) · Surface: {surface}");
            }
        });
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(host_id.with("sdi"), sdi_dev);
        d.insert_temp(host_id.with("genlock"), genlock);
        d.insert_temp(host_id.with("depth"), sdi_depth);
        d.insert_temp(host_id.with("audiodrv"), audio_drv);
        d.insert_temp(host_id.with("buf"), buffer_sz);
        d.insert_temp(host_id.with("surf"), surface);
        d.insert_temp(host_id.with("sandbox"), sandbox_on);
    });
}

/// Settings tab: Enterprise SSO (SAML 2.0 / OIDC), SCIM 2.0, SOC 2 Hash-Chained Audit Log & Cloud Drivers.
pub fn show_enterprise(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let eid = egui::Id::unique("kalantra.ent.state");
    let mut sso_domain: String = ui.ctx().data_mut(|d| d.get_temp(eid.with("domain"))).unwrap_or_default();
    let mut sso_proto: String = ui.ctx().data_mut(|d| d.get_temp(eid.with("proto"))).unwrap_or_else(|| "oidc".into());
    let mut enforce_sso: bool = ui.ctx().data_mut(|d| d.get_temp(eid.with("enforce"))).unwrap_or(false);

    ui.columns(2, |cols| {
        studio_card(&mut cols[0], "Enterprise SSO (SAML 2.0 / OIDC) & SCIM 2.0", |ui| {
            ui.horizontal(|ui| {
                badge(ui, "SETTINGS ONLY", false);
                badge(ui, "SCIM v2 READY", true);
            });
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label("Domain:");
                ui.add(egui::TextEdit::singleline(&mut sso_domain).hint_text("studio.company.com").desired_width(160.0));
                egui::ComboBox::from_id_salt("ent.proto").width(74.0).selected_text(&sso_proto).show_ui(ui, |ui| {
                    ui.selectable_value(&mut sso_proto, "oidc".into(), "OIDC");
                    ui.selectable_value(&mut sso_proto, "saml2".into(), "SAML 2.0");
                });
            });
            ui.checkbox(&mut enforce_sso, "Enforce SSO for verified domain users");
            ui.label(RichText::new("SSO sign-in is not built yet: these settings are stored only.").small().color(Color32::from_rgb(235, 198, 120)));
            ui.label(RichText::new("SCIM 2.0 endpoint: /scim/v2/Users, with an organisation's SCIM token (made in the card above)").small().color(pal::ROYAL_BLUE_BRIGHT));
            if gold_button(ui, "Copy SSO Config Payload").clicked() {
                let d = if sso_domain.trim().is_empty() { "studio.example" } else { sso_domain.trim() };
                let payload = format!(
                    "{{\"domain\":\"{d}\",\"protocol\":\"{sso_proto}\",\"enforce_sso\":{enforce_sso},\"endpoint\":\"/api/v1/enterprise/sso\"}}"
                );
                ui.ctx().copy_text(payload);
                app.ui.status = format!("Copied SSO config payload for {d} (POST to /api/v1/enterprise/sso)");
            }
        });

        studio_card(&mut cols[1], "SOC 2 Audit Chain & Cloud Storage Drivers", |ui| {
            ui.horizontal(|ui| {
                badge(ui, "SHA-256 HASH CHAIN", true);
                badge(ui, "POSTGRES DDL READY", true);
            });
            ui.add_space(4.0);
            ui.label(RichText::new("• Audit Ledger: GET /api/v1/enterprise/audit").small().color(Color32::from_rgb(200, 208, 224)));
            ui.label(RichText::new("• Tamper Check: GET /api/v1/enterprise/audit/verify").small().color(Color32::from_rgb(200, 208, 224)));
            ui.label(RichText::new("• Object Store: LocalDiskBlobStore or S3BlobStore (SigV4)").small().color(Color32::from_rgb(200, 208, 224)));
            ui.label(RichText::new("• DB Migration: backend-ts/src/db-postgres.sql").small().color(Color32::from_rgb(200, 208, 224)));
            ui.add_space(4.0);
            if royal_button(ui, "Copy Audit Verify Command").clicked() {
                ui.ctx().copy_text("curl -H 'Authorization: Bearer <TOKEN>' http://127.0.0.1:8788/api/v1/enterprise/audit/verify".into());
                app.ui.status = "Copied SOC 2 audit verification command".into();
            }
        });
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(eid.with("domain"), sso_domain);
        d.insert_temp(eid.with("proto"), sso_proto);
        d.insert_temp(eid.with("enforce"), enforce_sso);
    });
}

/// Page 08 Audio helper: Immersive 7.1.4 Dolby Atmos-style Bed & Object panning controls.
pub fn show_immersive_audio(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let aid = egui::Id::unique("kalantra.audio.immersive");
    let mut format: String = ui.ctx().data_mut(|d| d.get_temp(aid.with("fmt"))).unwrap_or_else(|| "7.1.4 Bed + Objects".into());
    let mut azimuth: f32 = ui.ctx().data_mut(|d| d.get_temp(aid.with("az"))).unwrap_or(0.0);
    let mut elevation: f32 = ui.ctx().data_mut(|d| d.get_temp(aid.with("el"))).unwrap_or(0.0);
    let mut obj_size: f32 = ui.ctx().data_mut(|d| d.get_temp(aid.with("sz"))).unwrap_or(10.0);

    ui.add_space(6.0);
    studio_card(ui, "Immersive 3D Panning & Atmos ADM Configuration", |ui| {
        ui.horizontal_wrapped(|ui| {
            ui.label("Bed Format:");
            egui::ComboBox::from_id_salt("audio.immersive.fmt").selected_text(&format).show_ui(ui, |ui| {
                for f in ["Stereo 2.0", "5.1 Surround", "7.1.4 Bed + Objects"] {
                    ui.selectable_value(&mut format, f.into(), f);
                }
            });
            badge(ui, "ADM METADATA DRAFT", false);
        });
        ui.horizontal_wrapped(|ui| {
            ui.add(egui::Slider::new(&mut azimuth, -180.0..=180.0).text("Azimuth (°)"));
            ui.add(egui::Slider::new(&mut elevation, 0.0..=90.0).text("Height (°)"));
            ui.add(egui::Slider::new(&mut obj_size, 0.0..=100.0).text("Divergence (%)"));
        });
        if ui.small_button("Reset Center Object").clicked() {
            azimuth = 0.0;
            elevation = 0.0;
            obj_size = 10.0;
            app.ui.status = format!("Centered 3D audio object ({format})");
        }
        ui.label(
            RichText::new("Certified Dolby Atmos rendering requires the licensed external Dolby Atmos Renderer bridge.")
                .small()
                .color(Color32::GRAY),
        );
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(aid.with("fmt"), format);
        d.insert_temp(aid.with("az"), azimuth);
        d.insert_temp(aid.with("el"), elevation);
        d.insert_temp(aid.with("sz"), obj_size);
    });
}

/// Page 14 Cloud Hub helper: Remote Recording Rooms launcher wired to backend-ts schema.
pub fn show_recording_rooms(app: &mut kalantraApp, ui: &mut egui::Ui) {
    let rid = egui::Id::unique("kalantra.rooms");
    let mut title: String = ui.ctx().data_mut(|d| d.get_temp(rid.with("title"))).unwrap_or_else(|| "Director Interview".into());
    let mut res: String = ui.ctx().data_mut(|d| d.get_temp(rid.with("res"))).unwrap_or_else(|| "1080p".into());
    let mut guests: u32 = ui.ctx().data_mut(|d| d.get_temp(rid.with("guests"))).unwrap_or(4);

    ui.add_space(8.0);
    studio_card(ui, "Remote Recording Rooms", |ui| {
        ui.horizontal(|ui| {
            ui.add(egui::TextEdit::singleline(&mut title).hint_text("Session title…").desired_width(145.0));
            egui::ComboBox::from_id_salt("rooms.res").width(68.0).selected_text(&res).show_ui(ui, |ui| {
                for r in ["720p", "1080p", "4k"] {
                    ui.selectable_value(&mut res, r.into(), r);
                }
            });
            ui.add(egui::DragValue::new(&mut guests).range(1..=16).prefix("G:"));
        });
        ui.horizontal_wrapped(|ui| {
            if gold_button(ui, "Copy Create-Room API").clicked() {
                let payload = format!(
                    "{{\"title\":\"{}\",\"record_resolution\":\"{res}\",\"max_guests\":{guests},\"fps\":30}}",
                    title.replace('"', "")
                );
                ui.ctx().copy_text(payload);
                app.ui.status = format!("Copied remote room payload for '{title}' (POST /api/v1/projects/:id/rooms)");
            }
            badge(ui, "TURN REQUIRED FOR LIVE", false);
        });
    });

    ui.ctx().data_mut(|d| {
        d.insert_temp(rid.with("title"), title);
        d.insert_temp(rid.with("res"), res);
        d.insert_temp(rid.with("guests"), guests);
    });
}
