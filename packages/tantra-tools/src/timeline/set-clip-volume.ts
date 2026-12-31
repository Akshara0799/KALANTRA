import { z } from "zod";
import { defineTool, type ClipId } from "@kalantra/tantra-contracts";
import { check, clipIn, clipName, ref, requireEditableClip, verdict } from "../common";

const input = z.object({
  clip: ref("the clip"),
  volumePercent: z.number().min(0).max(200).describe("100 = original level, 50 = half, 200 = double."),
  muted: z.boolean().optional(),
});

export const setClipVolume = defineTool({
  name: "timeline.set_clip_volume",
  version: "1.0.0",
  owner: "editor",
  category: "audio.edit",
  summary: "Set a clip's volume (and optionally mute or unmute it).",
  whenToUse: "'Lower the music to 25%', 'make it louder', 'mute the voice-over'.",
  whenNotToUse: "Noise removal or clarity: media.cleanup_audio.",
  actionClass: "reversible_edit",
  input,
  refs: { clip: "clip" },
  preconditions: (i, { snapshot }) => requireEditableClip(snapshot, i.clip).issues,
  binding: {
    kind: "editor",
    compile: (i) => [
      {
        type: "clip.set_volume",
        clipId: i.clip as ClipId,
        volumePercent: i.volumePercent,
        ...(i.muted !== undefined ? { muted: i.muted } : {}),
      },
    ],
  },
  describeEffect(i, { snapshot }) {
    const clip = clipIn(snapshot, i.clip);
    const from = clip ? ` (${clip.volumePercent}% -> ${i.volumePercent}%)` : "";
    const mute = i.muted === undefined ? "" : i.muted ? ", muted" : ", unmuted";
    return `Set ${clip ? clipName(clip) : i.clip} volume to ${i.volumePercent}%${from}${mute}.`;
  },
  verify({ input: i, after }) {
    const a = clipIn(after, i.clip);
    const checks = [check("volume", a?.volumePercent === i.volumePercent, i.volumePercent, a?.volumePercent)];
    if (i.muted !== undefined) checks.push(check("muted", a?.muted === i.muted, i.muted, a?.muted));
    return verdict(checks);
  },
  examples: [{ request: "Lower the background music to 25%.", input: { clip: "C4", volumePercent: 25 } }],
});
