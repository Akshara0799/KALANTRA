# ADR 0012: One Tantra panel for web and desktop; what stays TypeScript and what is Rust

Status: accepted (23 Dec 2026), by the project owner, who has authority over the editor code. Person 1 is informed. Some questions are left open (below).

## Context

Tantra is TypeScript (`packages/tantra-*`). On the web it runs in the editor's page beside the canvas (`apps/tantra-kalantra`). The desktop editor (`apps/kalantra`) draws everything with egui, which cannot show an HTML panel. `AGENTS.md` rule 11 says apps should be Rust only, with no web view.

The owner's answers (23 Dec):

1. The desktop app must have Tantra from the start, equal to the web app.
2. Rule 11 is a preference that may be overridden for the Tantra panel.
3. Offline use (local models) is not required now.
4. The chat panel stays rich: streaming text, plan cards, history, voice.
5. Timeline: months, not weeks.

## Decision

| Part                                                                                                     | Language                                                                                                                                                                               | Where it runs                                                                             |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Chat panel (`packages/tantra-ui`)                                                                        | TypeScript (React)                                                                                                                                                                     | Web: in the editor's page. Desktop: in a web view embedded beside the egui editor.        |
| Tantra's loop: understand, plan, check, execute, verify, report (`packages/tantra-core`, `tantra-tools`) | TypeScript                                                                                                                                                                             | Inside the panel's page, on both.                                                         |
| Model calls (`apps/tantra-gateway`)                                                                      | TypeScript                                                                                                                                                                             | A server; keys stay there (ADR 0003). No local models for now.                            |
| Editor engine and agent features (transactions E1, change events E2, media details E3, later additions)  | Rust (`crates/engine`)                                                                                                                                                                 | The editor, web and desktop alike.                                                        |
| Bridge from the panel to the engine                                                                      | Web: `window.kalantra` (`apps/kalantra-web/src/api.rs`). Desktop: the same `execute(command, params)` call and `kalantra:changed` event, provided to the web view by the desktop host. | The adapter (`packages/tantra-editor-kalantra`) is unchanged; only its transport differs. |

So the same panel, loop and adapter run on both platforms. The desktop needs a web view host and a bridge, not a second Tantra.

Rule 11 exception: the desktop app may embed one web view, for the Tantra panel only. Everything else stays egui. `AGENTS.md` ("This repository") records it.

## Desktop: done on Windows (24 Dec)

- Web view: `wry` 0.58 (WebView2 on Windows), added for Windows and macOS only; Linux would need WebKitGTK and is not done.
- Host: `apps/kalantra/src/tantra_panel.rs`. The panel is a child web view on the right, 400 points wide (shown only when the window is at least 1,300 points wide, so the editor keeps its own 900-point minimum); the editor is given the window minus that strip (`RawInput::screen_rect`), so its own layout code is unchanged. A click in the editor takes the keyboard back from the web view (`focus_parent`); without it the editor's shortcuts stayed dead after typing in the panel.
- Keyboard (rule 21, 24 Dec): Ctrl+Alt+Shift+T (Cmd on macOS) moves the keyboard from the editor to the panel's message box, showing the panel and widening the window if needed; in the panel the same chord, F6 or Shift+F6 moves it back, so the panel is never a keyboard trap. Ctrl+Alt+Shift+H hides or shows the panel. Both chords are free in every editor shortcut preset; the earlier Ctrl+Alt+T clashed with the Audio Track Mixer's Show/Hide Tracks. The panel lists these keys under the message box. Screen readers read the panel through the web view's own accessibility tree (the conversation is a live region); egui's tree does not include it.
- Bridge: the page's calls become `engine.execute` control requests in the same queue as the control server (`share_control` forwards the server's requests into it); answers go back with `window.__kalantraDesktop.reply`; `kalantra:changed` after frames that changed the project; `tantra.importFile` writes a file under the data folder and imports it. The page half is `apps/tantra-kalantra/src/desktop-bridge.ts`.
- Packaging (24 Dec): the panel bundle is built into the executable (`apps/kalantra/build.rs`), so the installer, the portable zip, the nightly and the app bundle carry it with no file beside the binary. The package scripts build the panel with pnpm first and set `KALANTRA_REQUIRE_TANTRA_PANEL=1`, so a package without it fails to build. The npm packages' notices (`tantra-licenses.md`, written by the build) ship in the bundle; the panel's Licences button shows them. `KALANTRA_TANTRA_PANEL` (a folder) replaces the built-in panel; a development build prefers `apps/tantra-kalantra/dist`, so a new panel build needs no relink. On Windows its origin is `http://tantra.localhost`: the gateway must allow it (`TANTRA_ALLOWED_ORIGINS`). `KALANTRA_TANTRA_MODEL=gateway` uses the AI model; `KALANTRA_TANTRA_DEVTOOLS_PORT` opens the web view's DevTools port.
- Checked on Windows with the AI model: the 11 conformance checks, `panel-smoke.ts` and DEMO.md workflows A to E pass with `--attach` (the test scripts connect to the web view instead of launching Chrome).
- Not done: macOS untested; Linux; the package scripts not run end to end (no WiX or signing here); a screen-reader pass; `cargo clippy` not run on the desktop app yet.

## Left open (decide later)

- **Safety for other agents.** Claude Desktop or scripts can drive the editor through MCP and the CLI. Should they get Tantra's protections (plan checks, permission rules, verification, one-step undo)? If yes, those rules move from TypeScript into the engine, so every client gets them. If no, they stay inside Tantra. E1 already gives every client one-step transactions.
- **Who maintains Tantra.** If a TypeScript/AI person or team does, the loop stays TypeScript (prompts and evals change weekly). If the Rust engine team does, the loop may move to Rust over time.
- **Where the shared data shapes are defined** (snapshot, commands, errors). Today: TypeScript (Zod) is the master copy, and the engine's JSON is matched by hand, checked by the conformance tests. Alternatives: make the Rust engine the master copy and generate TypeScript types from it, or the reverse with JSON Schema. Decide when a second client (desktop bridge, MCP) needs the same shapes.
- **Offline / local models**: not now; revisit if a studio needs it. It would need a local model and the loop next to it (in the web view, or a bundled Node process).
