/** Shared helpers for media-job tools. */
import { findAsset, type Asset, type MediaJobStatus, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { blocking, check } from "../common";

/** Assets a finished job produced, as they appear in the project now. */
export function jobAssets(job: MediaJobStatus | undefined, after: ProjectSnapshot): Asset[] {
  return (job?.result?.assetIds ?? []).flatMap((id) => {
    const asset = findAsset(after, id);
    return asset ? [asset] : [];
  });
}

export function jobChecks(job: MediaJobStatus | undefined, after: ProjectSnapshot) {
  const ids = job?.result?.assetIds ?? [];
  const found = jobAssets(job, after);
  return [
    check("job succeeded", job?.state === "succeeded", "succeeded", job?.state ?? "no job"),
    check(
      "outputs registered in the project",
      ids.length > 0 && found.length === ids.length,
      `${ids.length} asset(s)`,
      `${found.length} found`,
    ),
  ];
}

export const assetSeconds = (asset: Asset) =>
  asset.duration ? asset.duration.value / (asset.duration.rate.num / asset.duration.rate.den) : 0;

/** Source asset for processing: must exist, be online, and carry audio. */
export function requireAudioSource(snapshot: ProjectSnapshot, assetId: string) {
  const asset = findAsset(snapshot, assetId);
  if (!asset) return [blocking("ASSET_NOT_FOUND", `Asset ${assetId} does not exist.`)];
  if (asset.status !== "online") return [blocking("ASSET_OFFLINE", `${asset.name} is ${asset.status}.`)];
  if (asset.mediaType === "image")
    return [blocking("NO_AUDIO", `${asset.name} is an image and has no audio.`)];
  return [];
}

/**
 * Estimated cost, for the plan preview and the cost safeguard. Rough public API
 * prices; the job service's own estimate is authoritative.
 */
export const ESTIMATED_COST_USD = {
  imagePerImage: 0.04,
  musicPer30s: 0.1,
  cleanup: 0.02,
  transcribe: 0.01,
  /** Short generated clips are priced per second: Gemini Omni 1.2 Flash at 720p (ENGINE_COST_USD). */
  videoPerSecond: 0.07,
};
