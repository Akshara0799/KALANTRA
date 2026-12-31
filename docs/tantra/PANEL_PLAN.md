# Tantra as a docked panel in the editor: plan and decisions

Status: draft for discussion (29 Dec 2026). Needs answers from the project owner, Person 1 (editor and docking code) and Navneet (Kalantra pages) before work starts.

## Today

- **Desktop:** Tantra is a fixed strip, 400 points wide, on the right of the window. It is a child web view (`apps/kalantra/src/tantra_panel.rs`, ADR 0012). The editor is told the window is 400 points narrower, so its own layout never knows the panel is there. It shows only when the window is at least 1,300 points wide. It can be hidden (Ctrl+Alt+Shift+H) but not resized, moved, tabbed or floated.
- **Web:** the same panel is an HTML element on the right of the page, and the editor's canvas is made 400 px narrower (`apps/tantra-kalantra/src/styles.css`).
- So on both, Tantra always takes 400 points from the editor, whatever the workspace.

## Goal

Tantra becomes one more panel in the editor's docking system, like Effect Controls or Project Notes:

- It opens from Window ▸ Tantra, sits in a tab group, can be resized, moved, closed, maximized, and saved in workspaces.
- The editor gets the whole window back when Tantra is closed, or shares it the way the user arranges.
- Web and desktop keep one panel (ADR 0012), so the chat UI stays the same React bundle.

## How it would work (proposed)

1. **The editor's half (Rust, `crates/ui-egui`):**
   - a new `PanelKind::Tantra`, with title, Window menu entry, shortcut scope and a place in the built-in workspaces;
   - its body draws nothing but a placeholder. Each frame it publishes "Tantra's rectangle, and whether it can be seen";
   - "can be seen" is false when its tab is not the front tab, its frame is collapsed, a menu, popup, dialog, tooltip or drag preview covers it, or the editor is on a page without the dock.
2. **The host's half:**
   - Desktop: `tantra_panel.rs` moves the web view to that rectangle, or hides it, every frame. It no longer narrows the editor's input.
   - Web: the page moves `#tantra-dock` over the canvas at that rectangle, or hides it. The canvas keeps the full page.
3. **Keyboard:** the existing chords stay. Ctrl+Alt+Shift+T also opens the panel if it is closed. Rule 21 still holds: F6 leaves the panel.

The editor engine, the bridge (`execute`, `kalantra:changed`), the adapter and Tantra's loop do not change.

## Why a web view over egui is the hard part

A native web view is always drawn above egui. Anything egui draws over Tantra's rectangle would be hidden behind it: menus, context menus, combo-box lists, tooltips, modal dialogs, the drag-to-dock preview, and floating panels. So the web view must be hidden, or replaced by a still picture of itself, whenever something covers it. On the web the page can do the same with CSS, but the same rule is needed. This is the main work and the main risk.

## Decisions needed

### For the project owner

1. **Web view panel, or rewrite the chat in egui?**
   - a) **Docked web view (recommended).** The same React panel on web and desktop, so ADR 0012 stands. Cost: the covering problem above.
   - b) **Chat drawn in egui**, with Tantra's loop running in a hidden web view or a Node sidecar. It docks like any panel with no covering problems, but means two chat UIs (React on the web, egui on desktop), and streaming, plan cards, history and voice rebuilt in Rust. That goes against ADR 0012.
   - c) **Move the loop to Rust as well.** Months of work. Only worth it if the Rust team will own Tantra (an open question in ADR 0012).
2. **Default place and size.** For example: a tab beside Effect Controls / Properties on the right, about 380 points wide, open in the Editing workspace and closed in others. Or closed everywhere until the user opens it.
3. **Pages.** Which of Navneet's pages show Tantra: only Edit (where the dock is), or every page (Home, Color, Audio…)? If every page, pages without the dock need their own place for it.
4. **The "Gen AI" page and the "AI Generate Asset" button.** Do they open the Tantra panel, stay separate, or merge?

### For Person 1 (editor and docking)

5. **Covered or not.** Can craft-ui's dock report "this panel's body is on screen and nothing is drawn over it" each frame (front tab, not collapsed, no egui area above it)? Or should Kalantra work it out from egui's layers? This decides whether the change touches `craft-libs`, which is outside this repo.
6. **When covered: hide, or show a still picture?** Hiding is simple but flickers when a menu opens over the panel. A still picture (WebView2 can capture itself) looks right but is more work. Hiding first, a picture later, is the cheap path.
7. **Floating.** Panels may float, even as separate OS windows on a second display (`allow_native`). For Tantra:
   - a) no floating at first (recommended); or
   - b) floating inside the main window only; or
   - c) separate OS windows, which means re-creating the web view in that window. The conversation survives (it is saved), but a reply being written would be cut off.
8. **Width limits.** Tantra's narrowest usable width (about 320 points), and what happens below it (scroll, or a narrow layout).
9. **Workspaces and saved layouts.** Adding `PanelKind::Tantra` changes saved workspace files. Old layouts must load without it, and the built-in workspaces get it in the agreed place.
10. **Accessibility.** egui's accessibility tree cannot include the web view. Today screen readers reach the panel through the web view's own tree. A docked panel should at least appear in egui's tree as a named panel, so screen-reader users can find it.

### For Navneet (pages) and the web app

11. **The web build.** The editor canvas would no longer be narrowed. The panel element is placed over the canvas at the panel's rectangle. Who owns `apps/kalantra-web`'s side of that (the call that reports the rectangle to the page)?
12. **Conflicts with work in progress.** #25 (Navneet) changes the Edit page bar and settings, and `person3-frontend` changes page bars. The new panel should be added after those merge, or the work must be coordinated.

## Suggested order, once decided

1. Person 1 confirms decision 5 (how to know the panel is visible). A small spike: a `PanelKind::Tantra` that draws a coloured box, plus the host moving the web view onto it. Check menus, tooltips, the dock drag preview and tab switching on Windows.
2. The desktop: web view follows the panel. Hide when covered. Workspaces, Window menu, keyboard. The old fixed strip is removed.
3. The web: the same contract in `kalantra-web` and the panel page.
4. Live checks: `panel-smoke.ts`, `backend-live.ts --attach`, DEMO.md workflows, on desktop and web; keyboard and screen-reader pass.
5. A still picture when covered (decision 6), if hiding flickers too much.

## Trial on the desktop (29 December 2026)

The spike in step 1 is built on Windows (branch `tantra-docked-panel`): `PanelKind::Tantra` on the
Edit page, and the existing web view moved onto the panel's body each frame. The project owner
chose: web view first, rewrite later only if it falls short; Tantra in front of the Properties
group in the Editing workspace; the Edit page only (Generative Media Studio may use it later).

Checked with `packages/tantra-editor-kalantra/scripts/docked-panel.ts` against the debug app
(`--demo`, demo model) and by screen captures:

- Tantra opens as a tab, fills the tab body exactly (538 × 470 page pixels at 125 %), hides when
  another tab is in front or the tab is closed, and comes back at the same size. All passed.
- A trim asked from the docked panel made the selected clip 1 s shorter; no page errors.
- The editor keeps its whole working area: nothing is narrowed for Tantra.
- A dialog (Recover Unsaved Work) and a dock menu over the panel hide the web view, so they are
  not drawn under it. The whole panel goes blank while one is open, not just the part covered.
- Tooltips first hid it too, and egui keeps a tooltip up while its widget has keyboard focus: after
  a menu closed, focus stayed on the Panel Menu button and Tantra stayed blank. Tooltips no longer
  count as covering; one that reaches into the panel is drawn under the web view.
- The app reopens with the layout in use when it last closed (`workspaces.json` → `last`), so
  someone upgrading keeps their old layout without Tantra until Window ▸ Workspaces ▸ Reset to Saved
  Layout, or until they open Tantra (Ctrl+Alt+Shift+T or Window ▸ Tantra), which adds it to the
  Properties group.
- At this height Tantra's header and footer left little room for the chat, and the footer's
  shortcut line ran into the microphone and Send buttons. Fixed in the desktop page
  (`apps/tantra-kalantra`): the footer is one line (the keys shorten, Licences stays), a short tab
  (under 560 px) gets a tighter header with the mode's hint kept for screen readers and tooltips,
  and the panel no longer scrolls as a whole (screen-reader-only labels in the conversation made
  it page-long).
- Checked by hand by the project owner: the dock's drag preview is not drawn over Tantra (the web
  view is above it), but it shows on the group's tab bar, and dropping works. Acceptable for now;
  if needed, Tantra can hide while a tab is dragged.

Not checked yet: floating Tantra, a second display, the web build (unchanged: it keeps Tantra
beside the editor), and a screen reader.

## After the trial

- **Layout (desktop Editing, Learning and Review workspaces).** Tantra's group (Tantra in front of
  Properties, Essential Graphics and Text) runs the window's full height on the right, at the width
  the Properties group had (28 %). Source, Program and the Project / Tools / Timeline / Meters row
  sit to its left, so the Timeline row is about 72 % of the window wide. The web build keeps its
  layout. Someone upgrading keeps the layout the app last closed with until Window ▸ Workspaces ▸
  Reset to Saved Layout.
- **Panel design.** Like a chat side panel: a slim header (name, status, icon buttons for voice
  settings and History), plain replies and boxed messages, and one rounded message box with the
  autonomy mode as a menu under the text (it opens upwards; arrows, Home, End, Enter and Escape
  work it), the mic and Send (Stop while Tantra works). The box is one line of text high and grows
  with what is typed.
- **Editor UI tests** (`cargo test -p kalantra-ui-egui`, 29 December 2026). On `main` most of
  them fail before checking anything: the Edit page's "↶ Undo" has a glyph the test fonts lack, and
  the harness panics on a missing glyph. Run locally with missing glyphs drawn as boxes, the
  integration tests failed the same way with and without this work (124 on `main`), except three
  Timeline tests that assumed the Timeline was nearly the window's width. Those now measure the
  Timeline itself: `sequence_ui::new_empty_sequence_fits_its_first_clip`,
  `timeline_gap_ui::clicking_a_clip_or_after_the_last_clip_drops_the_gap` and
  `timeline_ruler_menu_ui::mark_selection_in_the_ruler_menu_marks_the_selected_clips`.

## Not affected

Tantra's loop, tools, evals, the gateway and backend-ts, the media engine, and the adapter's commands. Only where and how the panel is drawn changes.
