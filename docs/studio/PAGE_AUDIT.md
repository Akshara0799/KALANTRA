# Kalantra Studio pages: what is real (audit, 29 December 2026)

What each of the 16 studio pages (`crates/ui-egui/src/panels/kalantra/`) does when you use it, checked against the engine commands they call (`crates/engine/src/kalantra.rs` for the `kalantra.*` ones). The purpose is to see which features to keep, which to connect to the backend, and which to remove or relabel.

| Status | Meaning |
| --- | --- |
| **Real** | Does what it says, through the editor's engine. |
| **Local only** | Real, but kept in the project file on this computer; nothing is shared or synced. |
| **Rule-based** | Works by fixed rules, not AI or measurement; fine if it says so. |
| **Misleading** | Says or shows something that did not happen. |
| **Harmful** | Changes the user's work in a way they did not ask for, or claims a safety property that does not hold. |

## Harmful: fix first

| Where | What happens | Fix |
| --- | --- | --- |
| Settings and Home: **Sign in / Create account** | Any email with any 4-character password "signs in", sets the profile to "✓ Verified" and says "synced". Nothing reaches the backend. | Sign in through backend-ts for real (F1); until then, no sign-in button that pretends. |
| Settings: **Delete account** | Says "Account deletion requested on backend-ts" and clears the local profile. Nothing reaches the backend. | Call `DELETE /api/v1/auth/me` with the password (F1); until then, say it only clears this computer's profile. |
| Settings: **Encrypt exported review & archive packages** | Stored as a setting; nothing is encrypted. | Remove the option until exports are encrypted. |
| Captions: **Translate** | Overwrites every caption with `[ES] original text` (only "hello" and "welcome to kalantra" are translated) and sets the track's language. | Remove until there is real translation; it must write to a new caption track, never over the original. |
| Media: **Verify checksum** | Hashes the clip's *name*, calls it `sha256` and marks the file "verified". A corrupt file shows as verified. | Hash the file's bytes for real, or remove. |
| Crop, chroma key and five other `kalantra.*` commands, with nothing selected | Pick the first clip on the timeline and change it; with no clip at all, place media or generate a "Master Plate" clip and change that. | Refuse with "select a clip first". |
| Settings: **AI guardrails** (local-only, consent, budget) | Saved in the project file and used only by the Generative page. Tantra follows the project's settings in Kalantra Studio, so switching local-only on here does not stop Tantra's cloud calls. | Read and write the backend's project settings (Settings step); until then, say what the switches cover. |
| Settings: **Always embed C2PA provenance** | Records a flag on generated assets; nothing is embedded in exported files. | Call it what it is (recorded in the project) until exports embed it. |
| Web build: **Generative with your own key** | The page keeps the user's OpenAI and Gemini API keys in the browser's localStorage and calls the providers from the page (`apps/kalantra-web/web/index.html`). Any script on the page can read the keys, and the calls skip the backend's consent, local-only and budget checks. It does generate for real. | Move generation onto the backend's jobs (Generative step); then remove the keys from the page. |
| Export: **Build versions** | Creates four empty sequences (not copies of the master) and lists them as "Validated & Ready" with made-up checksums. Nothing is exported. | Duplicate the master into each aspect for real, and show them as "not exported yet". |

## Misleading: relabel or connect

| Where | What it shows | Truth |
| --- | --- | --- |
| Collab, Ecosystem, Project | "backend-ts · :8788", "API LIVE :8788", "Connected · Sync & Merge" | No network call is made from these pages. |
| Collab: review link | `http://127.0.0.1:8788/review/<project-name>` | Not a working link; real review links come from the backend with a secret token. |
| Ecosystem: plugin scan paths | "registered on backend /api/v1/projects/:id/plugins" | Only stored locally. |
| Generative: providers and credits | Cloud providers and a credit cost per job | Every job is drawn by the engine as a pattern or tone ("Kalantra Studio v2"); no provider is called and no money is spent. |
| Export: delivery queue | "Validated & Ready", `sha256:…` | Nothing is rendered or checked; the checksum is made up. |
| VFX: tracker points | Confidence 96%, "stabilized" | No tracking runs; the point is stored where it was clicked. |
| VFX 3D: objects and "LIVE PLATE" | A 3D scene | Stored only; the renderer never draws it. |
| Audio and captions QC: loudness | "Integrated LUFS" | Real audio, but only the first half second, measured as average level, not BS.1770 loudness. |
| Media: watch folders | A watched folder | Only the path is stored; nothing watches it. |

## Local only (real, not shared)

Snapshots, compare and restore; review comments, replies, tasks and approvals; style profiles and prompt templates; effect macros; colour looks; storyboard and screenplay blocks; media tags and metadata. All are kept in the project file. Collaboration needs them on the backend (Review, Collab).

## Rule-based (fine if labelled)

Script breakdown (scenes and characters from screenplay blocks), storyboard from script (one panel per heading or action), QC black-frame check (gaps between clips, not dark pictures).

## Real

The pages' editing controls built on the editor's own commands: effects, the mixer, transcription, source insert and overwrite, markers, proxies, relinking, sequences and bins, speed and duration, crop and chroma key with a clip selected, colour looks and Lumetri, and the VFX graph's transform and opacity nodes (they set the clip's real effects).

## Order of work

1. **Stop the harm** (this table's first part): remove or refuse the harmful actions, and change the misleading labels to what is true.
2. **F1 one sign-in for the app**: the Rust app signs in to backend-ts (`ureq`), keeps the token in the OS credential store (`keyring`), and hands the session to the Tantra panel, so you sign in once.
3. **F2 project link in the project file**: the backend project id is saved with the project, so the same project on two machines is one backend project.
4. **F3 background requests**: network calls off the UI thread, with progress, errors and an offline state on the page.
5. **F4 honest states**: every connected feature says local only, not signed in, synced, or failed.

Then the pages themselves: Generative Media Studio on real jobs (with Tantra), Review and Collab on the backend's review, lock and revision routes, the Media page on the backend library.

## Done so far (merged into main)

- **Stop the harm:** the harmful items above are removed or fixed, and the misleading labels say what is true. Commands that change a clip act on the selected clip only. "Build versions" copies the master into each shape, listed as not exported yet.
- **F1 one sign-in:** with `KALANTRA_STUDIO_URL` (for example `http://127.0.0.1:8788`), the Home and Settings pages sign in, sign up, sign out and delete the account through backend-ts.
  - A worker thread makes the calls, off the UI thread.
  - The session is kept in the OS credential store (Windows Credential Manager, macOS Keychain).
  - Tantra's panel is handed the same session and reports its own sign-ins back.
  - Without the address, the pages say Kalantra Studio is not set up in this app.
- **F2 project link:** the backend project id is saved in the project file per backend address (`kalantra.studio.link` / `setLink`), and the panel and the Generative page use it.
- **Generative Media Studio:**
  - Tantra sits in the page's right-hand column (Ctrl+Alt+Shift+H hides it, T shows it).
  - On the desktop, signed in, **Generate** for an image, a video or music runs as a backend media job on the linked project. The page follows its progress, downloads the files, imports them, and places them at the playhead when asked.
  - Without Kalantra Studio, Generate says why; **Insert placeholder** is the one stand-in left, labelled as not AI media. The other procedural generators (AI Replacement BG, Split AI Stems, the Studio Canvas template, Variation) are removed.
  - The web build keeps its own-key generation until it moves to backend jobs.
- **Review** (Review page, Studio tab): a 7-day review link people open without an account (`/review/<token>`), a finished export sent as the review copy they watch, their comments brought in (jump to the time, resolve, add as markers) and their approvals.
- **Collab** (Collab page, left column):
  - **Team:** the owner invites people as editor or reviewer. The invite code is shown once and works once; access belongs to the account that accepts it (signing up with the invited address is not enough). The owner changes roles and removes people; members can leave.
  - **Roles:** reviewers read the project; saving revisions, the editing lock, media jobs and Tantra's history need owner or editor.
  - **Editing lock:** "I'm editing this project" holds the project's lock on Kalantra Studio, renewed every minute; it lapses three minutes after the app stops renewing it. Teammates see who holds it. It does not stop anyone editing.
  - **Revisions:** editors send the project file as a revision; members open one (it is downloaded to Documents/Kalantra/Shared and opened). Media files are not in revisions: they are shared through the Media page's library.
  - Snapshots, sign-offs and the notes inbox on the same page stay in the project on this computer.
- **Media** (Media page, "Shared library" in the left column):
  - Editors send the selected clip, with its tags, to the project's library on Kalantra Studio. The file streams from disk (up to 8 GiB by default, `MEDIA_MAX_UPLOAD_BYTES`), and the backend records its SHA-256.
  - Every member sees the library and brings a file into their bin with **Add to bin**: it is downloaded to Documents/Kalantra/Media/<project> and imported. A file already in the bin (same name and size) says so; a different file of the same name is kept as "name (2)".
  - Editors remove files from the library; copies already in bins stay.
  - The made-up "Interview Takes" and "CG Elements" bins shown in an empty project are gone.
  - Not yet: proxies or thumbnails on the backend, resuming a stopped transfer, and comparing checksums on this computer.
- **Settings** (Settings page, AI Safety & Privacy):
  - Signed in, a card shows the project's AI policy on Kalantra Studio: cloud AI consent, local-only AI, local-only project, training opt-out, the monthly budget and this month's spend, with one line saying what Tantra and media jobs get under it. Every member sees it; the owner changes it there, and each change goes to the backend's audit log.
  - A saved change is copied into the project's own policy. The switches Kalantra Studio does not have (face and voice consent, provenance, autopilot spend, step-by-step) stay in the project, labelled so.
  - Tantra's panel shows collaborators the same policy (before, they could not read it) and reads it again every 30 seconds, so a change on the Settings page shows up there.
  - The Settings page opens on Account. The editor's preferences window (Preferences tab) covers the page's tabs; OK or Cancel brings them back.

## Known limits of what is done (30 December 2026)

What each finished piece does not do yet, for later work. PR numbers are on GitHub (`dhanyasipremsagar/KALANTRA`).

**Accounts and safety, phase A (#38)**

- No email is sent: there is no sign-up confirmation, password reset or invite mail. The mail provider (Resend, Postmark or SES) and its account owner are still open questions.
- The password minimum is 8 characters (decided 30 December; `PASSWORD_MIN_LENGTH` raises it), with common passwords refused. There is no multi-factor sign-in: organisation admins do not need it for now, and multi-factor sign-in for admins is a planned upgrade (see the threat model).
- The database is SQLite on the backend's disk. Hosting, and whether to move to Postgres, are not decided.

**Studio pages and one sign-in (#39)**

- The desktop pages talk to Kalantra Studio only when the app is started with `KALANTRA_STUDIO_URL` (the web build: `?studio=`, the panel's address, or a meta tag). There is no address setting in the app yet.
- Generate runs real jobs only when the backend's media engine is on (`TANTRA_MEDIA=engine` plus provider keys). Otherwise the job fails with the backend's reason. (The web build's own-key generation is removed: see Web build.)

**Review (#40)**

- A review link's address is shown only on the day it is made, in that session: the backend keeps only a hash of the token. A lost address means a new link.
- Fixed 30 December: the desktop page chooses the link's length (1 to 90 days) and whether reviewers may download the copy; editors make and revoke links, and members (reviewers too) comment, approve and read comments. A link's `watermark` draws “REVIEW COPY · label” over the reviewer's player.
- The watermark is an overlay in the page, not burned into the video file (the desktop page's “Watermark the player” switch, on by default, sets it). There are no link passwords.
- The review copy is the newest project file tagged `review`. There is one per project, and no versions to compare.
- Reviewers are not signed in: the name on a comment is whatever they type.
- Comments are text at a time. There are no drawings on the frame, replies, or email when a comment arrives (the desktop page has to be open, or refreshed).

**Collab (#41)**

- The editing lock is a notice, not a block. Anyone with the project can still edit, and two editors can save over each other's revisions.
- Opening a revision replaces the open project. Nothing merges two people's changes.
- A revision holds the project file only (up to 200 MB). Media goes through the Media page's library. Fixed 30 December: there, “Check this project for missing media” finds offline clips the library has (by file name), downloads them and relinks each clip (by content fingerprint first, then by file name).
- An invite is a code the owner passes on by hand: no email (see phase A).
- A teammate's Join and "Shared with you" were tested through the API, not in a second running app.
- There is no live presence (who is looking at what) and no in-app notification of new revisions; the page shows them on refresh.

**Media (#42)**

- No proxies or thumbnails on the backend: teammates download the full file.
- Fixed 30 December: a stopped download continues where it stopped (byte range, only for the same file: the backend's ETag must match), and so does a stopped upload of a clip or a review copy (the backend keeps the upload for a day and says how much arrived).
- Fixed 30 December: library files sent from the editor carry the clip's content fingerprint (size plus first and last MiB), so “in your bin” and “Fetch and relink” recognise a file by content, renamed or not; files without one (sent before, or from elsewhere) are matched by name (and size). The backend also records each file's SHA-256, which the editor does not compute.
- Library files are kept on the backend's local disk (`MEDIA_STORAGE_DIR`). The S3 or R2 store in `store.ts` is not used by these routes yet.
- Fixed 30 December: the library's count is asked for as soon as the Media page opens.
- Downloads go to Documents/Kalantra/Media/<project>, with no choice of folder.

**Settings (#43)**

- Only the owner changes the AI policy; editors cannot, even for the budget.
- Training opt-out is stored on Kalantra Studio, but no provider setting is sent from it.
- The policy is per project; organisations add a monthly cap over all their projects (#45), set on Settings ▸ Enterprise.
- Tantra's panel can take up to 30 seconds to show a change made on the Settings page.
- Fixed 30 December: signed in, the Account tab shows the month's spend from Kalantra Studio (the local credit count, without "-0.0", only when signed out).
- The preferences window still draws over the Settings page; it is no longer opened by default.

**Organisations and alerts (#45, desktop screens 30 December)**

- Settings ▸ Enterprise lists your organisations: make one, choose the open project's organisation (its owner), see each organisation's spend and cap (owners set it) and manage its SCIM tokens. Settings ▸ Account lists alerts with Acknowledge.
- Alerts reach people only there and through the webhook: no email, no notification outside the Settings page.

**Security (Phase C)**

- What the backend protects, what is in place and what is still open is in [THREAT_MODEL.md](THREAT_MODEL.md).

**Web build (30 December: level with the desktop)**

- **Same pages:** the web build runs the same pages with a Kalantra Studio connection of its own (`apps/kalantra-web/src/studio.rs`): the same requests with `fetch`, the project linked the same way, and one sign-in with Tantra's panel. Sign-in on Home and Settings, Review, Collab, the Media library, the Settings AI policy, organisations, alerts and Generative behave as on the desktop. See [docs/web.md](../web.md).
- **No keys in the browser:** web Generative now runs on Kalantra Studio jobs. The page's own-key generation, which kept OpenAI and Gemini keys in localStorage and called providers from the page, is removed. So is the Settings key vault, now a card saying which AI services the server runs, and a leftover "delete account" call to `127.0.0.1:8788`.
- **Differences that remain:**
  - Downloads in the browser start again when stopped (uploads continue).
  - The session is in localStorage (the panel's store), not an OS credential store.
  - Without Kalantra Studio there is no generation on the web (on both, Insert placeholder is the stand-in).
- **Dead code:** the web dev server (`cargo xtask serve`) still has the `/api/openai` and `/api/gemini` proxies the removed page code used; nothing calls them now.

**Page redesigns from Person 3 (31 December, #50)**

- Edit Bar, Generative (three columns), Export, Script and pages 11, 13 to 15 were re-laid out. In review, controls that did nothing were removed or made real: the Generative page's provider menu and "Save Key" box (provider keys stay on Kalantra Studio, and nothing read the key) became a line saying so; the negative prompt is now sent, as "Avoid: …" at the end of the prompt (jobs have no separate field); Export's "Loudness Target" buttons, which set nothing, became a note that the destination preset carries the target.
- Export still has no loudness setting of its own (the engine's `file.exportMedia` has `loudnessLufs`; the page's queue does not pass it).

**Tantra running the pages' file actions (31 December)**

- Tantra can save a revision, send a clip or the review copy, bring a library file into the bin and take or release the editing lock: the same requests as the Collab, Review and Media buttons, started by app commands (`studio_actions.rs`) and finished whichever page is showing. A lock Tantra asked for and was refused is not retried (the Collab checkbox retries every minute).
- Not offered to Tantra: opening a revision, and fetching and relinking missing media.

**Tests**

- Most Rust UI tests fail on main before they check anything: the Edit page draws symbols the test fonts lack. They are run locally with a missing-glyph workaround that is never committed. Even with it, 38 integration tests and one theme test fail on main; the PRs above added none.
- GitHub Actions is off (billing), so every check is run locally before a push.
