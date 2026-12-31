import { z } from "zod";
import { defineTool, type ClipId } from "@kalantra/tantra-contracts";
import { check, clipIn, clipName, ref, requireEditableClip, verdict } from "../common";

const input = z.object({
  clips: z.array(ref("a clip to delete")).min(1),
  ripple: z.boolean().default(false).describe("true = close the gaps by moving later clips left."),
});

export const deleteClips = defineTool({
  name: "timeline.delete_clips",
  version: "1.0.0",
  owner: "editor",
  category: "timeline.edit",
  summary: "Remove whole clips from the timeline (the media stays in the bin).",
  whenToUse: "'Delete the intro', 'remove clips 1 to 3', 'drop that section' after splitting it out.",
  whenNotToUse: "Shortening a clip: timeline.trim_clip.",
  actionClass: "destructive_edit",
  input,
  refs: { clips: "clips" },
  preconditions(i, { snapshot }) {
    return i.clips.flatMap((id) => requireEditableClip(snapshot, id).issues);
  },
  binding: {
    kind: "editor",
    compile: (i) => [{ type: "clip.delete", clipIds: i.clips as ClipId[], ripple: i.ripple }],
  },
  describeEffect(i, { snapshot }) {
    const names = i.clips.map((id) => {
      const clip = clipIn(snapshot, id);
      return clip ? clipName(clip) : id;
    });
    return `Delete ${names.join(", ")}${i.ripple ? " and close the gap" : ""}.`;
  },
  verify({ input: i, after }) {
    return verdict(
      i.clips.map((id) =>
        check(`${id} removed`, !clipIn(after, id), "absent", clipIn(after, id) ? "present" : "absent"),
      ),
    );
  },
  examples: [{ request: "Delete the intro and close the gap.", input: { clips: ["C1"], ripple: true } }],
});
