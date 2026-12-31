//! Windows only: embed the app icon and version info (VERSIONINFO) into `kalantra.exe`, so it
//! shows in Explorer, the taskbar, the Start menu and Alt-Tab. Also selects the build channel.
//!
//! On every other target the resource step does nothing (`winresource` is only a build-dependency
//! on Windows hosts). A missing resource compiler is a warning, unless `KALANTRA_REQUIRE_WINRES=1`
//! (for release and nightly builds) turns it into an error.
//!
//! Also builds Tantra's panel bundle into the executable on Windows and macOS ([`tantra_panel`]).

// `windows_icon_path` is only called by the `#[cfg(windows)]` resource step below, so a Linux or
// macOS `cargo clippy -- -D warnings` would fail on it without this.
#[cfg_attr(not(windows), allow(dead_code))]
#[path = "src/build_channel.rs"]
mod build_channel;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=../../assets/app-icon/kalantra.ico");
    println!("cargo:rerun-if-changed=../../assets/app-icon/kalantra-nightly.ico");
    println!("cargo:rerun-if-env-changed=KALANTRA_REQUIRE_WINRES");
    println!("cargo:rerun-if-env-changed=KALANTRA_BUILD_CHANNEL");
    println!("cargo:rerun-if-env-changed=KALANTRA_VERSION");
    println!("cargo:rustc-check-cfg=cfg(kalantra_nightly_v1)");
    let nightly = match std::env::var("KALANTRA_BUILD_CHANNEL").as_deref() {
        Ok("nightly-v1") => {
            println!("cargo:rustc-cfg=kalantra_nightly_v1");
            true
        }
        // An empty value (an unset CI input) means the default stable build.
        Ok("stable" | "") | Err(std::env::VarError::NotPresent) => false,
        _ => {
            eprintln!("unsupported KALANTRA_BUILD_CHANNEL (expected stable or nightly-v1)");
            std::process::exit(1);
        }
    };
    println!("cargo:rerun-if-env-changed=KALANTRA_BUILD_SHA");
    println!("cargo:rerun-if-env-changed=KALANTRA_BUILD_DATE");
    // The version the binary reports: the exact nightly feed identity, or the workspace version.
    let built_version = if nightly {
        let version = match std::env::var("KALANTRA_VERSION") {
            Ok(version) if build_channel::is_nightly_version(&version) => version,
            _ => {
                eprintln!("nightly-v1 requires an explicit KALANTRA_VERSION feed identity");
                std::process::exit(1);
            }
        };
        // The feed identity names the commit and the original run's date: refuse a build whose
        // prepared values do not agree, so a rebuilt or relabelled tree cannot ship as Nightly.
        let sha = std::env::var("KALANTRA_BUILD_SHA").unwrap_or_default();
        let date = std::env::var("KALANTRA_BUILD_DATE").unwrap_or_default();
        let hex = |s: &str| s.len() == 40 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        let digits = |s: &str| s.len() == 10 && s.bytes().all(|b| b.is_ascii_digit() || b == b'-');
        let version_date = version.split("-nightly.").nth(1).and_then(|rest| rest.split('.').next()).unwrap_or_default();
        if !hex(&sha) || sha.get(..12) != version.rsplit(".g").next() || !digits(&date) || date.replace('-', "") != version_date {
            eprintln!("nightly-v1 requires KALANTRA_BUILD_SHA and KALANTRA_BUILD_DATE matching KALANTRA_VERSION");
            std::process::exit(1);
        }
        println!("cargo:rustc-env=KALANTRA_BUILT_COMMIT={sha}");
        version
    } else {
        std::env::var("CARGO_PKG_VERSION").unwrap_or_default()
    };
    println!("cargo:rustc-env=KALANTRA_BUILT_VERSION={built_version}");
    tantra_panel::embed();

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    windows::embed_resources(nightly, &built_version);
}

#[cfg(windows)]
mod windows {
    pub fn embed_resources(nightly: bool, version: &str) {
        let mut res = winresource::WindowsResource::new();
        res.set_icon(super::build_channel::windows_icon_path(nightly))
            .set("ProductName", if nightly { "Kalantra Nightly" } else { "Kalantra" })
            .set("FileDescription", if nightly { "Kalantra Nightly video editor" } else { "Kalantra video editor" })
            .set("LegalCopyright", "Copyright (c) the Kalantra contributors. MIT OR Apache-2.0.")
            .set("OriginalFilename", "kalantra.exe")
            .set("InternalName", "kalantra");
        if nightly {
            // The Launcher verifies the PE ProductVersion against the exact feed identity, not FileVersion.
            res.set("ProductVersion", version);
        }
        if let Err(e) = res.compile() {
            if std::env::var_os("KALANTRA_REQUIRE_WINRES").is_some() {
                panic!("embedding Windows resources failed: {e}");
            }
            println!("cargo:warning=kalantra.exe built without icon/version resources: {e}");
        }
    }
}

/// Cross-compiling for Windows from macOS or Linux: `winresource` is not available on this host.
#[cfg(not(windows))]
mod windows {
    pub fn embed_resources(_nightly: bool, _version: &str) {
        // The release and nightly builds require the icon and the PE `ProductVersion` the Launcher
        // verifies, so a cross-build that cannot embed them fails instead of shipping without.
        if std::env::var_os("KALANTRA_REQUIRE_WINRES").is_some() {
            panic!("KALANTRA_REQUIRE_WINRES=1 needs a Windows host: a cross-compiled kalantra.exe has no icon or ProductVersion");
        }
        println!("cargo:warning=kalantra.exe built without icon/version resources (cross-compiled from a non-Windows host)");
    }
}

/// Tantra's panel (`apps/tantra-kalantra`, docs/tantra/adr/0012-one-panel-web-and-desktop.md) goes
/// into the executable, so every package (installer, portable zip, nightly, app bundle) carries it
/// with nothing to copy beside the binary. The bundle is the folder `KALANTRA_TANTRA_PANEL_BUNDLE`,
/// else `apps/tantra-kalantra/dist` (`pnpm --filter @kalantra/tantra-kalantra build`). Without it
/// the executable has no panel of its own, unless `KALANTRA_REQUIRE_TANTRA_PANEL=1` (the package
/// scripts) makes that an error. Writes `tantra_panel.rs` to `OUT_DIR`: `FILES`, names and bytes.
mod tantra_panel {
    use std::path::PathBuf;

    pub fn embed() {
        println!("cargo:rerun-if-env-changed=KALANTRA_TANTRA_PANEL_BUNDLE");
        println!("cargo:rerun-if-env-changed=KALANTRA_REQUIRE_TANTRA_PANEL");
        let Some(out) = std::env::var_os("OUT_DIR").map(PathBuf::from) else { return };
        let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
        let manifest = std::env::var_os("CARGO_MANIFEST_DIR").map(PathBuf::from).unwrap_or_default();
        let dir = std::env::var_os("KALANTRA_TANTRA_PANEL_BUNDLE").map(PathBuf::from).unwrap_or_else(|| manifest.join("../tantra-kalantra/dist"));
        let mut files = Vec::new();
        // The desktop panel exists on Windows and macOS only (wry in Cargo.toml).
        if matches!(target.as_str(), "windows" | "macos") {
            if dir.join("tantra-panel.js").is_file() {
                println!("cargo:rerun-if-changed={}", dir.display());
                let mut entries: Vec<PathBuf> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
                entries.sort();
                for path in entries {
                    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
                    if path.is_file() && !name.starts_with('.') {
                        // `include_bytes!` reads relative paths from OUT_DIR, not from here.
                        let path = std::path::absolute(&path).unwrap_or(path);
                        files.push(format!("({name:?}, include_bytes!({:?})),", path.display().to_string()));
                    }
                }
            } else if std::env::var("KALANTRA_REQUIRE_TANTRA_PANEL").as_deref() == Ok("1") {
                eprintln!("KALANTRA_REQUIRE_TANTRA_PANEL=1, but there is no Tantra panel at {} (pnpm --filter @kalantra/tantra-kalantra build)", dir.display());
                std::process::exit(1);
            }
        }
        let code = format!("/// Tantra's panel bundle: file names and contents.\npub const FILES: &[(&str, &[u8])] = &[\n{}\n];\n", files.join("\n"));
        if let Err(e) = std::fs::write(out.join("tantra_panel.rs"), code) {
            eprintln!("cannot write tantra_panel.rs: {e}");
            std::process::exit(1);
        }
    }
}
