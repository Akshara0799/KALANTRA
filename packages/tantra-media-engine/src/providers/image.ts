import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { tantraError, type MediaJobRequest } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, type ResolvedEngineContext } from "../types";

export interface GeneratedImageOutput {
  filePath: string;
  width: number;
  height: number;
  provider: string;
  model: string;
}

const ASPECT_DIMS: Record<string, [number, number]> = {
  "16:9": [1920, 1080],
  "9:16": [1080, 1920],
  "1:1": [1080, 1080],
  "4:3": [1440, 1080],
  "21:9": [2520, 1080],
};

const OPENAI_SIZE: Record<string, string> = {
  "16:9": "1792x1024",
  "9:16": "1024x1792",
  "1:1": "1024x1024",
  "4:3": "1792x1024",
  "21:9": "1792x1024",
};

const FAL_SIZE: Record<string, string> = {
  "16:9": "landscape_16_9",
  "9:16": "portrait_9_16",
  "1:1": "square_hd",
  "4:3": "landscape_4_3",
  "21:9": "landscape_16_9",
};

export async function generateImages(
  request: Extract<MediaJobRequest, { kind: "image.generate" }>,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedImageOutput[]> {
  const { aspectRatio, count, prompt, style, referenceAssetId } = request.params;
  const fullPrompt = style ? `${prompt}. Style: ${style}` : prompt;
  const [width, height] = ASPECT_DIMS[aspectRatio] ?? [1920, 1080];

  // fal.ai when chosen, or when it is the only image key (reference images too: Google edits them).
  const useFal =
    (ctx.imageProvider === "fal" && !!ctx.keys.falApiKey) ||
    (!ctx.keys.openaiApiKey && !ctx.keys.googleApiKey && !!ctx.keys.falApiKey);

  if (useFal && ctx.keys.falApiKey) {
    return generateWithFal(
      fullPrompt,
      aspectRatio,
      count,
      width,
      height,
      ctx,
      jobId,
      signal,
      referenceAssetId,
    );
  }

  const useGoogle =
    (ctx.imageProvider === "google" && ctx.keys.googleApiKey) ||
    (!ctx.keys.openaiApiKey && !!ctx.keys.googleApiKey);

  if (useGoogle && ctx.keys.googleApiKey) {
    return generateWithGoogle(
      fullPrompt,
      aspectRatio,
      count,
      width,
      height,
      ctx,
      jobId,
      signal,
      referenceAssetId,
    );
  }
  if (ctx.keys.openaiApiKey) {
    return generateWithOpenAI(fullPrompt, aspectRatio, count, width, height, ctx, jobId, signal);
  }

  throw new PortError(
    tantraError(
      "TOOL_UNAVAILABLE",
      "No image generation API key configured (set FAL_KEY, OPENAI_API_KEY, or GOOGLE_GENERATIVE_AI_API_KEY).",
    ),
  );
}

async function generateWithFal(
  prompt: string,
  aspectRatio: string,
  count: number,
  width: number,
  height: number,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
  referenceAssetId?: string,
): Promise<GeneratedImageOutput[]> {
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  let refDataUri: string | undefined;
  if (referenceAssetId && ctx.resolveAssetPath) {
    const refPath = await ctx.resolveAssetPath(referenceAssetId);
    if (refPath) {
      const ext = extname(refPath).toLowerCase();
      const mimeType =
        ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
      const data = Buffer.from(await readFile(refPath)).toString("base64");
      refDataUri = `data:${mimeType};base64,${data}`;
    }
  }

  const outputs: GeneratedImageOutput[] = [];
  for (let i = 0; i < count; i++) {
    const endpoints = refDataUri
      ? [
          {
            model: "fal-ai/flux-pro/kontext",
            body: { prompt, image_url: refDataUri, aspect_ratio: aspectRatio, output_format: "png" },
          },
          {
            model: "fal-ai/flux/dev/image-to-image",
            body: {
              prompt,
              image_url: refDataUri,
              strength: 0.72,
              num_images: 1,
              output_format: "png",
            },
          },
        ]
      : [
          {
            model: "fal-ai/flux-pro/v1.1",
            body: {
              prompt,
              image_size: FAL_SIZE[aspectRatio] ?? "landscape_16_9",
              num_images: 1,
              output_format: "png",
            },
          },
          {
            model: "fal-ai/flux/dev",
            body: {
              prompt,
              image_size: FAL_SIZE[aspectRatio] ?? "landscape_16_9",
              num_images: 1,
              output_format: "png",
            },
          },
        ];

    let response: Response | undefined;
    let usedModel = endpoints[0]!.model;
    for (const ep of endpoints) {
      usedModel = ep.model;
      try {
        response = await ctx.fetchImpl(`https://fal.run/${ep.model}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Key ${ctx.keys.falApiKey}`,
          },
          body: JSON.stringify(ep.body),
          signal: combinedSignal,
        });
      } catch (error) {
        throw mapFetchError("fal.ai Images", error);
      }
      if (response.ok || (response.status !== 404 && response.status !== 422)) break;
    }

    if (!response!.ok) {
      throw mapHttpError("fal.ai Images", response!.status, await response!.text().catch(() => ""));
    }

    const json = (await response!.json()) as { images?: Array<{ url?: string }> };
    const imgUrl = json.images?.[0]?.url;
    if (!imgUrl) {
      throw new PortError(tantraError("JOB_FAILED", "fal.ai Images returned no image URL."));
    }

    let bytes: Uint8Array;
    if (imgUrl.startsWith("data:")) {
      const b64 = imgUrl.split(",")[1] ?? "";
      bytes = Buffer.from(b64, "base64");
    } else {
      const imgRes = await ctx.fetchImpl(imgUrl, { signal: combinedSignal });
      if (!imgRes.ok) throw mapHttpError("fal.ai Image Download", imgRes.status, "");
      bytes = new Uint8Array(await imgRes.arrayBuffer());
    }
    const filePath = join(ctx.outputDir, `${jobId}_${i + 1}.png`);
    await writeFile(filePath, bytes);
    outputs.push({ filePath, width, height, provider: "fal", model: usedModel });
  }
  return outputs;
}

async function generateWithOpenAI(
  prompt: string,
  aspectRatio: string,
  count: number,
  width: number,
  height: number,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedImageOutput[]> {
  const model = "gpt-image-2";
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  const outputs: GeneratedImageOutput[] = [];

  for (let i = 0; i < count; i++) {
    let response: Response;
    try {
      response = await ctx.fetchImpl("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ctx.keys.openaiApiKey}`,
        },
        body: JSON.stringify({
          model,
          prompt,
          n: 1,
          size: OPENAI_SIZE[aspectRatio] ?? "1792x1024",
        }),
        signal: combinedSignal,
      });
    } catch (error) {
      throw mapFetchError("OpenAI Images", error);
    }

    if (!response.ok) {
      throw mapHttpError("OpenAI Images", response.status, await response.text().catch(() => ""));
    }

    const json = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const item = json.data?.[0];
    if (!item) {
      throw new PortError(tantraError("JOB_FAILED", "OpenAI Images returned no image data."));
    }

    let bytes: Uint8Array;
    if (item.b64_json) {
      bytes = Buffer.from(item.b64_json, "base64");
    } else if (item.url) {
      const imgRes = await ctx.fetchImpl(item.url, { signal: combinedSignal });
      if (!imgRes.ok) throw mapHttpError("OpenAI Image Download", imgRes.status, "");
      bytes = new Uint8Array(await imgRes.arrayBuffer());
    } else {
      throw new PortError(tantraError("JOB_FAILED", "OpenAI Images response missing b64_json and url."));
    }
    const filePath = join(ctx.outputDir, `${jobId}_${i + 1}.png`);
    await writeFile(filePath, bytes);
    outputs.push({ filePath, width, height, provider: "openai", model });
  }
  return outputs;
}

async function generateWithGoogle(
  prompt: string,
  aspectRatio: string,
  count: number,
  width: number,
  height: number,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
  referenceAssetId?: string,
): Promise<GeneratedImageOutput[]> {
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  if (!referenceAssetId) {
    const predictUrl = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
    try {
      const predictRes = await ctx.fetchImpl(predictUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt }],
          parameters: { sampleCount: count, aspectRatio },
        }),
        signal: combinedSignal,
      });
      if (predictRes.ok) {
        const pJson = (await predictRes.json()) as { predictions?: Array<{ bytesBase64Encoded?: string }> };
        const preds = pJson.predictions ?? [];
        if (preds.length > 0 && preds[0]?.bytesBase64Encoded) {
          const outputs: GeneratedImageOutput[] = [];
          for (let i = 0; i < Math.min(count, preds.length); i++) {
            const b64 = preds[i]?.bytesBase64Encoded;
            if (!b64) continue;
            const filePath = join(ctx.outputDir, `${jobId}_${i + 1}.png`);
            await writeFile(filePath, Buffer.from(b64, "base64"));
            outputs.push({ filePath, width, height, provider: "google", model: "imagen-3.0-generate-002" });
          }
          if (outputs.length > 0) return outputs;
        }
      }
    } catch {
      // Fall through to Gemini native image generation.
    }
  }
  return generateWithGeminiContent(
    prompt,
    count,
    width,
    height,
    ctx,
    jobId,
    combinedSignal,
    referenceAssetId,
  );
}

async function generateWithGeminiContent(
  prompt: string,
  count: number,
  width: number,
  height: number,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
  referenceAssetId?: string,
): Promise<GeneratedImageOutput[]> {
  const models = ["gemini-2.5-flash-image", "gemini-3.1-flash-image", "gemini-3-pro-image"];
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [{ text: prompt }];
  if (referenceAssetId && ctx.resolveAssetPath) {
    const refPath = await ctx.resolveAssetPath(referenceAssetId);
    if (refPath) {
      const ext = extname(refPath).toLowerCase();
      const mimeType =
        ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
      const data = Buffer.from(await readFile(refPath)).toString("base64");
      parts.push({ inlineData: { mimeType, data } });
    }
  }
  const outputs: GeneratedImageOutput[] = [];
  for (let i = 0; i < count; i++) {
    let response: Response | undefined;
    let usedModel = models[0]!;
    for (const model of models) {
      usedModel = model;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
      try {
        response = await ctx.fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: { responseModalities: ["IMAGE"] },
          }),
          signal,
        });
      } catch (error) {
        throw mapFetchError("Google Gemini Image", error);
      }
      if (response.ok || (response.status !== 503 && response.status !== 429)) break;
    }
    let b64: string | undefined;
    if (response!.ok) {
      const json = (await response!.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ inlineData?: { data?: string } }> };
        }>;
      };
      b64 = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
    } else if (response!.status === 404 || response!.status === 500) {
      const predictUrl = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
      const predictRes = await ctx.fetchImpl(predictUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instances: [{ prompt }], parameters: { sampleCount: 1 } }),
        signal,
      });
      if (predictRes.ok) {
        const pJson = (await predictRes.json()) as { predictions?: Array<{ bytesBase64Encoded?: string }> };
        b64 = pJson.predictions?.[0]?.bytesBase64Encoded;
        usedModel = "imagen-3.0-generate-002";
      }
    }
    if (!b64 && !response!.ok) {
      throw mapHttpError("Google Gemini Image", response!.status, await response!.text().catch(() => ""));
    }
    if (!b64) {
      throw new PortError(tantraError("JOB_FAILED", "Google Gemini Image returned no image data."));
    }
    const filePath = join(ctx.outputDir, `${jobId}_${i + 1}.png`);
    await writeFile(filePath, Buffer.from(b64, "base64"));
    outputs.push({ filePath, width, height, provider: "google", model: usedModel });
  }
  return outputs;
}
