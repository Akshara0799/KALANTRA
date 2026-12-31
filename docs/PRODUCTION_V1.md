# Kalantra production v1: what is left

> **Created:** 2026-12-30 · **Owner:** Person 4 (full authority over the repo, 29 Dec 2026) · **Base:** `main` at `324d5c8`
>
> The master checklist for Kalantra's first production release. Coding agents work from it: check items off, add evidence, and fill in the items marked **TBD**.

## What v1 is

Kalantra v1 is a video editor people use in three places: the **desktop app**, the **web app** and the **CLI**.

- **Sign-in:** people sign in with a Kalantra Studio account, and the sign-in gives them **Tantra**.
- **Tantra can do anything in the editor:**
  - move between pages;
  - import, organise, cut and finish a whole edit;
  - colour, sound, titles and captions;
  - generate media;
  - review, share and deliver.
- **Everything is safe and paid for:** Tantra's work is safe (asks before risky changes, undoable), governed (consent, budgets, organisation caps) and billed.

v1 is ready when every item below marked **v1** is checked, and the user has signed off the decisions in section 0.

## How to use this document (rules for agents)

1. **One line per item.** Each item has an ID (for example `T-03`), a checkbox and a scope:
   - **v1:** must be done for v1;
   - **v1?:** v1 or later; the user decides;
   - **later:** after v1.
2. **Checking an item off:** set `[x]` only when the item's "done when" is met and checked. Add the evidence on the same line: the PR number, the test or the live check, and the date (`✅ #52, tested live 2027-01-04`).
3. **Partly done:** use `[~]` with what is done and what is left.
4. **TBD items:** when you reach one, ask the user, write down the decision with its date, then give the item a "done when".
5. **No guessing:** don't invent requirements. Write what is unknown as **TBD — confirm with user**.
6. **Keep the details elsewhere:** the detailed lists stay in their own documents, and this one links to them:
   - [docs/gaps.md](gaps.md) (the editor against Premiere);
   - [docs/studio/PAGE_AUDIT.md](studio/PAGE_AUDIT.md) (studio pages, with the known limits of finished work);
   - [docs/studio/THREAT_MODEL.md](studio/THREAT_MODEL.md) (security);
   - [docs/tantra/REMAINING_WORK.md](tantra/REMAINING_WORK.md) and [docs/tantra/KNOWN_LIMITATIONS.md](tantra/KNOWN_LIMITATIONS.md) (Tantra).

   When you close something there, update this list too.
7. **Before checking off anything that touches more than one platform:** check it on desktop **and** web (and the CLI where it applies). Parity is part of v1.
8. **Revision history:** add a line at the bottom for each change to this list.

Legend: `[ ]` not started · `[~]` partly done · `[x]` done · **TBD** needs the user's decision or details.

---

## 0. Decisions the user must make (blocking)

These block many items below. Ask the user and record each answer here, with its date.

- [ ] **D-01 Hosting** for Kalantra Studio (backend-ts) and the web app: provider, regions, domains, TLS. **TBD.** Blocks B-01–B-08 and W-01.
- [ ] **D-02 Mail provider** (Resend, Postmark or SES) and who owns the account. **TBD.** Blocks A-01–A-03.
- [ ] **D-03 Database:** SQLite now; move to Postgres for v1? `backend-ts/src/db-postgres.sql` mirrors the schema, but no Postgres driver is wired. **TBD.**
- [ ] **D-04 Plans and billing:** free or paid tiers, credits, payment provider (for example Stripe), refunds, taxes. Nothing exists today: accounts get a fixed `plan: "studio"`. **TBD.** Blocks section P.
- [ ] **D-05 Is Tantra only for signed-in users?** The v1 statement says sign-in gives access to Tantra. Today the panel also runs without an account (demo model, or the gateway with its own token). Decide whether that stays for trials or local use. **TBD.**
- [ ] **D-06 Platforms for v1:** macOS, Windows and Linux (which distributions and package formats), FreeBSD, browsers (Chrome, Edge, Safari, Firefox), CPU architectures. **TBD.**
- [ ] **D-07 AI providers and default models** per route (planning, chat, generation, voice), who pays the providers, and the price list shown to users. **TBD.**
- [ ] **D-08 Identity provider for SSO testing** (Okta, Entra ID, Google Workspace), and whether SSO is v1 or later. **TBD.**
- [ ] **D-09 Legal:**
  - privacy policy and terms;
  - data retention;
  - where data is stored (regions);
  - the data-processing terms with the AI providers;
  - codec licensing for H.264, HEVC and AAC in a commercial product.

  **TBD.** Needs a person with legal responsibility.
- [ ] **D-10 Which editor gaps block v1:** [docs/gaps.md](gaps.md) has G1–G20, measured against Premiere. Mark which are v1 (for example G2 `.prproj` import, G4 launch crashes) and which are later. **TBD.**
- [ ] **D-11 CLI scope for v1:** does the CLI get its own Tantra (chat in the terminal, or one command per request) and its own sign-in? See section C. **TBD.**
- [ ] **D-12 Recorded decisions (done):**
  - [x] Password minimum 8 characters (30 Dec 2026).
  - [x] Multi-factor sign-in not required for organisation admins in v1; kept as a later upgrade (30 Dec 2026).
  - [x] Keyring allowed for the desktop session (29 Dec).
  - [x] Procedural generators removed (30 Dec).
  - [x] Web own-key generation removed once Generative ran on backend jobs (30 Dec, #48).

---

## T. Tantra can do anything in the editor (the core of v1)

### Reach: what Tantra can act on

Before 30 Dec Tantra had about 16 typed tools (`packages/tantra-tools`), and still has them:
- timeline: find, split, trim, move, delete, add asset, add title, transition, clip volume;
- media: generate image, video and music; clean up audio; transcribe;
- history: undo Tantra's last change;
- project: summary.

The engine has 858 commands (`crates/engine`, `kalantra-cli commands --json`). Since 30 Dec Tantra reaches 813 of them through general tools, each judged by its action class (`docs/tantra/COVERAGE.md`); 45 are refused by design (its own history, undo/redo, the app, opening or closing projects, preferences, shortcuts, automation).

- [x] **T-01 v1 Coverage map.** [docs/tantra/COVERAGE.md](tantra/COVERAGE.md), generated by `scripts/tantra-command-catalog.mjs` from `kalantra-cli commands --json` (858 commands: class, typed tool or general tool, or refused with the reason; studio actions at the end). Run it again when commands change. ✅ #51, 2026-12-30
- [~] **T-02 v1 A general command tool.** Done in code: `editor.find_commands`, `editor.query` (read-only), `editor.run_edit`, `editor.run_destructive`, `editor.run_export`, `editor.run_file_write`, `editor.run_local`, `ui.run` (`packages/tantra-tools/src/editor/general.ts`) over the `engine.run` command; a command run with the wrong tool is refused, so each is judged by its class. The panel gives the planner the commands that match the request (`commandHints`), and questions go through the planner so it can read the editor (`questionsUsePlanner`). Tested on the fake engine and in unit tests, and live in the desktop app with a real model (`scripts/reach-live.ts`, 8 of 8: a marker added through `editor.run_edit`, the playhead moved, the typed trim still chosen, a question answered by reading markers; #51, 2026-12-31). **Left:** the same check on the web; result checks are loose (the editor accepted it, nothing changed unreported), so common edits should still get typed tools (T-05).
- [~] **T-03 v1 Pages and navigation:** `ui.navigate {page, tab}` (every `KalantraPage`) and `ui.run` (playhead, go to, selection: 63 commands), allowed in every mode because they don't change the project (#51; live on desktop 2026-12-31: Color, back to Edit, Audio in Assistant mode). **Left:** a live check on the web; tab names are free text today (the UI ignores an unknown tab).
- [~] **T-04 v1 Studio actions as tools:** done for review links (list, create, revoke), review comments (list, resolve), the team (list, invite, change role, remove), revisions (list), shared projects, the media library (list, remove), the AI policy (read, set) and alerts (list, acknowledge): `packages/tantra-tools/src/studio/studio.ts`, run through the signed-in panel (`StudioPort`), only when the project is linked. Sharing is the `share` class and governance `account`: refused in Assistant, asked for in Copilot and Autopilot (#51, 2026-12-30). Actions that move files run in the app (`crates/ui-egui/src/panels/kalantra/studio_actions.rs`, StudioCall `"APP"`, desktop and web): save a revision, send a clip, send the review copy, bring a library file into the bin, take or release the editing lock (#52, 2026-12-31). **Left:** opening a revision and fetch-and-relink are not offered to Tantra (opening replaces the project under the running plan; relinking is the Media page's guided steps); the organisation cap; the same live check on the web. Live on desktop against a local backend-ts (`scripts/studio-actions-live.ts`, 10 of 10, 2026-12-31): revision saved, clip sent, library file downloaded and imported, review copy refused without an export, lock taken and released, and Tantra saving a revision after asking.
- [ ] **T-05 v1 Whole-edit areas with no tool yet:**
  - colour grading (Color Grading, LUTs);
  - effects and keyframes;
  - audio mixing (levels, automation, Essential Sound);
  - captions (none today; KNOWN_LIMITATIONS says so);
  - markers;
  - multicam;
  - speed and time remapping;
  - masks and tracking;
  - graphics templates;
  - export and delivery (queue, presets, render);
  - project actions (new, open, save, import from disk or URL, relink).

  One line each in COVERAGE.md. Done when each area is reachable (T-02 or a tool) and has an eval scenario (T-20).
- [ ] **T-06 v1 Selection and context:** Tantra sees and changes what the user has selected (clip, range, page, playhead) and refers to it ("this clip", "here"). It reads selection today; confirm it can set it. **Details TBD.**
- [ ] **T-07 v1? Long requests:** a plan is capped at 10 steps, with one re-plan. "Do the whole edit" needs longer, chained plans with checkpoints and progress, and user stops between stages. **Design TBD — confirm with user** how autonomous Autopilot may be.

### Safety and correctness at that reach

- [x] **T-10 v1 A permission class for every command** (read, navigate, edit, destructive, local, file write, export, share, account; paid stays on the media tools), checked by the existing permission engine: every catalogued command has one, and the general tools refuse a command of another class. Policy 0.3.0 adds `navigate`, `share`, `account`. Deleting, overwriting, exporting, writing files and sharing ask in Copilot; Autopilot follows its limits. ✅ #51, unit tests, 2026-12-30
- [x] **T-11 v1 Dry run for Kalantra:** the adapter dry-runs typed commands (it had `simulate` already; now tested), and the simulator refuses general engine commands, so a dry run stops at such a step instead of showing the wrong project. ✅ #51, adapter test, 2026-12-30
- [~] **T-12 v1 Server-side permission check:** done on the backend: Tantra's requests say they are Tantra's, with its mode, what they do and whether the user approved; backend-ts runs the same mode matrix (`DEFAULT_POLICY`) with the stricter of that mode and the project owner's cap (`tantra_max_mode` in the AI policy, settable by the owner and through `studio.set_ai_policy`), for Studio actions and media jobs; the panel keeps Tantra within the cap and says so; a refusal is reported, not re-planned (tested; #55; live on desktop against backend-ts: capped to assistant, Tantra's review link refused with the reason, 2026-12-31). **Left:** the editor's own commands (local, checked by the panel only); the file actions the app runs for Tantra are not marked; a Settings control for the cap in the app; a client that hides it is Tantra, or claims approval, cannot be told apart (THREAT_MODEL). Original item: the permission decision runs only in the client today, so another client could skip it. The backend, or the engine's command bus, must run the same `decide()` for requests from Tantra.
- [~] **T-13 v1 Undo for everything Tantra does,** done for Studio actions: each reversible studio tool says how to take itself back (`Tool.studioUndo`: revoke the link it made, remove the member it invited or the file it sent, release the lock it took). "Undo" takes back the latest plan's Studio actions (and its editor change, if it made one), never an older edit instead; a plan that fails after a Studio step takes that step back; replies name what undo cannot take back (a saved revision: the backend has no route to delete one) (tested; #53; live on desktop against backend-ts: "Undo that." revoked the link Tantra made, 2026-12-31). **Left:** undo beyond the latest plan and of multi-stage plans; role and AI-policy changes (the previous value is not read first); revision delete on the backend; keeping the Studio undo record across a reload. Original item: including studio actions (revoke a link it made, remove an invite) and multi-stage plans, not just the most recent transaction.
- [~] **T-14 v1 Tantra's history follows the project:** for a linked project the conversation and the change history were already kept on Kalantra Studio (`/v1/projects/:id/tantra/*`); now a plan waiting for approval is saved with them, so it survives a reload or another computer. It is dropped if the mode changed or a tool is missing, and approving it still re-checks it against the project as it is now (#51, session test, 2026-12-30). **Left:** projects that are not linked stay in the browser (IndexedDB); a live check across two computers.
- [~] **T-15 v1 Resume:** done: the saved conversation marks a plan while it runs; on return Tantra reports it: finished (its change is in the project), stopped with nothing changed (offered again, run with "yes": checked against the project as it is now, media jobs that already ran not paid for twice), or the project changed since (not run again by itself) (session tests; #56). **Left:** a live check (closing the window during a long media job); a plan is never resumed mid-way, only offered again from the start. Original item: a plan running when the window or tab closes resumes or is reported on return. Today it stops.
- [x] **T-16 v1 Prompt-injection and safety evals at the new reach:** done: reviewers' comments and other Studio and editor read results reach the model fenced and quoted (tested), and a value a tool marks as the user's own (`Tool.userWords`; the address an invite goes to) must appear in the user's words, or the step is left out, whatever the model plans (tested; #53). Live eval scenarios with Studio data: `scenarios/studio.json`, std-001 to std-005, recorded with OpenAI only (user decision 2026-12-31: the Google key is rejected), 5 of 5. ✅ #54, 2026-12-31. Record the Gemini set when a key works. Original item: project data, clip names, captions and review comments from other people are untrusted. Extend `phase5` injection scenarios to studio data (review comments, teammates' revision labels).

### Quality, cost, access

- [ ] **T-20 v1 Evals on the real editor:**
  - KNOWN_LIMITATIONS says the evals run on the simulator (`tantra-editor-sim`). Add an eval set that drives the real engine (desktop or web build) with real media, covering T-03–T-05.
  - The recorded replays pass today except for their listed known model failures ([EVALS.md](tantra/EVALS.md)); agree the v1 pass-rate bar with the user.
  - Update KNOWN_LIMITATIONS: its "not integrated yet" table is partly out of date (the panel is mounted, and backend governance exists).
- [ ] **T-21 v1 Tantra needs sign-in** (per D-05): signed-out users see a sign-in prompt in the panel. Model calls, voice and jobs carry the session and the project (already true for the backend path), and the demo model is only a labelled trial, if D-05 keeps it.
- [ ] **T-22 v1 Real cost accounting:** model and job costs come from provider usage or invoices, not estimates (THREAT_MODEL "Spend"). Shown per turn and per month. Ties to P-02.
- [ ] **T-23 v1 Voice in real browsers and the desktop web view:**
  - microphone capture, pause detection and playback, tuned per browser;
  - ElevenLabs called live, with prices in the gateway's price table (KNOWN_LIMITATIONS "Voice").
- [x] **T-24 v1 Model fallbacks and outages:** a provider that cannot serve (down, rate limited, timed out, key refused, billing stopped, model missing) moves the call to the next model in `TANTRA_FALLBACKS`; a bad request or a refusal does not. With no model left, the reply says why in plain words and what to do (retry later, or the server owner fixes the key). Tests turn each provider off in turn (503, 401, 402) and run an outage through backend-ts; live through backend-ts with the rejected Google key as primary: the OpenAI fallback answered, and without a fallback the reply named the refused key (2026-12-31). ✅ #57. Original item: a provider outage gives a clear message and the fallback model. A test turns each provider off. The gateway has fallbacks (24 Dec); verify end to end through backend-ts.
- [ ] **T-25 v1 The panel docks on the web as on desktop:** on the web, Tantra sits beside the editor and can't take a dock place or a page column (the Generative page's Tantra column says it is not available there). See [docs/tantra/PANEL_PLAN.md](tantra/PANEL_PLAN.md), item 11.
- [ ] **T-26 v1? Tantra in the CLI:** see C-03.

---

## A. Accounts and sign-in (all three surfaces)

- [x] **A-00 One sign-in on desktop and web,** shared with Tantra's panel: desktop keeps it in the OS credential store (#39), web in the panel's localStorage (#48).
- [ ] **A-01 v1 Email verification** at sign-up, and on email change. Needs D-02. Until then, anyone can sign up with any address (invites are codes, so access doesn't depend on email).
- [ ] **A-02 v1 Password reset by email.** Needs D-02.
- [ ] **A-03 v1 Account emails:** invite emails (today the code is passed on by hand), alert emails (today in-app and webhook only), sign-in from a new device. Needs D-02.
- [ ] **A-04 v1 Sessions:** "sign out everywhere", revoke other sessions on a password change, an idle timeout, and a list of active sessions. THREAT_MODEL "Still open".
- [ ] **A-05 v1 Kalantra Studio address in the app:**
  - desktop: only `KALANTRA_STUDIO_URL` today;
  - web: `?studio=`, the panel's build-time address, or a meta tag.

  Production builds should point at the production backend by default, with a setting for self-hosted or staging.
- [ ] **A-06 v1? SSO sign-in (OIDC, then SAML):** settings are stored, but there is no sign-in. Needs D-08.
- [ ] **A-07 later Multi-factor sign-in** (TOTP and recovery codes), required for organisation owners and admins, with a step-up check before changing the cap, SCIM tokens or members. Deferred by decision on 30 Dec. See THREAT_MODEL "Planned upgrades".
- [ ] **A-08 v1? SCIM groups mapped to organisation roles;** user names unique per organisation, not across all of them.
- [x] **A-09 Organisations, roles, per-organisation SCIM tokens, the monthly cap, alerts** (#38, #45, #46).
- [x] **A-10 Account export and deletion** (#38), and the 8-character password minimum with common passwords refused (#46).

---

## B. Kalantra Studio backend in production

- [ ] **B-01 v1 Hosting and HTTPS** (D-01):
  - TLS in front of backend-ts, `TRUST_PROXY=1` behind it;
  - `CORS_ORIGINS` set to the real web origin;
  - a health check;
  - zero-downtime deploys.
- [ ] **B-02 v1 Database** (D-03):
  - Postgres driver and migrations, or SQLite with backups (decide);
  - a migration framework (today, columns are added at start-up);
  - backup and restore, tested.
- [ ] **B-03 v1 File storage:**
  - media, revisions and review copies on object storage (S3 or R2; the store exists in `store.ts`, but these routes write to local disk);
  - encryption at rest;
  - signed, short-lived download links for review media;
  - a quota per user and organisation.
- [ ] **B-04 v1 More than one backend instance:**
  - Collab's live events (`emitCollab`, server-sent events) are held in one process's memory, so they need a shared bus;
  - rate limits are already in the database;
  - check the media job queue's durability across restarts.
- [ ] **B-05 v1 Media engine in production:** `TANTRA_MEDIA=engine` with provider keys and FFmpeg on the server; job retries; long jobs; storage clean-up. Today the backend says "media engine: OFF" without keys.
- [ ] **B-06 v1 Observability:**
  - structured logs (already redacted);
  - metrics (latency, errors, spend);
  - alerts to the team, not only per account (today: an alerts table and a webhook);
  - error tracking.
- [ ] **B-07 v1 Security sign-off:**
  - close or accept THREAT_MODEL's "Still open" list;
  - make the dependency audit blocking in CI;
  - an external review or pen test (**TBD with user**).
- [ ] **B-08 v1 Load and abuse:** load test the API, gateway and job routes; the per-account API limit (600 a minute) checked against real use.
- [ ] **B-09 v1 Provider keys and spend:** keys only on the server (true today); per-organisation caps (done, #45); spend from invoices (T-22).
- [x] **B-10 Web hardening:** headers, body limits, rate limits in the database, log redaction (#44).

---

## P. Plans and billing (not started)

- [ ] **P-01 v1 Plans:** what each plan includes (AI credits, storage, seats, review links), and the limits enforced on the backend. Needs D-04.
- [ ] **P-02 v1 Payments:** checkout, invoices, failed payments, cancellations, refunds, taxes. Needs D-04.
- [ ] **P-03 v1 Usage shown to users:** AI spend per project, organisation and month (partly done: the Settings policy card, the organisation spend), storage used, plan limits.
- [ ] **P-04 v1? Organisation billing:** one bill for an organisation, seats.

---

## D. Desktop app (macOS, Windows, Linux)

- [ ] **DA-01 v1 Release pipeline running:**
  - GitHub Actions is off (billing, 29 Dec), so the signed and notarised builds in [docs/releasing.md](releasing.md) can't run.
  - Turn CI back on, or move it.
  - Do a full release dry run per platform (D-06).
- [ ] **DA-02 v1 Launch crashes and PR CI on three systems:** [gaps.md G4](gaps.md) and roadmap B1. macOS tests on pull requests.
- [ ] **DA-03 v1 Windows and Linux at run time:** [gaps.md G9](gaps.md); audio devices ([G17](gaps.md)).
- [ ] **DA-04 v1 Updates:** the stable updater (`crates/ui-egui/src/updates_ui.rs`) and AppImage updates exist; check the update path end to end on each platform. Nightly builds are updated by ArtCraft Launcher. **Details TBD.**
- [ ] **DA-05 v1 Crash reporting:** panics go to local crash logs (`<data dir>/Logs/crash-*.log`). Decide whether to send crash reports, with consent and without personal data. **TBD.**
- [ ] **DA-06 v1 First run:** sign-in or sign-up, choose or create a project, a short guide to Tantra, consent to cloud AI (the panel has a cloud-consent card). **Design TBD.**
- [ ] **DA-07 v1 Tantra web view on every platform:** the panel's web view (wry) is checked on macOS and Windows; Linux (WebKitGTK) **TBD**. Also: floating Tantra, a second display and a screen reader are not checked (PANEL_PLAN).
- [ ] **DA-08 later Desktop Studio address setting** (see A-05).

---

## W. Web app

- [x] **W-00 Kalantra Studio pages on the web as on desktop** (#48): sign-in shared with the panel, Review, Collab, Media library, Settings policy, organisations, alerts, Generative on backend jobs; no provider keys in the page.
- [ ] **W-01 v1 Hosting:**
  - a static site with `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy`;
  - `.wasm` served as `application/wasm`;
  - caching and compression;
  - a CDN;
  - the production `VITE_TANTRA_BACKEND_URL`, or a meta tag (D-01).
- [ ] **W-02 v1 Release build size and start time:** the dev build is 220 MB of wasm; measure the release build, its start time, and memory on a mid-range laptop. **Targets TBD.**
- [ ] **W-03 v1 Supported browsers** (D-06): WebGPU, with WebGL2 as fallback; WebCodecs; OPFS; AudioWorklet. [gaps.md G20](gaps.md) lists the shell gaps. Test the matrix.
- [ ] **W-04 v1 The session in localStorage:** any script on the page can read it. Add a strict Content-Security-Policy for the app page, or move the session to an HttpOnly cookie. **Decide.**
- [ ] **W-05 v1? Downloads continue after a stop** (today they restart on the web; uploads already continue).
- [ ] **W-06 v1 Remove the dead dev-server proxies** (`/api/openai`, `/api/gemini` in `xtask`), which nothing calls since #48.
- [ ] **W-07 v1 Panel docking on the web** (T-25).
- [ ] **W-08 v1 Large projects in the browser:** OPFS quota, memory without threads (`frameWorkers: cooperative`), many clips. **Limits TBD.**

---

## C. CLI (`kalantra-cli`)

Today the CLI is a headless engine: "every engine command is one shell call away, for scripts and AI agents" (`apps/kalantra-cli`, [docs/agents.md](agents.md)). It has no Kalantra Studio sign-in and no Tantra.

- [ ] **C-01 v1 Sign-in from the CLI:**
  - a `kalantra-cli login` (device-code or browser flow), `logout` and `whoami`;
  - the session kept in the OS credential store, like the desktop.

  **Flow TBD — confirm with user.**
- [ ] **C-02 v1 Kalantra Studio from the CLI:** link a project, upload and download media, review links, revisions, the AI policy. Probably subcommands over the same backend routes. **Scope TBD** (D-11).
- [ ] **C-03 v1? Tantra from the CLI:**
  - natural-language requests on a project, for example `kalantra-cli tantra "tighten the intro"` or an interactive chat;
  - approvals in the terminal;
  - the same tools, permission checks and backend governance as the panel.

  Needs a Node or Rust host for `tantra-core` outside the browser. **Design TBD** (D-11).
- [ ] **C-04 v1 Packaging and installation** of the CLI on each platform, with its own updates and docs. **TBD.**
- [ ] **C-05 v1 Parity tests:** the same request through the desktop, web and CLI gives the same edit.

---

## E. The editor itself

[docs/gaps.md](gaps.md) is the source: G1–G20 against Premiere, with estimates. Those marked as blocking beta there:
- G2 `.prproj` import;
- G3 interlaced and 4:4:4 camera media;
- G4 launch crashes and CI;
- G6 real-world media corpus and workflow tests.

- [ ] **E-01 v1 Decide which gaps are in v1** (D-10), and copy them here as items, one per gap.
- [ ] **E-02 v1 Alpha gate still passes** ([roadmap.md](roadmap.md) "Alpha gate") on every v1 platform, not only macOS.
- [ ] **E-03 v1? Localization:** [G14](gaps.md); the languages for v1 are **TBD**.
- [ ] **E-04 v1 Performance targets** for playback, export and start-up on reference machines ([G16](gaps.md), [docs/performance.md](performance.md)). **Targets TBD.**

---

## S. Studio pages (each page real, or clearly labelled)

[docs/studio/PAGE_AUDIT.md](studio/PAGE_AUDIT.md) has the audit, what is fixed and the "Known limits of what is done".

- [ ] **S-01 v1 Re-audit every page against today's code:** the audit is from 29 Dec. Fix or label what still pretends, so that every control does what it says or says it isn't available. Pages to check closely:
  - VFX (tracker points, 3D scene);
  - Ecosystem (plugin scan paths stored only);
  - Enterprise SSO ("settings only");
  - Remote Recording Rooms ("TURN required");
  - Export delivery;
  - loudness ("average level, not BS.1770");
  - Media watch folders (stored, not watched).
- [ ] **S-02 v1 Review:**
  - link passwords;
  - versions of the review copy;
  - comments with drawings and replies;
  - email when a comment arrives (A-03).

  The watermark is an overlay, not burned into the file. **Which of these are v1: TBD.**
- [ ] **S-03 v1 Collab:**
  - the lock is advisory, and nothing merges two people's changes;
  - no live presence;
  - revisions don't record which library files they need (partly answered by "Check this project for missing media").

  Decide: a hard lock, merging, or both. **TBD.**
- [ ] **S-04 v1 Media:** proxies and thumbnails on the backend, so teammates don't download full files.
- [ ] **S-05 v1 Things kept only in the project on this computer:** snapshots, sign-offs, the review comments inbox, style profiles, prompt templates, effect macros. Decide which move to Kalantra Studio for teams. **TBD.**
- [ ] **S-06 v1 Settings:**
  - only the owner changes the AI policy;
  - training opt-out is stored but not sent to providers (D-07);
  - the preferences window still draws over the Settings page.

---

## Q. Quality, tests and CI

- [ ] **Q-01 v1 CI running again** (GitHub Actions is off for billing), on three systems, with Tantra CI, backend tests and Rust tests.
- [ ] **Q-02 v1 Rust UI tests fixed on main:**
  - Most panic before they check anything: the Edit page draws symbols the test fonts lack (missing-glyph panic).
  - Even with the local workaround, 38 integration tests and one theme test fail on main.
  - Done when `cargo test -p kalantra-ui-egui` passes in CI.
- [ ] **Q-03 v1 End-to-end tests across surfaces, against a real backend-ts:**
  - desktop (control channel), web (headless browser, `window.kalantra`) and CLI;
  - sign-in, linking, Review, Collab, Media, Settings, Generative (with a fake media engine), and Tantra turns.

  The live checks so far were done by hand (see the PRs).
- [ ] **Q-04 v1 Real-world media corpus and workflow tests** ([G6](gaps.md)).
- [ ] **Q-05 v1 Release checklist:** what is run by hand before each release, and who signs off. **TBD.**

---

## L. Legal, privacy, support

- [ ] **L-01 v1 Privacy policy, terms, data retention, regions** (D-09).
- [ ] **L-02 v1 AI data processing:** what is sent to which provider, and the consent text (the panel and Settings ask for cloud consent per project). Also: training opt-out sent to providers, or removed (S-06). Providers today: Anthropic, Google, OpenAI (models, images, transcription), ElevenLabs (voice) and, since #50, fal.ai (Flux images, Kling video; reference images and frames are sent to it).
- [ ] **L-03 v1 Codec and font licensing** for a commercial release (D-09).
- [ ] **L-04 v1 User documentation and in-app help:** getting started, Tantra examples, teams and organisations, self-hosting. **Scope TBD.**
- [ ] **L-05 v1 Support:** how users report problems, and where crash logs and feedback go. **TBD.**

---

## Revision history

| Date | Change | By |
| --- | --- | --- |
| 2026-12-30 | First version, from a survey of the repo at `324d5c8` (PRs #38–#48, gaps.md, roadmap, Tantra and studio docs, the CLI). | Person 4 (with Claude) |
| 2026-12-31 | T-01, T-10, T-11 done; T-02, T-03, T-04, T-14 partly done (tantra-reach); T-02 and T-03 checked live on desktop. | Person 4 (with Claude) |
| 2026-12-31 | T-04: file-moving studio actions run by the app (studio-file-actions). | Person 4 (with Claude) |
| 2026-12-31 | T-13 (Studio undo and rollback) and T-16 (invites only to addresses the user wrote; Studio data fenced) partly done. | Person 4 (with Claude) |
| 2026-12-31 | T-16 done (Studio eval scenarios, OpenAI only); T-12 partly done (backend enforces the owner's cap on Tantra). | Person 4 (with Claude) |
| 2026-12-31 | T-15 partly done (interrupted plans reported and offered again); T-24 done (fallback on unusable providers, plain messages). | Person 4 (with Claude) |
