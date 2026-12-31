import { useEffect, useMemo, useState } from "react";
import { ProjectSnapshotSchema, type ProjectSnapshot, type VoiceStatus } from "@kalantra/tantra-contracts";
import {
  TantraSession,
  createIndexedDbStorage,
  createMemoryTelemetry,
  type ModelPort,
} from "@kalantra/tantra-core";
import { EditorSim, type SimHistoryEntry } from "@kalantra/tantra-editor-sim";
import { buildSnapshot, type CompactProject } from "@kalantra/tantra-evals/compact-project";
import interview from "@kalantra/tantra-evals/fixtures/interview.json";
import launchPromo from "@kalantra/tantra-evals/fixtures/launch-promo.json";
import twoScenes from "@kalantra/tantra-evals/fixtures/two-scenes.json";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { TantraPanel } from "@kalantra/tantra-ui";
import {
  DEFAULT_VOICE_SETTINGS,
  createVoiceController,
  fetchVoiceStatus,
  type VoiceSettings,
} from "@kalantra/tantra-voice";
import { TimelineView } from "./TimelineView";
import { createDemoModel } from "./demo-model";

const FIXTURES: Record<string, CompactProject> = {
  "Launch promo (demo)": launchPromo as CompactProject,
  "Two-scene promo": twoScenes as CompactProject,
  "Studio interview": interview as CompactProject,
};

type ModelChoice = "demo" | "gateway";
const GATEWAY_URL = import.meta.env.VITE_TANTRA_GATEWAY_URL ?? "http://localhost:8787";
// Only needed when the gateway is started with TANTRA_GATEWAY_TOKEN (dev only: a browser bundle is readable).
const GATEWAY_TOKEN = import.meta.env.VITE_TANTRA_GATEWAY_TOKEN;
const GATEWAY_HEADERS: Record<string, string> = GATEWAY_TOKEN
  ? { authorization: `Bearer ${GATEWAY_TOKEN}` }
  : {};

/**
 * The conversation, the action ledger and (playground only) the simulated project
 * are kept in IndexedDB per fixture, so a reload carries on where it was (audit
 * PER-01). "Reset project" clears them. In the app the editor keeps the project.
 */
const storage = createIndexedDbStorage({ dbName: "tantra-playground" });
const projectId = (fixture: string) => fixture.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const projectKey = (fixture: string) => `tantra:${projectId(fixture)}:project`;
/** The simulator's undo history, saved with the project so undo works after a reload (audit v2 N-10). */
const undoKey = (fixture: string) => `tantra:${projectId(fixture)}:undo`;

/** Saved undo entries that still look right; anything else is dropped (undo then reports a conflict). */
function parseHistory(stored: unknown): SimHistoryEntry[] {
  if (!Array.isArray(stored)) return [];
  const entries: SimHistoryEntry[] = [];
  for (const e of stored as Array<Partial<SimHistoryEntry>>) {
    const before = ProjectSnapshotSchema.safeParse(e?.before);
    if (
      !before.success ||
      typeof e.txId !== "string" ||
      typeof e.label !== "string" ||
      (e.origin !== "user" && e.origin !== "tantra") ||
      typeof e.afterFingerprint !== "string"
    )
      return [];
    entries.push({
      txId: e.txId,
      label: e.label,
      origin: e.origin,
      before: before.data,
      afterFingerprint: e.afterFingerprint,
    });
  }
  return entries;
}

/** Spans of recent turns (audit OBS-01): logged at debug level; `tantraTrace()` in the console returns them. */
const telemetry = createMemoryTelemetry({
  onSpan: (s) =>
    console.debug(
      `[tantra] ${s.name} ${s.durationMs} ms${s.ok === false ? ` (${s.message ?? "failed"})` : ""}`,
      s,
    ),
});
Object.assign(globalThis, { tantraTrace: () => telemetry.spans() });

type World = ReturnType<typeof createWorld>;

/** Everything for one playground run: simulated editor, media jobs, Tantra session. */
function createWorld(
  fixture: string,
  modelChoice: ModelChoice,
  saved?: ProjectSnapshot,
  history: SimHistoryEntry[] = [],
) {
  const sim = new EditorSim({
    initial: saved ?? buildSnapshot(FIXTURES[fixture]!),
    // The undo history only belongs to the project it was saved with.
    ...(saved ? { history } : {}),
  });
  // Slow enough to see progress in the panel.
  const media = new MediaSim({
    registerAsset: (asset) => sim.registerAsset(asset),
    getSnapshot: () => sim.getSnapshot(),
    latencyMs: 2500,
  });
  const model: ModelPort =
    modelChoice === "demo"
      ? createDemoModel()
      : new HttpModelClient({ baseUrl: GATEWAY_URL, headers: GATEWAY_HEADERS });
  const session = new TantraSession({
    editor: sim,
    model,
    media,
    registry: createToolRegistry(),
    mode: "copilot",
    storage,
    projectId: projectId(fixture),
    telemetry,
  });
  return { sim, session };
}

/** Builds the world from what was saved for this fixture, if anything (IndexedDB may be unavailable). */
async function loadWorld(fixture: string, modelChoice: ModelChoice): Promise<World> {
  const stored = await storage.get<unknown>(projectKey(fixture)).catch(() => undefined);
  // A corrupt or older saved project falls back to the fixture instead of crashing the page.
  const parsed = stored === undefined ? undefined : ProjectSnapshotSchema.safeParse(stored);
  const history = parseHistory(await storage.get<unknown>(undoKey(fixture)).catch(() => undefined));
  const world = createWorld(fixture, modelChoice, parsed?.success ? parsed.data : undefined, history);
  await world.session.restore();
  return world;
}

const VOICE_SETTINGS_KEY = "tantra.voice.settings";

function loadVoiceSettings(): VoiceSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(VOICE_SETTINGS_KEY) ?? "{}") as Partial<VoiceSettings>;
    return { ...DEFAULT_VOICE_SETTINGS, ...saved };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

/** Short description of the voice engines in use, for the header. */
function voiceLabel(status: VoiceStatus | undefined): string {
  const heard = status?.transcription
    ? `${status.transcription.provider} speech-to-text`
    : "browser listening";
  const spoken = status?.speech ? `${status.speech.provider} voice` : "browser voice";
  return `Voice: ${heard}, ${spoken}`;
}

export function App() {
  const [fixture, setFixture] = useState(Object.keys(FIXTURES)[0]!);
  const [modelChoice, setModelChoice] = useState<ModelChoice>("demo");
  // Until the user picks a model, the playground uses the AI model as soon as a gateway answers.
  const [modelPicked, setModelPicked] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [world, setWorld] = useState<World | undefined>();
  useEffect(() => {
    let alive = true;
    setWorld(undefined);
    let loaded: World | undefined;
    void loadWorld(fixture, modelChoice).then((w) => {
      if (alive) setWorld((loaded = w));
      else w.session.dispose();
    });
    return () => {
      alive = false;
      loaded?.session.dispose();
    };
  }, [fixture, modelChoice, generation]);
  const [snapshot, setSnapshot] = useState<ProjectSnapshot | undefined>();
  const [highlighted, setHighlighted] = useState<ReadonlySet<string>>(new Set());
  const [gatewayUp, setGatewayUp] = useState<boolean | undefined>();
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | undefined>();

  // Voice works with either model: the gateway's speech services when it has them, the browser's otherwise.
  const voice = useMemo(
    () =>
      world &&
      createVoiceController({
        session: world.session,
        gatewayUrl: GATEWAY_URL,
        headers: GATEWAY_HEADERS,
        ...(voiceStatus ? { status: voiceStatus } : {}),
        settings: loadVoiceSettings(),
      }),
    [world, voiceStatus],
  );
  useEffect(() => {
    if (!voice) return;
    const off = voice.subscribe((state) =>
      localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(state.settings)),
    );
    return () => {
      off();
      voice.dispose();
    };
  }, [voice]);
  useEffect(() => {
    let alive = true;
    const check = () =>
      void fetchVoiceStatus(GATEWAY_URL, { headers: GATEWAY_HEADERS }).then((status) => {
        // Only replace the controller when what the gateway offers changed.
        if (alive) setVoiceStatus((old) => (JSON.stringify(old) === JSON.stringify(status) ? old : status));
      });
    check();
    const timer = setInterval(check, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!world) return;
    let alive = true;
    const refresh = () => void world.sim.getSnapshot().then((s) => alive && setSnapshot(s));
    refresh();
    const off = world.sim.subscribe((event) => {
      refresh();
      // Keep the simulated project with the conversation (committed changes only).
      if (event.type === "project.changed")
        void world.sim
          .getSnapshot()
          .then((s) => storage.set(projectKey(fixture), s))
          .then(() => storage.set(undoKey(fixture), world.sim.exportHistory()))
          .catch(() => undefined);
    });
    // Tantra's own transactions show in-progress state too: poll lightly while open.
    const timer = setInterval(refresh, 400);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [world, fixture]);

  // Re-checked every few seconds: the gateway may start (or restart under tsx watch) after the page.
  useEffect(() => {
    let alive = true;
    const check = () =>
      fetch(`${GATEWAY_URL}/health`)
        .then((r) => alive && setGatewayUp(r.ok))
        .catch(() => alive && setGatewayUp(false));
    void check();
    const timer = setInterval(check, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (gatewayUp && !modelPicked && modelChoice === "demo") setModelChoice("gateway");
  }, [gatewayUp, modelPicked, modelChoice]);

  const highlight = (ids: string[]) => {
    setHighlighted(new Set(ids));
    setTimeout(() => setHighlighted(new Set()), 4000);
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b border-[var(--tantra-border)] px-4 py-2 text-sm">
        <strong>Tantra playground</strong>
        <label className="flex items-center gap-2">
          Project
          <select
            value={fixture}
            onChange={(e) => setFixture(e.target.value)}
            className="rounded bg-[var(--tantra-surface-2)] px-2 py-1"
          >
            {Object.keys(FIXTURES).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          Model
          <select
            value={modelChoice}
            onChange={(e) => {
              setModelPicked(true);
              setModelChoice(e.target.value as ModelChoice);
            }}
            className="rounded bg-[var(--tantra-surface-2)] px-2 py-1"
          >
            <option value="demo">Demo (scripted, not AI)</option>
            <option value="gateway">AI model via gateway</option>
          </select>
        </label>
        {modelChoice === "demo" && (
          <span className="text-xs text-[var(--tantra-warning)]">
            Demo model: fixed phrasings only, so most spoken requests need the AI model.
            {gatewayUp ? " A gateway is running: choose AI model via gateway." : ""}
          </span>
        )}
        {modelChoice === "gateway" && (
          <span
            className={`text-xs ${gatewayUp ? "text-[var(--tantra-success)]" : "text-[var(--tantra-danger)]"}`}
          >
            {gatewayUp === undefined
              ? "Checking gateway…"
              : gatewayUp
                ? `Gateway at ${GATEWAY_URL}`
                : `No gateway at ${GATEWAY_URL} (run pnpm gateway)`}
          </span>
        )}
        <span className="text-xs text-[var(--tantra-muted)]">{voiceLabel(voiceStatus)}</span>
        <button
          type="button"
          onClick={() =>
            void storage
              .clear(`tantra:${projectId(fixture)}:`)
              .catch(() => undefined)
              .then(() => setGeneration((g) => g + 1))
          }
          className="ml-auto rounded border border-[var(--tantra-border)] px-2 py-1"
        >
          Reset project
        </button>
      </header>
      <main className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          {snapshot && world && (
            <TimelineView
              snapshot={snapshot}
              highlighted={highlighted}
              onSelect={(ids) => world.sim.setSelection(ids)}
            />
          )}
        </div>
        <div className="w-[400px] shrink-0 border-l border-[var(--tantra-border)]">
          {world ? (
            <TantraPanel
              key={`${fixture}-${modelChoice}-${generation}`}
              session={world.session}
              onHighlightClips={highlight}
              {...(voice ? { voice } : {})}
            />
          ) : (
            <p className="p-4 text-sm text-[var(--tantra-muted)]">Loading…</p>
          )}
        </div>
      </main>
    </div>
  );
}
