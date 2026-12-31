/**
 * Picks the engines from what the gateway offers: its speech-to-text and voice
 * when configured, the browser's own otherwise (ADR 0011).
 */
import { VoiceStatusSchema, type VoiceStatus } from "@kalantra/tantra-contracts";
import { VoiceController, type VoiceSession, type VoiceSettings } from "./controller";
import { BrowserSpeechInput, RecordedSpeechInput, type SpeechInput } from "./speech-input";
import { BrowserSpeechOutput, StreamedSpeechOutput, type SpeechOutput } from "./speech-output";

/** The gateway's voice status, or undefined when the gateway cannot be reached. */
export async function fetchVoiceStatus(
  gatewayUrl: string,
  options: { fetch?: typeof fetch; headers?: Record<string, string> } = {},
): Promise<VoiceStatus | undefined> {
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  try {
    const res = await fetcher(`${gatewayUrl.replace(/\/$/, "")}/v1/voice/status`, {
      headers: options.headers ?? {},
    });
    if (!res.ok) return undefined;
    return VoiceStatusSchema.parse(await res.json());
  } catch {
    return undefined;
  }
}

export function createVoiceController(options: {
  session: VoiceSession;
  gatewayUrl: string;
  /** From fetchVoiceStatus; undefined means browser engines only. */
  status?: VoiceStatus;
  settings?: Partial<VoiceSettings>;
  /** Extra headers for the gateway, e.g. its access token. */
  headers?: Record<string, string>;
  /** Overrides, e.g. "browser" from the user's settings. */
  inputEngine?: "gateway" | "browser";
  outputEngine?: "gateway" | "browser";
}): VoiceController {
  const wantsGatewayInput =
    (options.inputEngine ?? "gateway") === "gateway" && !!options.status?.transcription;
  const wantsGatewayOutput = (options.outputEngine ?? "gateway") === "gateway" && !!options.status?.speech;
  let input: SpeechInput = new BrowserSpeechInput();
  if (wantsGatewayInput) {
    const recorded = new RecordedSpeechInput({
      gatewayUrl: options.gatewayUrl,
      ...(options.headers ? { headers: options.headers } : {}),
    });
    if (recorded.supported) input = recorded;
  }
  const output: SpeechOutput = wantsGatewayOutput
    ? new StreamedSpeechOutput({
        gatewayUrl: options.gatewayUrl,
        ...(options.headers ? { headers: options.headers } : {}),
      })
    : new BrowserSpeechOutput();
  return new VoiceController({
    session: options.session,
    input,
    output,
    ...(options.settings ? { settings: options.settings } : {}),
  });
}
