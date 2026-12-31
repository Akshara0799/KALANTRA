/**
 * Media for Tantra's panel. With a gateway that runs real media jobs (App.tsx,
 * GatewayMedia), a finished job's file is downloaded from the gateway and imported
 * into Kalantra's bin (`importFromGateway`). Otherwise, and for the kinds the
 * gateway cannot run yet, the simulated job service (tantra-media-sim) makes the
 * jobs and each asset becomes a placeholder file, so it can be placed on the
 * timeline like any media: a silent WAV for sound, a PNG that shows the prompt for
 * images, black video for video. The panel says which media is simulated.
 */
import type { Asset } from "@kalantra/tantra-contracts";
import { binItems, type KProjectInspect } from "@kalantra/tantra-editor-kalantra";

interface KalantraPage {
  kalantra?: {
    execute(command: string, params?: unknown): Promise<unknown>;
    importFiles(files: File[]): Promise<{ errors?: unknown[] }>;
  };
}
const page = globalThis as KalantraPage;

const seconds = (asset: Asset) =>
  asset.duration ? (asset.duration.value * asset.duration.rate.den) / asset.duration.rate.num : 5;

function silentWav(lengthSeconds: number): Blob {
  const rate = 8000;
  const n = Math.max(1, Math.round(lengthSeconds * rate));
  const buffer = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buffer);
  const text = (offset: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, n * 2, true);
  return new Blob([buffer], { type: "audio/wav" });
}

async function placeholderImage(asset: Asset): Promise<Blob> {
  const width = asset.video?.width ?? 1280;
  const height = asset.video?.height ?? 720;
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d")!;
  const gradient = g.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#161921");
  gradient.addColorStop(1, "#2e7d9b");
  g.fillStyle = gradient;
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#ecc46b";
  g.font = `${Math.round(height / 18)}px system-ui, sans-serif`;
  g.fillText("Generated (simulated)", width * 0.06, height * 0.15);
  g.fillStyle = "#e6e8ee";
  g.font = `${Math.round(height / 26)}px system-ui, sans-serif`;
  const prompt = asset.provenance?.prompt ?? asset.name;
  const words = prompt.split(/\s+/);
  let line = "";
  let y = height * 0.3;
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (g.measureText(next).width > width * 0.88) {
      g.fillText(line, width * 0.06, y);
      y += height / 18;
      line = word;
    } else line = next;
  }
  if (line) g.fillText(line, width * 0.06, y);
  return canvas.convertToBlob({ type: "image/png" });
}

async function binIds(): Promise<Set<number>> {
  const p = (await page.kalantra!.execute("project.inspect", {})) as KProjectInspect;
  return new Set(binItems(p.root).map((i) => i.item));
}

/** Puts a placeholder file for `asset` into the bin; resolves with the new item id. */
export async function importPlaceholder(asset: Asset): Promise<number> {
  if (!page.kalantra) throw new Error("Kalantra is not running");
  const before = await binIds();
  if (asset.mediaType === "video") {
    await page.kalantra.execute("file.newBlackVideo", { seconds: seconds(asset) });
  } else {
    const blob = asset.mediaType === "audio" ? silentWav(seconds(asset)) : await placeholderImage(asset);
    const ext = asset.mediaType === "audio" ? "wav" : "png";
    const safe = asset.name.replace(/[^\w.-]+/g, "_").slice(0, 60) || "generated";
    const result = await page.kalantra.importFiles([new File([blob], `${safe}.${ext}`, { type: blob.type })]);
    if (result.errors && result.errors.length > 0)
      throw new Error(`import failed: ${JSON.stringify(result.errors)}`);
  }
  const added = [...(await binIds())].filter((i) => !before.has(i));
  if (added.length !== 1) throw new Error(`expected one new bin item, got ${added.length}`);
  return added[0]!;
}

const EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
};

/** Downloads a job's file from the gateway and imports it into the bin; resolves with the new item id. */
export async function importFromGateway(
  asset: Asset,
  url: string,
  headers: Record<string, string> = {},
): Promise<number> {
  if (!page.kalantra) throw new Error("Kalantra is not running");
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`could not download ${asset.name}: HTTP ${response.status}`);
  const blob = await response.blob();
  const type = blob.type.split(";")[0] ?? "";
  const ext = EXTENSION[type] ?? asset.name.split(".").pop() ?? "bin";
  const safe =
    asset.name
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^\w.-]+/g, "_")
      .slice(0, 60) || "generated";
  const before = await binIds();
  const result = await page.kalantra.importFiles([new File([blob], `${safe}.${ext}`, { type })]);
  if (result.errors && result.errors.length > 0)
    throw new Error(`import failed: ${JSON.stringify(result.errors)}`);
  const added = [...(await binIds())].filter((i) => !before.has(i));
  if (added.length !== 1) throw new Error(`expected one new bin item, got ${added.length}`);
  return added[0]!;
}

/** Offered only with real media jobs (App.tsx): each clip is costly. */
export const VIDEO_TOOL = "media.generate_video";

export const MEDIA_TOOLS = [
  "media.generate_image",
  "media.generate_music",
  "media.cleanup_audio",
  "speech.transcribe",
] as const;
