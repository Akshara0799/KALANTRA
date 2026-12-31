# Golden workflows A–E

The five end-to-end workflows from Work Division section 6, as Tantra executes them. Migrated from the draft `tantra/specs/workflows-golden-plans.md` and updated to the v0.1 contracts (frames, tool names, one transaction per plan). These are the reference plans for planner tests and the demo script. Matching eval scenarios are noted.

Every turn follows the same pipeline:

```
request + ProjectSnapshot
 1 context      build a compact view with short handles (C1, T1, A1); fence untrusted text
 2 understand   intents, mentioned targets, single vs multi-step            (LLM)
 3 resolve      map "this", "it", "the intro" to IDs, or ask one question  (code)
 4 plan         ordered steps with tool + LLM-facing arguments              (LLM)
 5 validate     schema, handles -> IDs, seconds -> frames, preconditions     (code)
 6 decide       mode x action class x safeguards: allow / ask / refuse       (code)
 7 execute      one editor transaction; media jobs with idempotency keys     (code)
 8 verify       each step's verify + global invariants; commit or roll back  (code)
 9 report       from the action ledger only                                  (LLM)
10 remember     conversation focus, ledger
```

---

## A. Editing command

> "Remove the first five seconds from the selected clip." (`seed-001`)

1. **Resolve:** selection = `clip_01` (20.0 s = 600 frames at 30 fps). Nothing selected -> ask which clip (`seed-009`). Two selected -> ask which (`seed-010`). Clip 5 s or shorter -> ask (`seed-024`).
2. **Plan:** `timeline.trim_clip { clip: C1, trimStartSec: 5 }`.
3. **Validate:** 5 s -> 150 frames; compiles to `clip.trim { clipId: clip_01, trimStartFrames: 150 }`. Track not locked.
4. **Decide:** reversible edit; autopilot runs it, copilot shows the plan and waits (`seed-020`), assistant only suggests (`seed-019`).
5. **Execute + verify:** duration 600 -> 450 frames, source in-point +150, every other clip unchanged. Commit.
6. **Report:** "Trimmed 5.0 s from the start of Opening shot; it's now 15.0 s." One Ctrl+Z undoes it.

## B. Image generation

> "Create an image showing a futuristic city at night." (`seed-005`, `seed-006`)

1. **Understand:** `image_generation`. Tool `media.generate_image` must be in `capabilities.tools`.
2. **Plan:** `media.generate_image { prompt: "...futuristic city skyline at night...", aspectRatio: "16:9" }`; aspect ratio from the sequence size.
3. **Decide:** paid generation; autopilot runs if the estimate is under the cost limit, copilot asks.
4. **Execute:** submit job with idempotency key `planId:stepId`; follow events.
5. **Verify:** job `succeeded` and the new asset is in the snapshot with `origin: generated` and provenance.
6. **Report:** it's in the media bin. Not placed on the timeline unless asked (`seed-006` asks: then `timeline.add_asset` runs in the same plan).

## C. Music generation + follow-up

> "Generate emotional background music for this video." then "Make it slower." (`seed-007`, `seed-014`)

1. **Context:** sequence duration 42.0 s -> `durationSec: 42`.
2. **Plan:** `media.generate_music { prompt, durationSec: 42, mood: "emotional", instrumentalOnly: true }`.
3. **Verify:** new audio asset, duration within ±0.5 s of 42 s. Focus memory now holds that asset.
4. **Follow-up:** "it" resolves through focus memory to the generated track. Plan `media.generate_music { ..., mood: "emotional", tempoBpm: lower, basedOnAsset: A1 }`. If the track is also on the timeline and "slower" could mean playback speed, ask which is meant.

## D. Audio cleanup

> "Remove the background noise from this voice recording." (`seed-008`, `seed-022`)

1. **Resolve:** selected clip -> its asset (`asset_vo_01`), which must have audio.
2. **Route:** dedicated tool only (`media.cleanup_audio`), never the language model or a generator (routing guardrails).
3. **Plan:** `media.cleanup_audio { asset: A1, operations: ["noise_reduction", "speech_enhancement"], strength: "medium" }`.
4. **Verify:** new asset with `origin: processed` and `derivedFromAssetId: asset_vo_01`; the original is unchanged.
5. **Report:** offer to swap the cleaned version into the timeline (a separate, approvable step), rather than doing it silently.

## E. Complete editing workflow

> "Create a short promotional video using the available clips, suitable music, captions and a professional ending." (`seed-029`)

1. **Inspect:** assets, tracks, tools. Anything requested but unavailable (e.g. captions before caption tools exist) is stated up front, not faked.
2. **Plan (one transaction, at most 10 steps):**
   - place the clips on V1 in a sensible order (`timeline.add_asset` ×N);
   - generate music for the assembled length (`media.generate_music`), place it on A1 (`timeline.add_asset`), lower it under speech (`timeline.set_clip_volume`);
   - fade the last clip out (`timeline.apply_transition { edge: "out", type: "fade_out" }`).
3. **Decide:** copilot shows the whole plan with cost and time estimates; autopilot runs it unless a safeguard triggers.
4. **Execute + verify each step.** On a failure: retry once if retryable; otherwise re-plan once; otherwise roll back the edits, keep any generated assets, and report (`seed-030`).
5. **Report:** what was done, what was not and why, what to polish by hand. The project stays fully editable.
