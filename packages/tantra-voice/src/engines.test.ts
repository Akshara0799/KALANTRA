import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSpeechInput, RecordedSpeechInput, type Recognition } from "./speech-input";
import { SpeechOutput, StreamedSpeechOutput, type AudioSink } from "./speech-output";

afterEach(() => vi.useRealTimers());

/** A scripted stand-in for the browser's SpeechRecognition. */
class FakeRecognition implements Recognition {
  static last: FakeRecognition;
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onresult: Recognition["onresult"] = null;
  onerror: Recognition["onerror"] = null;
  onend: Recognition["onend"] = null;
  started = 0;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started++;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  hear(text: string, isFinal: boolean) {
    const result = Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal });
    this.onresult?.({ resultIndex: 0, results: Object.assign([result], { length: 1 }) });
  }
}

describe("BrowserSpeechInput", () => {
  it("ends the turn after a pause, with everything heard", () => {
    vi.useFakeTimers();
    const input = new BrowserSpeechInput({ recognition: FakeRecognition, silenceMs: 1000 });
    const turns: string[] = [];
    const partials: string[] = [];
    input.on("turn", ({ text }) => turns.push(text));
    input.on("partial", ({ text }) => partials.push(text));
    input.start();
    expect(input.listening).toBe(true);
    FakeRecognition.last.hear("trim the", false);
    FakeRecognition.last.hear("trim the intro", true);
    FakeRecognition.last.hear("by two seconds", false);
    vi.advanceTimersByTime(999);
    expect(turns).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(turns).toEqual(["trim the intro by two seconds"]);
    expect(partials).toContain("trim the");
    expect(input.listening).toBe(false);
  });

  it("throws away what was heard on cancel", () => {
    const input = new BrowserSpeechInput({ recognition: FakeRecognition });
    const turns: string[] = [];
    input.on("turn", ({ text }) => turns.push(text));
    input.start();
    FakeRecognition.last.hear("delete everything", true);
    input.cancel();
    expect(turns).toEqual([]);
  });

  it("is unsupported without a recognizer", () => {
    expect(new BrowserSpeechInput({ recognition: undefined }).supported).toBe(false);
  });
});

describe("RecordedSpeechInput", () => {
  const recording = new Blob([new Uint8Array(4000)], { type: "audio/webm" });

  function withFetch(respond: () => Response | Promise<Response>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return respond();
    }) as typeof globalThis.fetch;
    const input = new RecordedSpeechInput({ gatewayUrl: "http://gw.test/", fetch });
    const events: Array<[string, unknown]> = [];
    for (const name of ["turn", "error", "transcribing"] as const)
      input.on(name, (e) => events.push([name, e]));
    return { input, calls, events };
  }

  it("sends a recording with speech to the gateway and emits the text", async () => {
    const { input, calls, events } = withFetch(() => Response.json({ text: " Trim the intro. " }));
    input.markSpoke();
    await input.finish(recording);
    expect(calls[0]!.url).toBe("http://gw.test/v1/voice/transcribe");
    expect((calls[0]!.init.headers as Record<string, string>)["content-type"]).toBe("audio/webm");
    expect(calls[0]!.init.body).toBe(recording);
    expect(events).toEqual([
      ["transcribing", {}],
      ["turn", { text: "Trim the intro." }],
    ]);
  });

  it("does not send a recording in which nothing was said", async () => {
    const { input, calls } = withFetch(() => Response.json({ text: "x" }));
    await input.finish(recording);
    expect(calls).toHaveLength(0);
  });

  it("reports gateway errors, empty text and network failures", async () => {
    const bad = withFetch(() =>
      Response.json({ code: "BAD_KEY", message: "rejected", retryable: false }, { status: 502 }),
    );
    bad.input.markSpoke();
    await bad.input.finish(recording);
    expect(bad.events.at(-1)).toEqual(["error", { code: "BAD_KEY", message: "rejected" }]);

    const empty = withFetch(() => Response.json({ text: "" }));
    empty.input.markSpoke();
    await empty.input.finish(recording);
    expect(empty.events.at(-1)).toEqual(["error", { code: "no-speech" }]);

    const offline = withFetch(() => {
      throw new TypeError("fetch failed");
    });
    offline.input.markSpoke();
    await offline.input.finish(recording);
    expect(offline.events.at(-1)).toEqual(["error", { code: "network" }]);
  });
});

/** An audio sink that "plays" by reading the stream, and can be held to test prefetch and stop. */
class FakeSink implements AudioSink {
  played: string[] = [];
  stops = 0;
  hold: Promise<void> | undefined;
  async play(response: Response, isCurrent: () => boolean, onStart: () => void) {
    onStart();
    const text = await response.text();
    await this.hold;
    if (isCurrent()) this.played.push(text);
  }
  stop() {
    this.stops++;
  }
}

class FakeFallback extends SpeechOutput {
  readonly engine = "browser" as const;
  readonly supported = true;
  spoken: string[] = [];
  async speak(text: string) {
    this.spoken.push(text);
  }
  stop() {}
  voices() {
    return [];
  }
}

describe("StreamedSpeechOutput", () => {
  function setup(
    respond: (body: Record<string, unknown>, signal: AbortSignal) => Response | Promise<Response>,
  ) {
    const requests: Array<{ body: Record<string, unknown>; signal: AbortSignal }> = [];
    const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
      if (String(url).endsWith("/v1/voice/voices")) {
        return Response.json({ voices: [{ id: "v1", name: "George", language: "" }], defaultVoiceId: "v1" });
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      requests.push({ body, signal: init.signal! });
      return respond(body, init.signal!);
    }) as typeof globalThis.fetch;
    const sink = new FakeSink();
    const fallback = new FakeFallback();
    const output = new StreamedSpeechOutput({
      gatewayUrl: "http://gw.test",
      fetch,
      sink,
      fallback,
      loadVoices: false,
    });
    return { output, sink, fallback, requests };
  }

  it("speaks sentence by sentence with neighbouring sentences and the next one prefetched", async () => {
    const { output, sink, requests } = setup((body) => new Response(String(body.text)));
    let release!: () => void;
    sink.hold = new Promise((r) => (release = r));
    const done = output.speak("First one. Second one. Third one.", { voiceId: "v9", rate: 1.5 });
    await vi.waitFor(() => expect(requests).toHaveLength(2)); // sentence 2 requested while 1 plays
    expect(sink.played).toEqual([]);
    release();
    sink.hold = undefined;
    await done;
    expect(sink.played).toEqual(["First one.", "Second one.", "Third one."]);
    expect(requests.map((r) => r.body)).toEqual([
      { text: "First one.", voiceId: "v9", speed: 1.2, nextText: "Second one." },
      { text: "Second one.", voiceId: "v9", speed: 1.2, previousText: "First one.", nextText: "Third one." },
      { text: "Third one.", voiceId: "v9", speed: 1.2, previousText: "First one. Second one." },
    ]);
    expect(output.speaking).toBe(false);
  });

  it("stops at once and aborts the requests (barge-in)", async () => {
    const { output, sink, requests } = setup((body) => new Response(String(body.text)));
    sink.hold = new Promise(() => undefined); // still playing sentence 1
    void output.speak("First one. Second one.");
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    output.stop();
    expect(requests.every((r) => r.signal.aborted)).toBe(true);
    expect(sink.stops).toBeGreaterThan(0);
    expect(output.speaking).toBe(false);
  });

  it("finishes the reply with the browser voice when the gateway voice fails", async () => {
    const { output, fallback } = setup(() =>
      Response.json({ code: "RATE_LIMITED", message: "quota", retryable: true }, { status: 429 }),
    );
    const errors: string[] = [];
    output.on("error", ({ code }) => errors.push(code));
    await output.speak("Hello there. Done.");
    expect(errors).toEqual(["RATE_LIMITED"]);
    expect(fallback.spoken).toEqual(["Hello there. Done."]);
  });

  it("loads the gateway's voices and default voice", async () => {
    const { output } = setup(() => new Response(""));
    await output.loadVoices();
    expect(output.voices()).toEqual([{ id: "v1", name: "George", language: "" }]);
    expect(output.defaultVoiceId).toBe("v1");
  });
});
