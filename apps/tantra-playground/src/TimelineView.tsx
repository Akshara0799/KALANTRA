/**
 * A minimal visual timeline and media bin over the simulated editor: enough to
 * see what Tantra changes, select clips, and highlight clarification candidates.
 * Not a real editor; Person 1's editor replaces it.
 */
import { framesToSeconds, type ProjectSnapshot } from "@kalantra/tantra-contracts";

const PX_PER_SEC = 12;

export function TimelineView(props: {
  snapshot: ProjectSnapshot;
  highlighted: ReadonlySet<string>;
  onSelect: (clipIds: string[]) => void;
}) {
  const { snapshot } = props;
  const sec = (frames: number) => framesToSeconds(frames, snapshot.sequence.rate);
  const selected = new Set<string>(snapshot.selection.clipIds);
  const width = Math.max(600, (sec(snapshot.sequence.durationFrames) + 10) * PX_PER_SEC);

  return (
    <div className="flex h-full flex-col gap-4 overflow-auto p-4">
      <section
        aria-label="Timeline"
        className="overflow-x-auto rounded-[var(--tantra-radius)] border border-[var(--tantra-border)] bg-[var(--tantra-surface)] p-3"
      >
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--tantra-muted)]">
          <span>
            Timeline: {sec(snapshot.sequence.durationFrames).toFixed(1)} s · revision {snapshot.revision}
          </span>
          <span>Click a clip to select it; Shift+click to add.</span>
        </div>
        <div style={{ width }} className="space-y-1">
          {snapshot.sequence.tracks.map((track) => (
            <div key={track.id} className="flex items-center gap-2">
              <div className="w-14 shrink-0 text-xs text-[var(--tantra-muted)]">
                {track.name}
                {track.locked ? " 🔒" : ""}
              </div>
              <div className="relative h-10 flex-1 rounded bg-[var(--tantra-surface-2)]">
                {track.clips.map((clip) => {
                  const isSelected = selected.has(clip.id);
                  const isHighlighted = props.highlighted.has(clip.id);
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      title={`${clip.label ?? clip.id}: ${sec(clip.startFrame).toFixed(2)}-${sec(clip.startFrame + clip.durationFrames).toFixed(2)} s, volume ${clip.volumePercent}%`}
                      onClick={(e) =>
                        props.onSelect(
                          e.shiftKey
                            ? [...selected].includes(clip.id)
                              ? [...selected].filter((id) => id !== clip.id)
                              : [...selected, clip.id]
                            : [clip.id],
                        )
                      }
                      style={{
                        left: sec(clip.startFrame) * PX_PER_SEC,
                        width: Math.max(4, sec(clip.durationFrames) * PX_PER_SEC),
                      }}
                      className={`absolute top-1 bottom-1 overflow-hidden rounded px-1 text-left text-[11px] whitespace-nowrap ${
                        track.kind === "audio"
                          ? "bg-emerald-800/80"
                          : clip.kind === "title"
                            ? "bg-amber-700/80"
                            : "bg-indigo-700/80"
                      } ${isSelected ? "ring-2 ring-white" : ""} ${isHighlighted ? "animate-pulse ring-2 ring-[var(--tantra-warning)]" : ""}`}
                    >
                      {clip.label ?? clip.id}
                      {clip.muted ? " (muted)" : clip.volumePercent !== 100 ? ` ${clip.volumePercent}%` : ""}
                      {clip.transitionIn ? " ◢" : ""}
                      {clip.transitionOut ? " ◣" : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section
        aria-label="Media bin"
        className="rounded-[var(--tantra-radius)] border border-[var(--tantra-border)] bg-[var(--tantra-surface)] p-3"
      >
        <h2 className="mb-2 text-xs text-[var(--tantra-muted)]">Media bin</h2>
        <ul className="grid grid-cols-2 gap-1 text-xs">
          {snapshot.assets.map((asset) => (
            <li key={asset.id} className="truncate">
              <span className="text-[var(--tantra-muted)]">{asset.mediaType}</span> {asset.name}
              {asset.origin !== "imported" && (
                <span className="ml-1 text-[var(--tantra-accent)]">({asset.origin})</span>
              )}
              {asset.transcript?.status === "ready" && (
                <span className="ml-1 text-[var(--tantra-muted)]">· transcript</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
