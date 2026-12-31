/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react";
import {
  framesToSeconds,
  secondsToFrames,
  type Asset,
  type ClipId,
  type EditorCommand,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
  type TrackId,
  type VoiceStatus,
} from "@kalantra/tantra-contracts";
import { TantraSession, createMemoryTelemetry, type MediaToolsPort } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { HttpMediaTools } from "@kalantra/tantra-media-client";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { MEDIA_TOOLS, PHASE1_TOOLS, createToolRegistry } from "@kalantra/tantra-tools";
import { TantraPanel } from "@kalantra/tantra-ui";
import { createVoiceController, fetchVoiceStatus } from "@kalantra/tantra-voice";

const GATEWAY_URL = import.meta.env.VITE_TANTRA_GATEWAY_URL ?? "/gw";
const WORKBENCH_API = import.meta.env.VITE_MEDIA_WORKBENCH_URL ?? "http://localhost:8790";

type WorkbenchAsset = Asset & { fileUrl?: string | null; hasLocalFile?: boolean };
type StudioTab = "image" | "video" | "music" | "tts" | "audiolab" | "speech";

interface AudioAnalysis {
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  silences: Array<{ startSec: number; endSec: number; durationSec: number }>;
}

function createLiveMediaBridge(sim: EditorSim, projectId: string): MediaToolsPort {
  const client = new HttpMediaTools({ baseUrl: WORKBENCH_API, projectId });
  const syncAssets = async (assetIds: string[]) => {
    const res = await fetch(`${WORKBENCH_API}/api/status`);
    if (!res.ok) return;
    const data = (await res.json()) as { assets: WorkbenchAsset[] };
    for (const id of assetIds) {
      const found = data.assets.find((a) => a.id === id);
      if (found) {
        const { fileUrl: _f, hasLocalFile: _h, ...asset } = found;
        sim.registerAsset(asset);
      }
    }
  };
  return {
    submit: (req) => client.submit(req),
    get: async (jobId) => {
      const st = await client.get(jobId);
      if (st.state === "succeeded" && st.result?.assetIds.length) {
        await syncAssets(st.result.assetIds);
      }
      return st;
    },
    cancel: (jobId) => client.cancel(jobId),
    subscribe: (listener) =>
      client.subscribe((event) => {
        if (event.status.state === "succeeded" && event.status.result?.assetIds.length) {
          void syncAssets(event.status.result.assetIds).then(() => listener(event));
          return;
        }
        listener(event);
      }),
  };
}

function PromptRefiner(props: {
  prompt: string;
  kind: "image" | "video" | "music";
  hasReference?: boolean;
  onApply: (refined: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refined, setRefined] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refine = async () => {
    if (!props.prompt.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`${WORKBENCH_API}/api/refine-prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: props.prompt,
          kind: props.kind,
          hasReference: Boolean(props.hasReference),
        }),
      });
      const data = (await res.json()) as { refinedPrompt?: string; error?: { message?: string } };
      if (!res.ok || !data.refinedPrompt) {
        setErr(data.error?.message ?? "Could not refine prompt.");
      } else {
        setRefined(data.refinedPrompt);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void refine()}
          disabled={busy || props.prompt.trim().length < 2}
          className="rounded border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
        >
          {busy ? "Refining..." : "Refine Prompt with AI"}
        </button>
        <span className="text-[10px] text-[var(--tantra-muted)]">
          Optional: turn your rough idea into a detailed prompt
        </span>
      </div>
      {err && <div className="text-[11px] text-red-400">{err}</div>}
      {refined !== null && (
        <div className="space-y-1.5 rounded border border-amber-500/40 bg-black/40 p-2">
          <div className="text-[10px] font-medium text-amber-300">
            AI Refined Prompt (review or edit, then click Use):
          </div>
          <textarea
            rows={3}
            value={refined}
            onChange={(e) => setRefined(e.target.value)}
            className="w-full rounded border border-[var(--tantra-border)] bg-black/40 p-1.5 text-[11px]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                props.onApply(refined);
                setRefined(null);
              }}
              className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-amber-400"
            >
              Use Refined Prompt
            </button>
            <button
              type="button"
              onClick={() => setRefined(null)}
              className="rounded border border-[var(--tantra-border)] px-2.5 py-1 text-[11px] text-[var(--tantra-muted)] hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SuggestionChips(props: { items: string[]; onPick: (val: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1 pt-1">
      {props.items.map((item) => (
        <button
          key={item}
          type="button"
          onClick={() => props.onPick(item)}
          className="rounded-full border border-[var(--tantra-border)] bg-white/5 px-2 py-0.5 text-[10px] text-[var(--tantra-muted)] hover:border-indigo-500/60 hover:text-[var(--tantra-text)]"
        >
          {item}
        </button>
      ))}
    </div>
  );
}

function emptyProjectSnapshot(): ProjectSnapshot {
  return {
    schemaVersion: "0.1.0",
    capturedAt: new Date().toISOString(),
    revision: 0,
    project: { id: "proj_person3" as ProjectSnapshot["project"]["id"], name: "Kalantra Studio" },
    sequence: {
      id: "seq_main" as ProjectSnapshot["sequence"]["id"],
      name: "Main Sequence",
      rate: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      sampleRate: 48_000,
      durationFrames: 0,
      tracks: [
        {
          id: "V1" as TrackId,
          name: "V1",
          kind: "video",
          index: 0,
          locked: false,
          muted: false,
          hidden: false,
          clips: [],
        },
        {
          id: "A1" as TrackId,
          name: "A1",
          kind: "audio",
          index: 1,
          locked: false,
          muted: false,
          hidden: false,
          clips: [],
        },
      ],
    },
    assets: [],
    selection: { clipIds: [], trackIds: [], assetIds: [], inOut: null },
    playheadFrame: 0,
    capabilities: { tools: [...PHASE1_TOOLS, ...MEDIA_TOOLS].map((t) => t.name) },
    recentActions: [],
  };
}

export function App() {
  const [world] = useState(() => {
    const initial = emptyProjectSnapshot();
    const sim = new EditorSim({ initial });
    const media = createLiveMediaBridge(sim, initial.project.id);
    const model = new HttpModelClient({ baseUrl: GATEWAY_URL });
    const session = new TantraSession({
      editor: sim,
      model,
      media,
      registry: createToolRegistry(),
      mode: "copilot",
      projectId: initial.project.id,
      telemetry: createMemoryTelemetry(),
    });
    return { sim, media, session };
  });

  const [snapshot, setSnapshot] = useState<ProjectSnapshot | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [fileUrls, setFileUrls] = useState<Record<string, string>>({});
  const [localAssets, setLocalAssets] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<StudioTab>("image");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [gatewayOk, setGatewayOk] = useState<boolean | null>(null);
  const [workbenchOk, setWorkbenchOk] = useState<boolean | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | null>(null);

  // Studio form states
  const [imgPrompt, setImgPrompt] = useState("A futuristic neon city skyline at night, cinematic");
  const [imgAspect, setImgAspect] = useState<"16:9" | "9:16" | "1:1" | "4:3" | "21:9">("16:9");
  const [imgStyle, setImgStyle] = useState("");
  const [imgRef, setImgRef] = useState("");

  const [vidPrompt, setVidPrompt] = useState("A cinematic drone shot over a neon city at night");
  const [vidAspect, setVidAspect] = useState<"16:9" | "9:16">("16:9");
  const [vidDur, setVidDur] = useState(5);
  const [vidRef, setVidRef] = useState("");
  const [vidExtend, setVidExtend] = useState(true);
  const [vidAudio, setVidAudio] = useState("");

  const [musPrompt, setMusPrompt] = useState("Warm emotional piano with soft ambient strings");
  const [musDur, setMusDur] = useState(12);
  const [musMood, setMusMood] = useState("emotional");
  const [musGenre, setMusGenre] = useState("cinematic");
  const [musBpm, setMusBpm] = useState("90");
  const [musInst, setMusInst] = useState(true);
  const [musBase, setMusBase] = useState("");

  const [ttsText, setTtsText] = useState("Welcome to Kalantra, your AI-powered video studio.");
  const [ttsProvider, setTtsProvider] = useState<"kelados" | "openai">("kelados");
  const [ttsVoice, setTtsVoice] = useState("af_heart");
  const [ttsStyle, setTtsStyle] = useState("warm and professional");

  const [labAsset, setLabAsset] = useState("");
  const [labStrength, setLabStrength] = useState<"light" | "medium" | "strong">("medium");
  const [labPitch, setLabPitch] = useState(0);
  const [labSpeed, setLabSpeed] = useState(1);
  const [labFormat, setLabFormat] = useState<"wav" | "mp3" | "flac">("wav");
  const [labSep, setLabSep] = useState<"none" | "center_vocals" | "sides_instrumental">("none");
  const [analysis, setAnalysis] = useState<AudioAnalysis | null>(null);

  const [txAsset, setTxAsset] = useState("");
  const [txLang, setTxLang] = useState("");
  const [dragState, setDragState] = useState<{
    clipId: string;
    trackId: string;
    startX: number;
    origStartFrame: number;
  } | null>(null);
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [inOutSec, setInOutSec] = useState<{ inSec: number | null; outSec: number | null }>({
    inSec: null,
    outSec: null,
  });
  const [rulerDrag, setRulerDrag] = useState<{ anchorSec: number; moved: boolean } | null>(null);
  const timelineVideoRef = useRef<HTMLVideoElement | null>(null);
  const timelineAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = () => void world.sim.getSnapshot().then((s) => active && setSnapshot(s));
    refresh();
    const unsub = world.sim.subscribe(() => refresh());

    void fetch(`${GATEWAY_URL}/health`)
      .then((r) => active && setGatewayOk(r.ok))
      .catch(() => active && setGatewayOk(false));
    void fetchVoiceStatus(GATEWAY_URL)
      .then((s) => active && setVoiceStatus(s ?? null))
      .catch(() => active && setVoiceStatus(null));
    void fetch(`${WORKBENCH_API}/api/status`)
      .then((r) => r.json())
      .then((d: { assets: WorkbenchAsset[] }) => {
        if (!active) return;
        setWorkbenchOk(true);
        const urls: Record<string, string> = {};
        const locals = new Set<string>();
        for (const a of d.assets) {
          if (a.hasLocalFile && a.fileUrl) {
            urls[a.id] = `${WORKBENCH_API}${a.fileUrl}`;
            locals.add(a.id);
          }
        }
        setFileUrls((prev) => ({ ...prev, ...urls }));
        setLocalAssets(locals);
      })
      .catch(() => active && setWorkbenchOk(false));

    return () => {
      active = false;
      unsub();
    };
  }, [world]);

  const voice = useMemo(() => {
    if (!voiceStatus) return undefined;
    return createVoiceController({ session: world.session, gatewayUrl: GATEWAY_URL, status: voiceStatus });
  }, [world, voiceStatus]);

  function registerLocalAsset(asset: Asset, fileUrl?: string) {
    world.sim.registerAsset(asset);
    setLocalAssets((prev) => new Set(prev).add(asset.id));
    if (fileUrl) setFileUrls((prev) => ({ ...prev, [asset.id]: `${WORKBENCH_API}${fileUrl}` }));
    setSelectedAssetId(asset.id);
  }

  async function runMediaJob(req: Omit<MediaJobRequest, "projectId" | "idempotencyKey">) {
    if (!snapshot) return;
    setBusy(true);
    setStatusMsg("Submitting job...");
    try {
      const submitted = await world.media.submit({
        ...req,
        projectId: snapshot.project.id,
        idempotencyKey: `ui-${crypto.randomUUID()}`,
      } as MediaJobRequest);
      let st: MediaJobStatus = submitted;
      while (st.state === "queued" || st.state === "running") {
        setStatusMsg(`Job ${st.jobId}: ${st.state}...`);
        await new Promise((r) => setTimeout(r, 800));
        st = await world.media.get(st.jobId);
      }
      if (st.state !== "succeeded") throw new Error(st.error?.message ?? st.state);
      const outId = st.result!.assetIds[0]!;
      setLocalAssets((prev) => new Set(prev).add(outId));
      setFileUrls((prev) => ({
        ...prev,
        [outId]: `${WORKBENCH_API}/api/files/${encodeURIComponent(outId)}`,
      }));
      setSelectedAssetId(outId);
      setStatusMsg(`Done (${st.result!.provenance.provider} / ${st.result!.provenance.model})`);
    } catch (err) {
      setStatusMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setStatusMsg("Uploading...");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${WORKBENCH_API}/api/upload`, { method: "POST", body: form });
      const data = (await res.json()) as {
        assetId: string;
        name: string;
        mediaType: "video" | "audio" | "image";
        fileUrl: string;
        error?: { message: string };
      };
      if (!res.ok) throw new Error(data.error?.message ?? "Upload failed");
      registerLocalAsset(
        {
          id: data.assetId as Asset["id"],
          name: data.name,
          mediaType: data.mediaType,
          origin: "imported",
          status: "online",
          derivedFromAssetId: null,
          duration: data.mediaType === "image" ? null : { value: 480_000, rate: { num: 48_000, den: 1 } },
          ...(data.mediaType === "image" ? {} : { audio: { sampleRate: 48_000, channels: 2 } }),
          tags: ["uploaded"],
        },
        data.fileUrl,
      );
      if (data.mediaType !== "image") {
        setLabAsset(data.assetId);
        setTxAsset(data.assetId);
      } else {
        setImgRef(data.assetId);
        setVidRef(data.assetId);
      }
      setStatusMsg(`Uploaded "${data.name}" (${data.assetId})`);
    } catch (err) {
      setStatusMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function postWorkbench(path: string, body: unknown, label: string) {
    setBusy(true);
    setStatusMsg(`${label}...`);
    try {
      const res = await fetch(`${WORKBENCH_API}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { asset?: Asset; fileUrl?: string; error?: { message: string } };
      if (!res.ok) throw new Error(data.error?.message ?? `${label} failed`);
      if (data.asset) registerLocalAsset(data.asset, data.fileUrl);
      setStatusMsg(`${label} complete!`);
      return data;
    } catch (err) {
      setStatusMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  function downloadSrt(asset: Asset) {
    const segs = asset.transcript?.segments ?? [];
    const fmt = (ms: number) => {
      const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
      const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
      const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
      const r = String(ms % 1000).padStart(3, "0");
      return `${h}:${m}:${s},${r}`;
    };
    const srt = segs
      .map((seg, i) => `${i + 1}\n${fmt(seg.startMs)} --> ${fmt(seg.endMs)}\n${seg.text}\n`)
      .join("\n");
    const blob = new Blob([srt], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${asset.name.replace(/\.[^.]+$/, "")}.srt`;
    a.click();
  }

  async function runEditorCmd(label: string, cmd: EditorCommand) {
    try {
      const tx = await world.sim.beginTransaction({ label, origin: "tantra" });
      const res = await world.sim.execute(tx.txId, cmd);
      if (res.status === "failed") {
        await world.sim.rollback(tx.txId);
        setStatusMsg(`Timeline error: ${res.error?.message ?? "Edit failed"}`);
        return;
      }
      await world.sim.commit(tx.txId);
      setStatusMsg(label);
    } catch (err) {
      setStatusMsg(`Timeline error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function insertAssetToTimeline(asset: Asset, overrideTrackId?: TrackId, overrideStartSec?: number) {
    if (!snapshot) return;
    const targetKind = asset.mediaType === "audio" ? "audio" : "video";
    const track = overrideTrackId
      ? snapshot.sequence.tracks.find((t) => t.id === overrideTrackId && !t.locked)
      : snapshot.sequence.tracks.find((t) => t.kind === targetKind && !t.locked);
    if (!track) {
      setStatusMsg(`No unlocked ${targetKind} track available.`);
      return;
    }
    const hasRange = inOutSec.inSec !== null && inOutSec.outSec !== null && inOutSec.outSec > inOutSec.inSec;
    const startFrame =
      overrideStartSec !== undefined
        ? secondsToFrames(Math.max(0, overrideStartSec), snapshot.sequence.rate)
        : hasRange
          ? secondsToFrames(inOutSec.inSec!, snapshot.sequence.rate)
          : snapshot.playheadFrame > 0
            ? snapshot.playheadFrame
            : track.clips.reduce((max, c) => Math.max(max, c.startFrame + c.durationFrames), 0);
    const rangeFrames =
      hasRange && overrideStartSec === undefined
        ? secondsToFrames(inOutSec.outSec! - inOutSec.inSec!, snapshot.sequence.rate)
        : undefined;
    const defaultFrames = secondsToFrames(5, snapshot.sequence.rate);
    await runEditorCmd(`Insert ${asset.name}`, {
      type: "clip.insert",
      assetId: asset.id,
      trackId: track.id as TrackId,
      startFrame,
      ...(rangeFrames
        ? { durationFrames: rangeFrames }
        : asset.mediaType === "image"
          ? { durationFrames: defaultFrames }
          : {}),
      sourceInFrame: 0,
      onOverlap: "insert",
    });
  }

  async function splitSelectedAtPlayhead() {
    if (!snapshot || snapshot.selection.clipIds.length !== 1) return;
    await runEditorCmd("Split clip at playhead", {
      type: "clip.split",
      clipId: snapshot.selection.clipIds[0] as ClipId,
      atFrame: snapshot.playheadFrame,
    });
  }

  async function deleteSelectedClips() {
    if (!snapshot || snapshot.selection.clipIds.length === 0) return;
    await runEditorCmd("Delete selected clip(s)", {
      type: "clip.delete",
      clipIds: snapshot.selection.clipIds as ClipId[],
      ripple: false,
    });
  }

  useEffect(() => {
    if (!isPlaying || !snapshot) return;
    const endFrames = Math.max(1, snapshot.sequence.durationFrames);
    const id = setInterval(() => {
      void world.sim.getSnapshot().then((s) => {
        const next = s.playheadFrame + 3; // 100ms at 30fps
        if (next >= endFrames) {
          world.sim.setPlayhead(0);
          setIsPlaying(false);
          timelineVideoRef.current?.pause();
          timelineAudioRef.current?.pause();
        } else {
          world.sim.setPlayhead(next);
        }
      });
    }, 100);
    return () => clearInterval(id);
  }, [isPlaying, snapshot, world]);

  function togglePlayPause() {
    if (!snapshot) return;
    if (isPlaying) {
      setIsPlaying(false);
      timelineVideoRef.current?.pause();
      timelineAudioRef.current?.pause();
    } else {
      setIsPlaying(true);
      void timelineVideoRef.current?.play().catch(() => undefined);
      void timelineAudioRef.current?.play().catch(() => undefined);
    }
  }

  function generateVideoForSelection() {
    if (!snapshot) return;
    let dur = 5;
    let refAssetId = "";
    let audioId = "";
    if (inOutSec.inSec !== null && inOutSec.outSec !== null && inOutSec.outSec > inOutSec.inSec) {
      dur = Math.min(15, Math.max(3, Math.round(inOutSec.outSec - inOutSec.inSec)));
    }
    if (snapshot.selection.clipIds.length > 0) {
      const selId = snapshot.selection.clipIds[0];
      const clip = snapshot.sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === selId);
      if (clip) {
        dur = Math.min(
          15,
          Math.max(3, Math.round(framesToSeconds(clip.durationFrames, snapshot.sequence.rate))),
        );
        if (clip.assetId) {
          const asset = snapshot.assets.find((a) => a.id === clip.assetId);
          if (asset?.mediaType === "audio") audioId = asset.id;
          else if (asset) refAssetId = asset.id;
        }
      }
    }
    setVidDur(dur);
    if (refAssetId) setVidRef(refAssetId);
    if (audioId) setVidAudio(audioId);
    setTab("video");
    setStatusMsg(
      `Ready to generate ${dur}s video for your selected portion — enter prompt & click Generate!`,
    );
  }

  const assets = snapshot?.assets ?? [];
  const imageAssets = assets.filter((a) => a.mediaType === "image" && localAssets.has(a.id));
  const videoRefAssets = assets.filter(
    (a) => (a.mediaType === "image" || a.mediaType === "video") && localAssets.has(a.id),
  );
  const audioAssets = assets.filter((a) => a.mediaType === "audio" && localAssets.has(a.id));
  const avAssets = assets.filter((a) => a.mediaType !== "image" && localAssets.has(a.id));
  const selectedAsset = assets.find((a) => a.id === selectedAssetId) ?? null;
  const selectedFileUrl =
    selectedAssetId &&
    (fileUrls[selectedAssetId] ?? `${WORKBENCH_API}/api/files/${encodeURIComponent(selectedAssetId)}`);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--tantra-bg)] text-[var(--tantra-text)]">
      <header className="flex items-center justify-between border-b border-[var(--tantra-border)] px-4 py-2 text-xs">
        <div className="flex items-center gap-3">
          <strong className="text-sm">Kalantra — Person 3 Media Studio + Tantra</strong>
          <span className={gatewayOk ? "text-emerald-400" : "text-rose-400"}>
            {gatewayOk ? "Gateway: connected (8787)" : "Gateway: offline"}
          </span>
          <span className={workbenchOk ? "text-emerald-400" : "text-rose-400"}>
            {workbenchOk ? "MediaEngine: connected (8790)" : "MediaEngine: offline"}
          </span>
        </div>
        <label className="cursor-pointer rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500">
          Upload Real File (.mp4 / .wav / .mp3 / .png)
          <input
            type="file"
            accept="audio/*,video/*,image/*"
            className="hidden"
            onChange={(e) => void handleUpload(e.target.files?.[0])}
          />
        </label>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1fr_450px]">
        {/* Left: Person 3 6-Tab Studio + Timeline + Media Bin + Preview */}
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto border-r border-[var(--tantra-border)] p-4">
          {/* 6 Studio Tabs */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["image", "1. Image (§4.1)"],
                ["video", "2. Video (§4.2)"],
                ["tts", "3. Voice/TTS (§4.3)"],
                ["music", "4. Music (§4.4)"],
                ["audiolab", "5. Audio Lab (§4.5)"],
                ["speech", "6. Speech/SRT (§4.6)"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  tab === id
                    ? "bg-indigo-600 text-white"
                    : "border border-[var(--tantra-border)] text-[var(--tantra-muted)] hover:bg-white/5"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Active Studio Card */}
          <div className="rounded-lg border border-[var(--tantra-border)] p-3 text-xs">
            <datalist id="img-styles">
              <option value="cinematic photorealistic" />
              <option value="cyberpunk neon" />
              <option value="anime / studio ghibli" />
              <option value="minimalist 3D render" />
              <option value="oil painting" />
              <option value="vintage 35mm film" />
            </datalist>
            <datalist id="tts-styles">
              <option value="warm and professional" />
              <option value="calm documentary narrator" />
              <option value="energetic promo" />
              <option value="suspenseful whisper" />
              <option value="cheerful conversational" />
            </datalist>
            <datalist id="mus-moods">
              <option value="emotional" />
              <option value="suspenseful" />
              <option value="energetic" />
              <option value="calm" />
              <option value="mysterious" />
              <option value="uplifting" />
              <option value="dark" />
            </datalist>
            <datalist id="mus-genres">
              <option value="cinematic" />
              <option value="ambient" />
              <option value="lo-fi hip hop" />
              <option value="electronic" />
              <option value="orchestral" />
              <option value="acoustic" />
              <option value="corporate promo" />
            </datalist>
            <datalist id="mus-bpms">
              <option value="70" />
              <option value="90" />
              <option value="110" />
              <option value="128" />
              <option value="140" />
            </datalist>
            <datalist id="tx-langs">
              <option value="en-US" />
              <option value="en-GB" />
              <option value="hi-IN" />
              <option value="es-ES" />
              <option value="fr-FR" />
            </datalist>

            {tab === "image" && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--tantra-muted)]">
                    Prompt (Image description or edit instruction)
                  </span>
                  <textarea
                    rows={2}
                    value={imgPrompt}
                    onChange={(e) => setImgPrompt(e.target.value)}
                    className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-2"
                    placeholder="Describe image or edit..."
                  />
                </label>
                <PromptRefiner
                  prompt={imgPrompt}
                  kind="image"
                  hasReference={Boolean(imgRef)}
                  onApply={setImgPrompt}
                />
                <SuggestionChips
                  items={[
                    "A misty mountain sunrise over pine forests, golden hour",
                    "Minimalist studio shot of sleek headphones on dark marble",
                    "Cozy rainy cafe window at night with warm bokeh lights",
                    "Change the background to a dramatic sunset beach",
                  ]}
                  onPick={setImgPrompt}
                />
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Aspect Ratio</span>
                    <select
                      value={imgAspect}
                      onChange={(e) => setImgAspect(e.target.value as typeof imgAspect)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      {["16:9", "9:16", "1:1", "4:3", "21:9"].map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Style (pick or type)</span>
                    <input
                      list="img-styles"
                      value={imgStyle}
                      onChange={(e) => setImgStyle(e.target.value)}
                      placeholder="e.g. cyberpunk"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips
                      items={["photorealistic", "cyberpunk neon", "anime", "3D render"]}
                      onPick={setImgStyle}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Reference Image</span>
                    <select
                      value={imgRef}
                      onChange={(e) => setImgRef(e.target.value)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="">None (text-to-image)</option>
                      {imageAssets.map((a) => (
                        <option key={a.id} value={a.id}>
                          Ref: {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  disabled={busy}
                  onClick={() =>
                    void runMediaJob({
                      kind: "image.generate",
                      params: {
                        prompt: imgPrompt,
                        aspectRatio: imgAspect,
                        count: 1,
                        ...(imgStyle ? { style: imgStyle } : {}),
                        ...(imgRef ? { referenceAssetId: imgRef as Asset["id"] } : {}),
                      },
                    })
                  }
                  className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                >
                  {busy ? "Working..." : imgRef ? "Generate Variation / Edit" : "Generate Image"}
                </button>
              </div>
            )}

            {tab === "video" &&
              (() => {
                const selectedVidRef = videoRefAssets.find((a) => a.id === vidRef);
                const isExtendingVideo = selectedVidRef?.mediaType === "video" && vidExtend;
                return (
                  <div className="space-y-2">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--tantra-muted)]">
                        {isExtendingVideo
                          ? "Carry-Over / Continuation Prompt (What should happen next?)"
                          : "Video Prompt (Scene, motion, or edit instruction)"}
                      </span>
                      <textarea
                        rows={2}
                        value={vidPrompt}
                        onChange={(e) => setVidPrompt(e.target.value)}
                        className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-2"
                        placeholder={
                          isExtendingVideo
                            ? "Describe what happens next in the carry-over clip (e.g. enters a tunnel, camera orbits)..."
                            : "Describe the video scene..."
                        }
                      />
                    </label>
                    <PromptRefiner
                      prompt={vidPrompt}
                      kind="video"
                      hasReference={Boolean(vidRef)}
                      onApply={setVidPrompt}
                    />
                    <SuggestionChips
                      items={
                        isExtendingVideo
                          ? [
                              "Smoothly continue the motion as the camera pushes forward",
                              "The subject turns toward the light in slow motion",
                              "Transition seamlessly into a dramatic sunset wide shot",
                              "Accelerate forward into a glowing neon city tunnel",
                            ]
                          : [
                              "Slow drone flyover of a glowing coastal city at dusk",
                              "Close-up of espresso pouring in slow motion, morning light",
                              "Camera smoothly orbits a sports car on a wet neon street",
                              "Ocean waves crashing on dark cliffs under a moody sky",
                            ]
                      }
                      onPick={setVidPrompt}
                    />
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--tantra-muted)]">Aspect Ratio</span>
                        <select
                          value={vidAspect}
                          onChange={(e) => setVidAspect(e.target.value as typeof vidAspect)}
                          className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                        >
                          <option value="16:9">16:9 (Landscape)</option>
                          <option value="9:16">9:16 (Vertical)</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--tantra-muted)]">
                          {isExtendingVideo ? "Carry-Over Duration (+5s / +10s)" : "Duration (3–15s)"}
                        </span>
                        <input
                          type="number"
                          min={3}
                          max={15}
                          value={vidDur}
                          onChange={(e) => setVidDur(Number(e.target.value))}
                          className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                        />
                        <SuggestionChips
                          items={["5", "8", "10", "15"]}
                          onPick={(v) => setVidDur(Number(v))}
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--tantra-muted)]">Reference Clip / Image</span>
                        <select
                          value={vidRef}
                          onChange={(e) => setVidRef(e.target.value)}
                          className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                        >
                          <option value="">None (Text-to-Video)</option>
                          {videoRefAssets.map((a) => (
                            <option key={a.id} value={a.id}>
                              Ref ({a.mediaType}): {a.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--tantra-muted)]">
                          {isExtendingVideo
                            ? "Sound / Music Track (applied to extended clip)"
                            : "Background Song"}
                        </span>
                        <select
                          value={vidAudio}
                          onChange={(e) => setVidAudio(e.target.value)}
                          className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                        >
                          <option value="">Native / No Song</option>
                          {audioAssets.map((a) => (
                            <option key={a.id} value={a.id}>
                              Song: {a.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {selectedVidRef?.mediaType === "video" && (
                      <label className="flex items-center gap-2 rounded border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] text-indigo-200">
                        <input
                          type="checkbox"
                          checked={vidExtend}
                          onChange={(e) => setVidExtend(e.target.checked)}
                        />
                        <span>
                          <strong>Extend / Continue Clip</strong> — extracts the last frame of{" "}
                          <em>{selectedVidRef.name}</em>, generates a{" "}
                          <strong>+{vidDur >= 8 ? 10 : 5}s</strong> carry-over
                          {vidAudio ? " with your selected sound track" : ""}, and stitches both into one
                          continuous video.
                        </span>
                      </label>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => {
                        void postWorkbench(
                          "/api/video",
                          {
                            prompt: vidPrompt,
                            aspectRatio: vidAspect,
                            durationSeconds: vidDur,
                            ...(vidRef ? { referenceAssetId: vidRef } : {}),
                            ...(vidAudio ? { audioAssetId: vidAudio } : {}),
                            ...(isExtendingVideo ? { extend: true } : {}),
                          },
                          isExtendingVideo
                            ? "Extending clip (seamless continuation)"
                            : vidAudio
                              ? "Generating Music Video"
                              : "Generating video (Gemini Omni 1.2)",
                        );
                      }}
                      className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                    >
                      {busy
                        ? "Working..."
                        : isExtendingVideo
                          ? `Extend Clip (+${vidDur >= 8 ? 10 : 5}s Seamless Continuation)`
                          : vidAudio
                            ? "Generate Music Video (with Song)"
                            : "Generate Video (Gemini Omni 1.2)"}
                    </button>
                  </div>
                );
              })()}

            {tab === "tts" && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--tantra-muted)]">Voice-over Script</span>
                  <textarea
                    rows={2}
                    value={ttsText}
                    onChange={(e) => setTtsText(e.target.value)}
                    className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-2"
                    placeholder="Text for AI voice-over..."
                  />
                </label>
                <SuggestionChips
                  items={[
                    "Welcome to Kalantra, where your ideas become cinema in seconds.",
                    "In this quick walkthrough, let's see how to edit faster with AI.",
                    "Some stories aren't just told—they're felt in every single frame.",
                    "Ready to take your content to the next level? Let's dive right in.",
                  ]}
                  onPick={setTtsText}
                />
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">TTS Provider</span>
                    <select
                      value={ttsProvider}
                      onChange={(e) => {
                        const next = e.target.value as "kelados" | "openai";
                        setTtsProvider(next);
                        setTtsVoice(next === "kelados" ? "af_heart" : "alloy");
                      }}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="kelados">Kelados (Free / Local)</option>
                      <option value="openai">OpenAI (tts-1)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Voice</span>
                    <select
                      value={ttsVoice}
                      onChange={(e) => setTtsVoice(e.target.value)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      {(ttsProvider === "kelados"
                        ? ["af_heart", "af_bella", "am_fenrir", "bf_emma", "bm_george"]
                        : ["alloy", "echo", "fable", "onyx", "nova", "shimmer"]
                      ).map((v) => (
                        <option key={v} value={v}>
                          Voice: {v}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">
                      Tone / Style (pick or type)
                    </span>
                    <input
                      list="tts-styles"
                      value={ttsStyle}
                      onChange={(e) => setTtsStyle(e.target.value)}
                      placeholder="e.g. calm, energetic"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips
                      items={["warm & calm", "energetic promo", "documentary", "suspenseful"]}
                      onPick={setTtsStyle}
                    />
                  </label>
                </div>
                <button
                  disabled={busy}
                  onClick={() =>
                    void postWorkbench(
                      "/api/tts",
                      { text: ttsText, voiceName: ttsVoice, style: ttsStyle, provider: ttsProvider },
                      `Generating AI voice-over (${ttsProvider})`,
                    )
                  }
                  className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                >
                  {busy
                    ? "Working..."
                    : `Generate Voice-over (${ttsProvider === "kelados" ? "Kelados" : "OpenAI"})`}
                </button>
              </div>
            )}

            {tab === "music" && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--tantra-muted)]">
                    Music Prompt (Instruments, feel, or change request)
                  </span>
                  <textarea
                    rows={2}
                    value={musPrompt}
                    onChange={(e) => setMusPrompt(e.target.value)}
                    className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-2"
                    placeholder="Music prompt (e.g. make it faster and more suspenseful)..."
                  />
                </label>
                <PromptRefiner prompt={musPrompt} kind="music" onApply={setMusPrompt} />
                <SuggestionChips
                  items={[
                    "Warm emotional piano with soft ambient strings",
                    "Upbeat lo-fi chill beat with gentle vinyl crackle",
                    "Tense pulsing synth bass building up for a trailer",
                    "Bright acoustic guitar and light percussion, hopeful feel",
                  ]}
                  onPick={setMusPrompt}
                />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Duration (5–300s)</span>
                    <input
                      type="number"
                      min={5}
                      max={300}
                      value={musDur}
                      onChange={(e) => setMusDur(Number(e.target.value))}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips items={["10", "15", "30", "60"]} onPick={(v) => setMusDur(Number(v))} />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Mood (pick or type)</span>
                    <input
                      list="mus-moods"
                      value={musMood}
                      onChange={(e) => setMusMood(e.target.value)}
                      placeholder="Mood"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips
                      items={["emotional", "suspenseful", "energetic", "calm"]}
                      onPick={setMusMood}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Genre (pick or type)</span>
                    <input
                      list="mus-genres"
                      value={musGenre}
                      onChange={(e) => setMusGenre(e.target.value)}
                      placeholder="Genre"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips
                      items={["cinematic", "ambient", "lo-fi", "orchestral"]}
                      onPick={setMusGenre}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Tempo BPM (40–220)</span>
                    <input
                      list="mus-bpms"
                      type="number"
                      min={40}
                      max={220}
                      value={musBpm}
                      onChange={(e) => setMusBpm(e.target.value)}
                      placeholder="BPM"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips items={["70", "90", "110", "128"]} onPick={setMusBpm} />
                  </label>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex items-center gap-1.5 pb-1.5">
                    <input type="checkbox" checked={musInst} onChange={(e) => setMusInst(e.target.checked)} />{" "}
                    Instrumental only
                  </label>
                  <label className="flex-1 space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">
                      Source Track (New vs. Modify/Vary)
                    </span>
                    <select
                      value={musBase}
                      onChange={(e) => setMusBase(e.target.value)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="">New track (fully generated)</option>
                      {audioAssets.map((a) => (
                        <option key={a.id} value={a.id}>
                          Vary / Modify: {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  disabled={busy}
                  onClick={() =>
                    void runMediaJob({
                      kind: "music.generate",
                      params: {
                        prompt: musPrompt,
                        durationMs: musDur * 1000,
                        instrumentalOnly: musInst,
                        ...(musMood ? { mood: musMood } : {}),
                        ...(musGenre ? { genre: musGenre } : {}),
                        ...(musBpm ? { tempoBpm: Number(musBpm) } : {}),
                        ...(musBase ? { basedOnAssetId: musBase as Asset["id"] } : {}),
                      },
                    })
                  }
                  className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                >
                  {busy
                    ? "Working..."
                    : musBase
                      ? "Modify / Vary Track (Lyria 3.5)"
                      : "Generate Music (Lyria 3.5)"}
                </button>
              </div>
            )}

            {tab === "audiolab" && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--tantra-muted)]">Target Audio / Video Asset</span>
                  <select
                    value={labAsset}
                    onChange={(e) => setLabAsset(e.target.value)}
                    className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                  >
                    <option value="">Select uploaded/generated audio or video...</option>
                    {avAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.id})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Cleanup Strength</span>
                    <select
                      value={labStrength}
                      onChange={(e) => setLabStrength(e.target.value as typeof labStrength)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="light">Light</option>
                      <option value="medium">Medium</option>
                      <option value="strong">Strong</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Pitch (semitones)</span>
                    <input
                      type="number"
                      min={-12}
                      max={12}
                      value={labPitch}
                      onChange={(e) => setLabPitch(Number(e.target.value))}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips items={["-4", "0", "+3", "+5"]} onPick={(v) => setLabPitch(Number(v))} />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Speed (0.5x–2.0x)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.5}
                      max={2}
                      value={labSpeed}
                      onChange={(e) => setLabSpeed(Number(e.target.value))}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips
                      items={["0.8", "1", "1.2", "1.5"]}
                      onPick={(v) => setLabSpeed(Number(v))}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">Output Format</span>
                    <select
                      value={labFormat}
                      onChange={(e) => setLabFormat(e.target.value as typeof labFormat)}
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="wav">WAV (Uncompressed)</option>
                      <option value="mp3">MP3 (Compressed)</option>
                      <option value="flac">FLAC (Lossless)</option>
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">DSP Separation</span>
                    <select
                      value={labSep}
                      onChange={(e) => setLabSep(e.target.value as typeof labSep)}
                      className="rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    >
                      <option value="none">None (Full Mix)</option>
                      <option value="center_vocals">Extract Center Vocals</option>
                      <option value="sides_instrumental">Extract Instrumental Sides</option>
                    </select>
                  </label>
                  <button
                    disabled={busy || !labAsset}
                    onClick={() =>
                      void runMediaJob({
                        kind: "audio.cleanup",
                        params: {
                          assetId: labAsset as Asset["id"],
                          operations: [
                            "noise_reduction",
                            "hum_removal",
                            "hiss_reduction",
                            "loudness_normalisation",
                          ],
                          strength: labStrength,
                        },
                      })
                    }
                    className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    Clean Audio
                  </button>
                  <button
                    disabled={busy || !labAsset}
                    onClick={() =>
                      void postWorkbench(
                        "/api/audio-transform",
                        {
                          assetId: labAsset,
                          pitchSemitones: labPitch,
                          speed: labSpeed,
                          format: labFormat,
                          separation: labSep,
                        },
                        "Transforming audio",
                      )
                    }
                    className="rounded bg-emerald-700 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    Transform / Convert
                  </button>
                  <button
                    disabled={busy || !labAsset}
                    onClick={() =>
                      void fetch(`${WORKBENCH_API}/api/audio-analyze`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ assetId: labAsset }),
                      })
                        .then((r) => r.json())
                        .then((d: AudioAnalysis) => setAnalysis(d))
                    }
                    className="rounded border border-[var(--tantra-border)] px-3 py-1.5 hover:bg-white/5 disabled:opacity-50"
                  >
                    Analyze Audio
                  </button>
                </div>
                {analysis && (
                  <div className="rounded bg-black/30 p-2 text-[11px]">
                    Duration: {analysis.durationSec.toFixed(2)}s · {analysis.sampleRate} Hz ·{" "}
                    {analysis.channels}ch ({analysis.codec}) · Mean: {analysis.meanVolumeDb ?? "?"} dB · Max:{" "}
                    {analysis.maxVolumeDb ?? "?"} dB · Silences: {analysis.silences.length}
                  </div>
                )}
              </div>
            )}

            {tab === "speech" && (
              <div className="space-y-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--tantra-muted)]">
                    Audio / Video Asset to Transcribe
                  </span>
                  <select
                    value={txAsset}
                    onChange={(e) => setTxAsset(e.target.value)}
                    className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                  >
                    <option value="">Select uploaded/generated audio or video...</option>
                    {avAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.id})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex items-end gap-2">
                  <label className="flex-1 space-y-1">
                    <span className="text-[11px] text-[var(--tantra-muted)]">
                      Language Hint (pick or type, optional)
                    </span>
                    <input
                      list="tx-langs"
                      value={txLang}
                      onChange={(e) => setTxLang(e.target.value)}
                      placeholder="auto-detect (or e.g. en-US)"
                      className="w-full rounded border border-[var(--tantra-border)] bg-black/30 p-1.5"
                    />
                    <SuggestionChips items={["en-US", "hi-IN", "es-ES", "fr-FR"]} onPick={setTxLang} />
                  </label>
                  <button
                    disabled={busy || !txAsset}
                    onClick={() =>
                      void runMediaJob({
                        kind: "speech.transcribe",
                        params: {
                          assetId: txAsset as Asset["id"],
                          ...(txLang ? { language: txLang } : {}),
                          wordTimestamps: false,
                          diarize: false,
                        },
                      })
                    }
                    className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    Transcribe (Whisper)
                  </button>
                </div>
              </div>
            )}

            {statusMsg && <div className="mt-2 text-emerald-400">{statusMsg}</div>}
          </div>

          {/* Interactive Video + Audio Timeline (Play/Pause, Ruler, In/Out Range, Drag, Insert, Split, Delete) */}
          {snapshot &&
            (() => {
              const PX_PER_SEC = 20;
              const totalSec = Math.max(
                30,
                Math.ceil(framesToSeconds(snapshot.sequence.durationFrames, snapshot.sequence.rate)) + 10,
              );
              const timelineWidth = totalSec * PX_PER_SEC;
              const playheadSec = framesToSeconds(snapshot.playheadFrame, snapshot.sequence.rate);
              const hasRange =
                inOutSec.inSec !== null && inOutSec.outSec !== null && inOutSec.outSec > inOutSec.inSec;
              const rangeLeft = hasRange ? inOutSec.inSec! * PX_PER_SEC : 0;
              const rangeWidth = hasRange ? (inOutSec.outSec! - inOutSec.inSec!) * PX_PER_SEC : 0;
              const activeV1Clip = snapshot.sequence.tracks
                .find((t) => t.kind === "video")
                ?.clips.find(
                  (c) =>
                    snapshot.playheadFrame >= c.startFrame &&
                    snapshot.playheadFrame < c.startFrame + c.durationFrames,
                );
              const activeA1Clip = snapshot.sequence.tracks
                .find((t) => t.kind === "audio")
                ?.clips.find(
                  (c) =>
                    snapshot.playheadFrame >= c.startFrame &&
                    snapshot.playheadFrame < c.startFrame + c.durationFrames,
                );
              const activeV1Asset = activeV1Clip?.assetId
                ? assets.find((a) => a.id === activeV1Clip.assetId)
                : undefined;
              const activeA1Asset = activeA1Clip?.assetId
                ? assets.find((a) => a.id === activeA1Clip.assetId)
                : undefined;
              const activeV1Url = activeV1Asset
                ? (fileUrls[activeV1Asset.id] ??
                  `${WORKBENCH_API}/api/files/${encodeURIComponent(activeV1Asset.id)}`)
                : null;
              const activeA1Url = activeA1Asset
                ? (fileUrls[activeA1Asset.id] ??
                  `${WORKBENCH_API}/api/files/${encodeURIComponent(activeA1Asset.id)}`)
                : null;
              return (
                <div className="rounded-lg border border-[var(--tantra-border)] p-3 text-xs">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={togglePlayPause}
                        className="rounded bg-indigo-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-indigo-500"
                      >
                        {isPlaying ? "⏸ Pause Timeline" : "▶ Play Timeline"}
                      </button>
                      <span className="text-[var(--tantra-muted)]">
                        {playheadSec.toFixed(1)}s /{" "}
                        {framesToSeconds(snapshot.sequence.durationFrames, snapshot.sequence.rate).toFixed(1)}
                        s
                        {hasRange && (
                          <strong className="ml-2 text-amber-300">
                            Range: {inOutSec.inSec!.toFixed(1)}s–{inOutSec.outSec!.toFixed(1)}s (
                            {(inOutSec.outSec! - inOutSec.inSec!).toFixed(1)}s)
                          </strong>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setInOutSec((r) => ({ ...r, inSec: playheadSec }))}
                        className="rounded border border-[var(--tantra-border)] px-2 py-0.5 text-[11px] hover:bg-white/5"
                      >
                        Set In [
                      </button>
                      <button
                        type="button"
                        onClick={() => setInOutSec((r) => ({ ...r, outSec: playheadSec }))}
                        className="rounded border border-[var(--tantra-border)] px-2 py-0.5 text-[11px] hover:bg-white/5"
                      >
                        Set Out ]
                      </button>
                      {(inOutSec.inSec !== null || inOutSec.outSec !== null) && (
                        <button
                          type="button"
                          onClick={() => setInOutSec({ inSec: null, outSec: null })}
                          className="rounded border border-[var(--tantra-border)] px-2 py-0.5 text-[11px] text-[var(--tantra-muted)] hover:bg-white/5"
                        >
                          Clear Range
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!hasRange && snapshot.selection.clipIds.length === 0}
                        onClick={generateVideoForSelection}
                        className="rounded border border-amber-500/50 bg-amber-950/40 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-900/60 disabled:opacity-40"
                      >
                        Generate Video for Selection
                      </button>
                      <button
                        type="button"
                        disabled={snapshot.selection.clipIds.length !== 1}
                        onClick={() => void splitSelectedAtPlayhead()}
                        className="rounded border border-[var(--tantra-border)] px-2 py-0.5 text-[11px] hover:bg-white/5 disabled:opacity-40"
                      >
                        Split at Playhead
                      </button>
                      <button
                        type="button"
                        disabled={snapshot.selection.clipIds.length === 0}
                        onClick={() => void deleteSelectedClips()}
                        className="rounded border border-rose-500/50 bg-rose-950/40 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-900/60 disabled:opacity-40"
                      >
                        Delete ({snapshot.selection.clipIds.length})
                      </button>
                    </div>
                  </div>
                  <div
                    className="relative space-y-1.5 overflow-x-auto pb-1"
                    onMouseMove={(e) => {
                      if (dragState) setDragOffsetPx(e.clientX - dragState.startX);
                    }}
                    onMouseUp={() => {
                      if (!dragState) return;
                      const deltaSec = dragOffsetPx / PX_PER_SEC;
                      const deltaFrames = secondsToFrames(deltaSec, snapshot.sequence.rate);
                      const toStartFrame = Math.max(0, dragState.origStartFrame + deltaFrames);
                      const moved = dragState;
                      setDragState(null);
                      setDragOffsetPx(0);
                      if (Math.abs(deltaFrames) > 0) {
                        void runEditorCmd("Move clip", {
                          type: "clip.move",
                          clipId: moved.clipId as ClipId,
                          toStartFrame,
                          toTrackId: moved.trackId as TrackId,
                          onOverlap: "insert",
                        });
                      }
                    }}
                    onMouseLeave={() => {
                      if (dragState) {
                        setDragState(null);
                        setDragOffsetPx(0);
                      }
                    }}
                  >
                    {/* Time Ruler Bar (Click to set playhead, OR click & drag to select a region!) */}
                    <div className="flex items-center gap-2">
                      <div className="w-12 shrink-0 text-[10px] text-[var(--tantra-muted)]">Time</div>
                      <div
                        role="slider"
                        aria-label="Timeline ruler"
                        aria-valuenow={playheadSec}
                        tabIndex={0}
                        onMouseDown={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const sec = Math.max(0, (e.clientX - rect.left) / PX_PER_SEC);
                          world.sim.setPlayhead(secondsToFrames(sec, snapshot.sequence.rate));
                          setRulerDrag({ anchorSec: sec, moved: false });
                        }}
                        onMouseMove={(e) => {
                          if (!rulerDrag) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          const sec = Math.max(0, (e.clientX - rect.left) / PX_PER_SEC);
                          if (Math.abs(sec - rulerDrag.anchorSec) > 0.2) {
                            setRulerDrag({ ...rulerDrag, moved: true });
                            setInOutSec({
                              inSec: Math.min(rulerDrag.anchorSec, sec),
                              outSec: Math.max(rulerDrag.anchorSec, sec),
                            });
                          }
                        }}
                        onMouseUp={() => setRulerDrag(null)}
                        onMouseLeave={() => setRulerDrag(null)}
                        style={{ width: timelineWidth, minWidth: timelineWidth }}
                        className="relative h-6 cursor-crosshair select-none border-b border-[var(--tantra-border)] bg-black/25"
                      >
                        {Array.from({ length: totalSec + 1 }, (_, s) => (
                          <div
                            key={s}
                            style={{ left: s * PX_PER_SEC }}
                            className="absolute top-0 bottom-0 border-l border-[var(--tantra-border)]"
                          >
                            <span className="ml-0.5 text-[9px] text-[var(--tantra-muted)]">{s}s</span>
                            {s < totalSec && (
                              <div
                                style={{ left: PX_PER_SEC / 2 }}
                                className="absolute bottom-0 h-2 border-l border-[var(--tantra-border)]/50"
                              />
                            )}
                          </div>
                        ))}
                        {/* Playhead Marker on Ruler */}
                        <div
                          style={{ left: playheadSec * PX_PER_SEC }}
                          className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-500"
                        />
                        {hasRange && (
                          <div
                            style={{ left: rangeLeft, width: rangeWidth }}
                            className="pointer-events-none absolute top-0 bottom-0 border-x border-amber-400 bg-amber-400/20"
                          />
                        )}
                      </div>
                    </div>

                    {snapshot.sequence.tracks.map((track) => (
                      <div key={track.id} className="flex items-center gap-2">
                        <div className="w-12 shrink-0 font-mono text-[11px] text-[var(--tantra-muted)]">
                          {track.name}
                          {track.locked ? " 🔒" : ""}
                        </div>
                        <div
                          className="relative h-9 rounded bg-black/35"
                          style={{ width: timelineWidth, minWidth: timelineWidth }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "copy";
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const assetId = e.dataTransfer.getData("text/kalantra-asset");
                            const asset = assets.find((a) => a.id === assetId);
                            if (!asset) return;
                            const rect = e.currentTarget.getBoundingClientRect();
                            const dropSec = Math.max(0, (e.clientX - rect.left) / PX_PER_SEC);
                            void insertAssetToTimeline(asset, track.id as TrackId, dropSec);
                          }}
                        >
                          {track.clips.map((clip) => {
                            const isSelected = snapshot.selection.clipIds.includes(clip.id);
                            const isDragging = dragState?.clipId === clip.id;
                            const leftPx =
                              framesToSeconds(clip.startFrame, snapshot.sequence.rate) * PX_PER_SEC +
                              (isDragging ? dragOffsetPx : 0);
                            const widthPx = Math.max(
                              20,
                              framesToSeconds(clip.durationFrames, snapshot.sequence.rate) * PX_PER_SEC,
                            );
                            return (
                              <button
                                key={clip.id}
                                type="button"
                                onMouseDown={(e) => {
                                  world.sim.setSelection(
                                    e.shiftKey
                                      ? isSelected
                                        ? snapshot.selection.clipIds.filter((id) => id !== clip.id)
                                        : [...snapshot.selection.clipIds, clip.id]
                                      : [clip.id],
                                  );
                                  if (!track.locked) {
                                    setDragState({
                                      clipId: clip.id,
                                      trackId: track.id,
                                      startX: e.clientX,
                                      origStartFrame: clip.startFrame,
                                    });
                                    setDragOffsetPx(0);
                                  }
                                }}
                                style={{ left: Math.max(0, leftPx), width: widthPx }}
                                className={`absolute top-1 bottom-1 cursor-grab overflow-hidden rounded px-1.5 text-left text-[11px] whitespace-nowrap active:cursor-grabbing ${
                                  track.kind === "audio"
                                    ? "bg-emerald-800/80"
                                    : clip.kind === "title"
                                      ? "bg-amber-700/80"
                                      : "bg-indigo-700/80"
                                } ${isSelected ? "ring-2 ring-white" : ""}`}
                              >
                                {clip.label ?? clip.id}
                              </button>
                            );
                          })}
                          {/* Playhead line across track */}
                          <div
                            style={{ left: playheadSec * PX_PER_SEC }}
                            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-500/80"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                  {(activeV1Asset || activeA1Asset) && (
                    <div className="mt-2 flex flex-wrap items-center gap-3 rounded bg-black/30 p-2">
                      <span className="text-[10px] uppercase tracking-wide text-[var(--tantra-muted)]">
                        Timeline Monitor
                      </span>
                      {activeV1Asset?.mediaType === "video" && activeV1Url && (
                        <video
                          ref={timelineVideoRef}
                          src={activeV1Url}
                          muted={false}
                          className="h-24 rounded border border-[var(--tantra-border)]"
                        />
                      )}
                      {activeV1Asset?.mediaType === "image" && activeV1Url && (
                        <img
                          src={activeV1Url}
                          alt={activeV1Asset.name}
                          className="h-24 rounded border border-[var(--tantra-border)]"
                        />
                      )}
                      {activeA1Asset && activeA1Url && (
                        <audio ref={timelineAudioRef} src={activeA1Url} controls className="h-8" />
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

          {/* Media Bin */}
          <div className="rounded-lg border border-[var(--tantra-border)] p-3">
            <strong className="mb-2 block text-xs uppercase tracking-wide text-[var(--tantra-muted)]">
              Media Bin (click to preview · drag onto V1 / A1 track to insert)
            </strong>
            {assets.length === 0 ? (
              <div className="text-xs text-[var(--tantra-muted)]">
                No media yet — upload a file above or generate one in the Studio tabs.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {assets.map((asset) => (
                  <button
                    key={asset.id}
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/kalantra-asset", asset.id);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onClick={() => setSelectedAssetId(asset.id)}
                    className={`flex cursor-grab items-center justify-between rounded border px-2.5 py-1.5 text-left text-xs active:cursor-grabbing ${
                      selectedAssetId === asset.id
                        ? "border-indigo-500 bg-indigo-950/40"
                        : "border-[var(--tantra-border)] hover:bg-white/5"
                    }`}
                  >
                    <span className="truncate font-medium">
                      [{asset.mediaType}] {asset.name}
                    </span>
                    <span className="ml-2 shrink-0 text-[10px] text-[var(--tantra-muted)]">
                      {asset.origin}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Live Asset Preview */}
          {selectedAsset && (
            <div className="rounded-lg border border-[var(--tantra-border)] p-3 text-xs">
              <div className="mb-2 flex items-center justify-between">
                <strong>
                  {selectedAsset.name} ({selectedAsset.id})
                </strong>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void insertAssetToTimeline(selectedAsset)}
                    className="rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-600"
                  >
                    + Insert to Timeline
                  </button>
                  <span className="text-[var(--tantra-muted)]">
                    {selectedAsset.provenance
                      ? `${selectedAsset.provenance.provider} / ${selectedAsset.provenance.model}`
                      : selectedAsset.origin}
                  </span>
                </div>
              </div>
              {localAssets.has(selectedAsset.id) && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {selectedAsset.mediaType === "image" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setImgRef(selectedAsset.id);
                          setTab("image");
                        }}
                        className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                      >
                        Edit / Vary Image →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setVidRef(selectedAsset.id);
                          setTab("video");
                        }}
                        className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                      >
                        Animate to Video →
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setLabAsset(selectedAsset.id);
                          setTab("audiolab");
                        }}
                        className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                      >
                        Clean / Transform / Analyze →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTxAsset(selectedAsset.id);
                          setTab("speech");
                        }}
                        className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                      >
                        Transcribe / SRT →
                      </button>
                      {selectedAsset.mediaType === "video" && (
                        <button
                          type="button"
                          onClick={() => {
                            setVidRef(selectedAsset.id);
                            setTab("video");
                          }}
                          className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                        >
                          Edit / Vary Video →
                        </button>
                      )}
                      {selectedAsset.mediaType === "audio" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setMusBase(selectedAsset.id);
                              setTab("music");
                            }}
                            className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                          >
                            Vary / Modify Music →
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setVidAudio(selectedAsset.id);
                              setTab("video");
                            }}
                            className="rounded border border-indigo-500/50 bg-indigo-950/40 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-900/50"
                          >
                            Generate Music Video →
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
              {selectedAsset.mediaType === "image" && selectedFileUrl && (
                <img
                  src={selectedFileUrl}
                  alt={selectedAsset.name}
                  className="max-h-60 rounded border border-[var(--tantra-border)]"
                />
              )}
              {selectedAsset.mediaType === "audio" && selectedFileUrl && (
                <audio controls src={selectedFileUrl} className="w-full" />
              )}
              {selectedAsset.mediaType === "video" && selectedFileUrl && (
                <video
                  controls
                  src={selectedFileUrl}
                  className="max-h-60 w-full rounded border border-[var(--tantra-border)]"
                />
              )}
              {selectedAsset.transcript?.status === "ready" && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[var(--tantra-muted)]">
                      Transcript ({selectedAsset.transcript.segments.length} segments)
                    </span>
                    <button
                      type="button"
                      onClick={() => downloadSrt(selectedAsset)}
                      className="text-indigo-400 hover:underline"
                    >
                      Download .srt
                    </button>
                  </div>
                  <div className="max-h-36 space-y-1 overflow-y-auto rounded bg-black/30 p-2">
                    {selectedAsset.transcript.segments.map((seg, i) => (
                      <div key={i} className="flex gap-2">
                        <span className="font-mono text-indigo-400">
                          [{(seg.startMs / 1000).toFixed(2)}s]
                        </span>
                        <span>{seg.text}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Person 4's untouched TantraPanel */}
        <div className="min-h-0">
          <TantraPanel session={world.session} voice={voice} />
        </div>
      </div>
    </div>
  );
}
