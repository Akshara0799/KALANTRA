/**
 * TelemetryPort: OpenTelemetry-shaped spans (turn -> model call -> step ->
 * verify). The default sink writes JSON traces; an OTel/Langfuse exporter can be
 * plugged in by Person 2 without changing the core.
 *
 * Never put API keys or raw media in attributes. Prompt text is allowed only when
 * the user has enabled diagnostics.
 */
export type SpanAttributes = Record<string, string | number | boolean | undefined>;

export interface Span {
  setAttributes(attributes: SpanAttributes): void;
  addEvent(name: string, attributes?: SpanAttributes): void;
  end(status?: { ok: boolean; message?: string }): void;
}

export interface TelemetryPort {
  startSpan(name: string, attributes?: SpanAttributes, parent?: Span): Span;
}

const noopSpan: Span = {
  setAttributes() {},
  addEvent() {},
  end() {},
};

export const noopTelemetry: TelemetryPort = {
  startSpan: () => noopSpan,
};
