export const WORKBENCH_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Kalantra — Person 3 Media Workbench</title>
  <style>
    :root {
      --bg: #0f1117;
      --panel: #171a23;
      --border: #2a3040;
      --text: #e6e9f0;
      --muted: #939bb0;
      --accent: #7c5cff;
      --ok: #2ecc71;
      --err: #ff5c7a;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 24px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    .badges { display: flex; gap: 8px; flex-wrap: wrap; }
    .badge {
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .badge.on { border-color: var(--ok); color: var(--ok); }
    main {
      max-width: 1000px;
      margin: 24px auto;
      padding: 0 16px;
      display: grid;
      gap: 20px;
    }
    .tabs { display: flex; gap: 8px; flex-wrap: wrap; }
    .tab {
      background: var(--panel);
      color: var(--muted);
      border: 1px solid var(--border);
      padding: 8px 16px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 500;
    }
    .tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      display: grid;
      gap: 14px;
    }
    label { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
    input, select, textarea {
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font: inherit;
    }
    .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
    button.primary {
      background: var(--accent);
      color: #fff;
      border: none;
      padding: 10px 18px;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
      justify-self: start;
    }
    button.primary:disabled { opacity: 0.5; cursor: not-allowed; }
    .status { font-size: 13px; color: var(--muted); }
    .status.ok { color: var(--ok); }
    .status.err { color: var(--err); }
    .output img { max-width: 100%; border-radius: 8px; border: 1px solid var(--border); }
    .output audio { width: 100%; }
    .segments { display: grid; gap: 6px; max-height: 280px; overflow: auto; }
    .seg {
      background: var(--bg);
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 13px;
      display: flex;
      gap: 12px;
    }
    .seg .ts { color: var(--accent); font-family: monospace; white-space: nowrap; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <header>
    <div><strong>Person 3 Media Workbench</strong> <span style="color:var(--muted);font-size:13px">· Live API Test UI</span></div>
    <div class="badges" id="keyBadges"></div>
  </header>

  <main>
    <div class="tabs">
      <button class="tab active" data-tab="image">1. Image Gen</button>
      <button class="tab" data-tab="music">2. Music Gen</button>
      <button class="tab" data-tab="cleanup">3. Audio Cleanup</button>
      <button class="tab" data-tab="transcribe">4. Transcribe</button>
    </div>

    <!-- IMAGE GEN -->
    <section class="card" id="tab-image">
      <label>Prompt
        <textarea id="imgPrompt" rows="2">A futuristic neon city skyline at night, cinematic wide shot</textarea>
      </label>
      <div class="row">
        <label>Aspect Ratio
          <select id="imgAspect">
            <option value="16:9">16:9</option>
            <option value="9:16">9:16</option>
            <option value="1:1">1:1</option>
            <option value="4:3">4:3</option>
          </select>
        </label>
        <label>Style (optional)
          <input id="imgStyle" placeholder="e.g. cyberpunk, photorealistic" />
        </label>
      </div>
      <button class="primary" onclick="runImage()">Generate Image</button>
      <div class="status" id="imgStatus"></div>
      <div class="output" id="imgOut"></div>
    </section>

    <!-- MUSIC GEN -->
    <section class="card hidden" id="tab-music">
      <label>Prompt
        <textarea id="musPrompt" rows="2">Warm emotional piano with soft ambient strings</textarea>
      </label>
      <div class="row">
        <label>Duration (seconds, 5–300)
          <input id="musDur" type="number" min="5" max="300" value="10" />
        </label>
        <label>Mood (optional)
          <input id="musMood" value="emotional" />
        </label>
        <label>Tempo BPM (optional)
          <input id="musBpm" type="number" min="40" max="220" placeholder="90" />
        </label>
      </div>
      <button class="primary" onclick="runMusic()">Generate Music (ElevenLabs + FFmpeg)</button>
      <div class="status" id="musStatus"></div>
      <div class="output" id="musOut"></div>
    </section>

    <!-- AUDIO CLEANUP -->
    <section class="card hidden" id="tab-cleanup">
      <label>Upload Video or Audio File (.mp4, .wav, .mp3)
        <input id="cleanFile" type="file" accept="audio/*,video/*" />
      </label>
      <div class="row">
        <label>Strength
          <select id="cleanStrength">
            <option value="light">light</option>
            <option value="medium" selected>medium</option>
            <option value="strong">strong</option>
          </select>
        </label>
        <label>Use AI Speech Enhancement (ElevenLabs)?
          <select id="cleanAi">
            <option value="yes">Yes (ElevenLabs + FFmpeg)</option>
            <option value="no">FFmpeg DSP only (Free)</option>
          </select>
        </label>
      </div>
      <button class="primary" onclick="runCleanup()">Upload & Clean Audio</button>
      <div class="status" id="cleanStatus"></div>
      <div class="output" id="cleanOut"></div>
    </section>

    <!-- TRANSCRIBE -->
    <section class="card hidden" id="tab-transcribe">
      <label>Upload Video or Audio File (.mp4, .wav, .mp3)
        <input id="txFile" type="file" accept="audio/*,video/*" />
      </label>
      <label>Language hint (optional, e.g. en-US)
        <input id="txLang" placeholder="auto-detect" />
      </label>
      <button class="primary" onclick="runTranscribe()">Upload & Transcribe</button>
      <div class="status" id="txStatus"></div>
      <div class="output" id="txOut"></div>
    </section>
  </main>

  <script>
    let projectId = "proj_ref";

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll("main > section").forEach((s) => s.classList.add("hidden"));
        btn.classList.add("active");
        document.getElementById("tab-" + btn.dataset.tab).classList.remove("hidden");
      });
    });

    async function refreshStatus() {
      const res = await fetch("/api/status");
      const data = await res.json();
      projectId = data.projectId;
      const badges = document.getElementById("keyBadges");
      badges.innerHTML = [
        ["Gemini", data.keys.google],
        ["OpenAI", data.keys.openai],
        ["ElevenLabs", data.keys.elevenlabs],
      ]
        .map(([name, on]) => \`<span class="badge \${on ? "on" : ""}">\${name}: \${on ? "ready" : "missing"}</span>\`)
        .join("");
      return data;
    }

    async function submitAndWait(req, statusEl) {
      statusEl.className = "status";
      statusEl.textContent = "Submitting job...";
      const res = await fetch("/v1/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...req, projectId, idempotencyKey: "wb-" + crypto.randomUUID() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "Submit failed");
      const jobId = data.jobId;
      while (true) {
        const poll = await fetch("/v1/jobs/" + encodeURIComponent(jobId));
        const st = await poll.json();
        statusEl.textContent = \`Job \${jobId}: \${st.state}...\`;
        if (st.state === "succeeded") {
          statusEl.className = "status ok";
          statusEl.textContent = \`Succeeded (\${st.result.provenance.provider} / \${st.result.provenance.model})\`;
          return st;
        }
        if (st.state === "failed" || st.state === "cancelled") {
          throw new Error(st.error?.message || st.state);
        }
        await new Promise((r) => setTimeout(r, 800));
      }
    }

    async function uploadFile(inputEl) {
      const file = inputEl.files?.[0];
      if (!file) throw new Error("Please select a file first.");
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || "Upload failed");
      return data;
    }

    async function runImage() {
      const statusEl = document.getElementById("imgStatus");
      const outEl = document.getElementById("imgOut");
      outEl.innerHTML = "";
      try {
        const st = await submitAndWait({
          kind: "image.generate",
          params: {
            prompt: document.getElementById("imgPrompt").value,
            aspectRatio: document.getElementById("imgAspect").value,
            ...(document.getElementById("imgStyle").value ? { style: document.getElementById("imgStyle").value } : {}),
            count: 1,
          },
        }, statusEl);
        const assetId = st.result.assetIds[0];
        outEl.innerHTML = \`<img src="/api/files/\${encodeURIComponent(assetId)}" alt="Generated" />\`;
      } catch (e) {
        statusEl.className = "status err";
        statusEl.textContent = e.message;
      }
    }

    async function runMusic() {
      const statusEl = document.getElementById("musStatus");
      const outEl = document.getElementById("musOut");
      outEl.innerHTML = "";
      try {
        const bpm = document.getElementById("musBpm").value;
        const mood = document.getElementById("musMood").value;
        const st = await submitAndWait({
          kind: "music.generate",
          params: {
            prompt: document.getElementById("musPrompt").value,
            durationMs: Number(document.getElementById("musDur").value) * 1000,
            ...(mood ? { mood } : {}),
            ...(bpm ? { tempoBpm: Number(bpm) } : {}),
            instrumentalOnly: true,
          },
        }, statusEl);
        const assetId = st.result.assetIds[0];
        outEl.innerHTML = \`<audio controls src="/api/files/\${encodeURIComponent(assetId)}"></audio>\`;
      } catch (e) {
        statusEl.className = "status err";
        statusEl.textContent = e.message;
      }
    }

    async function runCleanup() {
      const statusEl = document.getElementById("cleanStatus");
      const outEl = document.getElementById("cleanOut");
      outEl.innerHTML = "";
      try {
        statusEl.className = "status";
        statusEl.textContent = "Uploading...";
        const up = await uploadFile(document.getElementById("cleanFile"));
        const ops = ["noise_reduction", "hum_removal", "hiss_reduction", "loudness_normalisation"];
        if (document.getElementById("cleanAi").value === "yes") ops.push("speech_enhancement");
        const st = await submitAndWait({
          kind: "audio.cleanup",
          params: {
            assetId: up.assetId,
            operations: ops,
            strength: document.getElementById("cleanStrength").value,
          },
        }, statusEl);
        const cleanedId = st.result.assetIds[0];
        outEl.innerHTML = \`
          <div style="display:grid;gap:8px">
            <div>Original: <audio controls src="\${up.fileUrl}"></audio></div>
            <div>Cleaned: <audio controls src="/api/files/\${encodeURIComponent(cleanedId)}"></audio></div>
          </div>\`;
      } catch (e) {
        statusEl.className = "status err";
        statusEl.textContent = e.message;
      }
    }

    async function runTranscribe() {
      const statusEl = document.getElementById("txStatus");
      const outEl = document.getElementById("txOut");
      outEl.innerHTML = "";
      try {
        statusEl.className = "status";
        statusEl.textContent = "Uploading...";
        const up = await uploadFile(document.getElementById("txFile"));
        const lang = document.getElementById("txLang").value.trim();
        await submitAndWait({
          kind: "speech.transcribe",
          params: {
            assetId: up.assetId,
            ...(lang ? { language: lang } : {}),
            wordTimestamps: false,
            diarize: false,
          },
        }, statusEl);
        const snap = await refreshStatus();
        const asset = snap.assets.find((a) => a.id === up.assetId);
        const segs = asset?.transcript?.segments || [];
        outEl.innerHTML = segs.length
          ? \`<div class="segments">\${segs.map((s) => \`<div class="seg"><span class="ts">[\${(s.startMs/1000).toFixed(2)}s - \${(s.endMs/1000).toFixed(2)}s]</span><span>\${s.text}</span></div>\`).join("")}</div>\`
          : "<div class='status'>No speech detected.</div>";
      } catch (e) {
        statusEl.className = "status err";
        statusEl.textContent = e.message;
      }
    }

    refreshStatus();
  </script>
</body>
</html>`;
