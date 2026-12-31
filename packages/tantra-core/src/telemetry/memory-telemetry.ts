/**
 * A TelemetryPort that keeps finished spans in memory (audit OBS-01): the trace
 * of the last turns, for tests, the playground and a support export. An
 * OpenTelemetry or Langfuse exporter can replace it without changing the core.
 */
import type { Span, SpanAttributes, TelemetryPort } from "../ports/telemetry";

export interface TraceSpan {
  id: string;
  parentId?: string;
  name: string;
  attributes: SpanAttributes;
  events: Array<{ name: string; at: number; attributes?: SpanAttributes }>;
  startedAt: number;
  durationMs: number;
  ok?: boolean;
  message?: string;
}

export interface MemoryTelemetry extends TelemetryPort {
  /** Finished spans, oldest first. */
  spans(): TraceSpan[];
  clear(): void;
}

export function createMemoryTelemetry(
  options: {
    /** Spans kept; older ones are dropped. Default 1000. */
    limit?: number;
    now?: () => number;
    /** Called with every finished span, e.g. to log it. */
    onSpan?: (span: TraceSpan) => void;
  } = {},
): MemoryTelemetry {
  const limit = options.limit ?? 1000;
  const now = options.now ?? (() => Date.now());
  let finished: TraceSpan[] = [];
  let counter = 0;
  const ids = new WeakMap<Span, string>();

  return {
    startSpan(name, attributes = {}, parent) {
      const record: TraceSpan = {
        id: `span_${++counter}`,
        name,
        attributes: { ...attributes },
        events: [],
        startedAt: now(),
        durationMs: 0,
      };
      const parentId = parent ? ids.get(parent) : undefined;
      if (parentId) record.parentId = parentId;
      let ended = false;
      const span: Span = {
        setAttributes(more) {
          Object.assign(record.attributes, more);
        },
        addEvent(eventName, eventAttributes) {
          record.events.push({
            name: eventName,
            at: now(),
            ...(eventAttributes ? { attributes: eventAttributes } : {}),
          });
        },
        end(status) {
          if (ended) return;
          ended = true;
          record.durationMs = now() - record.startedAt;
          if (status) {
            record.ok = status.ok;
            if (status.message !== undefined) record.message = status.message;
          }
          finished.push(record);
          if (finished.length > limit) finished = finished.slice(-limit);
          options.onSpan?.(record);
        },
      };
      ids.set(span, record.id);
      return span;
    },
    spans: () => [...finished],
    clear() {
      finished = [];
    },
  };
}
