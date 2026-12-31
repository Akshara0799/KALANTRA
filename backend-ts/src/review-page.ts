/**
 * The page a reviewer opens from a review link (`/review/:token`): the project's latest review
 * copy (a media asset tagged "review"), its comments by time, a comment box that records the
 * current time, and Approve / Request changes. No account: the link's token is the key, checked
 * by the JSON routes the page calls (`/api/v1/review/:token...`).
 *
 * The page is static: every value from the project (names, comments) is set with textContent,
 * never as HTML, and the Content-Security-Policy runs only this response's script (a nonce) and
 * talks only to the backend's own address.
 */

/** Editor time units per second (tantra-editor-kalantra `TICKS_PER_SECOND`): comments carry `time_ticks`. */
export const TICKS_PER_SECOND = 254_016_000_000;

/** The page's policy: its one script runs only with this response's nonce. */
export function reviewPageCsp(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; media-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

export function reviewPageHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Review · Kalantra Studio</title>
<style>
  body { margin: 0; background: #0c0e12; color: #e6e8ee; font: 14px/1.45 system-ui, sans-serif; }
  main { max-width: 1100px; margin: 0 auto; padding: 16px; display: grid; gap: 16px; grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr); }
  @media (max-width: 800px) { main { grid-template-columns: 1fr; } }
  h1 { font-size: 18px; margin: 0 0 4px; } .muted { color: #9aa1b2; font-size: 12px; }
  video { width: 100%; background: #000; border-radius: 8px; display: block; }
  .stage { position: relative; }
  .mark { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; overflow: hidden; }
  .mark span { transform: rotate(-24deg); font-size: clamp(14px, 3.2vw, 34px); font-weight: 700; letter-spacing: 0.08em; color: rgba(255, 255, 255, 0.22); text-shadow: 0 0 6px rgba(0, 0, 0, 0.5); white-space: nowrap; }
  .card { background: #161921; border: 1px solid #2a303c; border-radius: 10px; padding: 12px; }
  label { display: block; font-size: 12px; color: #9aa1b2; margin: 8px 0 4px; }
  input, textarea { width: 100%; box-sizing: border-box; background: #0c0e12; color: #e6e8ee; border: 1px solid #2a303c; border-radius: 6px; padding: 6px 8px; font: inherit; }
  button { background: #d4a853; color: #0c0e12; border: 0; border-radius: 6px; padding: 7px 12px; font-weight: 600; cursor: pointer; margin: 8px 8px 0 0; }
  button.secondary { background: transparent; color: #e6e8ee; border: 1px solid #2a303c; }
  button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid #d4a853; outline-offset: 2px; }
  ol { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  li button.time { margin: 0 6px 0 0; padding: 1px 6px; font-size: 12px; }
  .resolved { opacity: 0.55; } #status { min-height: 1.2em; }
</style>
</head>
<body>
<main>
  <section>
    <h1 id="title">Review</h1>
    <p class="muted" id="meta"></p>
    <div class="stage">
      <video id="player" controls preload="metadata"></video>
      <div class="mark" id="mark" hidden aria-hidden="true"><span id="marktext"></span></div>
    </div>
    <p class="muted" id="nomedia" hidden>No review copy has been shared on this link yet.</p>
  </section>
  <aside class="card" aria-label="Comments and approval">
    <label for="name">Your name</label>
    <input id="name" autocomplete="name" maxlength="120">
    <label for="body">Comment at the current time</label>
    <textarea id="body" rows="3" maxlength="2000"></textarea>
    <button id="send" type="button">Add comment</button>
    <div>
      <button id="approve" type="button">Approve</button>
      <button id="changes" type="button" class="secondary">Request changes</button>
    </div>
    <p id="status" role="status" class="muted"></p>
    <h2 class="muted">Comments</h2>
    <ol id="comments"></ol>
  </aside>
</main>
<script nonce="${nonce}">
(() => {
  const TPS = ${TICKS_PER_SECOND};
  const token = location.pathname.split("/").filter(Boolean).pop();
  const api = "/api/v1/review/" + encodeURIComponent(token);
  const $ = (id) => document.getElementById(id);
  const player = $("player");
  const status = (text) => { $("status").textContent = text; };
  const clock = (s) => { const m = Math.floor(s / 60); return m + ":" + String(Math.floor(s % 60)).padStart(2, "0"); };
  const seconds = (c) => c.frame != null && c.fps_num ? (c.frame * (c.fps_den || 1)) / c.fps_num : (c.time_ticks || 0) / TPS;
  $("name").value = localStorage.getItem("kalantra.review.name") || "";

  async function load() {
    const res = await fetch(api);
    if (!res.ok) { status("This review link is invalid, revoked or expired."); document.querySelector("aside").hidden = true; return; }
    const data = await res.json();
    $("title").textContent = (data.project && data.project.name) || "Review";
    $("meta").textContent = (data.label ? data.label + " · " : "") + "link open until " + new Date(data.expires_at).toLocaleDateString();
    if (data.media) {
      if (!player.src) player.src = api + "/media";
      if (!data.allow_download) player.setAttribute("controlsList", "nodownload");
      // A watermark over the player (not burned into the file): the link's label and "review copy".
      if (data.watermark) { $("marktext").textContent = "REVIEW COPY · " + (data.label || ""); $("mark").hidden = false; }
    } else {
      player.hidden = true; $("nomedia").hidden = false;
    }
    const list = $("comments");
    list.replaceChildren();
    for (const c of data.comments) {
      const li = document.createElement("li");
      if (c.resolved) li.className = "resolved";
      const at = document.createElement("button");
      at.type = "button"; at.className = "time secondary"; at.textContent = clock(seconds(c));
      at.setAttribute("aria-label", "Go to " + clock(seconds(c)));
      at.onclick = () => { player.currentTime = seconds(c); player.focus(); };
      const who = document.createElement("strong");
      who.textContent = c.author_name + ": ";
      const text = document.createElement("span");
      text.textContent = c.body;
      li.append(at, who, text);
      list.append(li);
    }
  }

  const named = () => {
    const name = $("name").value.trim();
    if (!name) { status("Enter your name first."); $("name").focus(); return null; }
    localStorage.setItem("kalantra.review.name", name);
    return name;
  };

  $("send").onclick = async () => {
    const name = named(); const body = $("body").value.trim();
    if (!name) return;
    if (!body) { status("Write a comment first."); return; }
    const res = await fetch(api + "/comments", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ author_name: name, body, time_ticks: Math.round((player.currentTime || 0) * TPS) }) });
    status(res.ok ? "Comment added at " + clock(player.currentTime || 0) + "." : "The comment was not saved.");
    if (res.ok) { $("body").value = ""; load(); }
  };

  const decide = (state) => async () => {
    const name = named(); if (!name) return;
    const res = await fetch(api + "/approve", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewer_name: name, status: state, note: $("body").value.trim() }) });
    status(res.ok ? (state === "approved" ? "Approved. Thank you." : "Changes requested.") : "That was not saved.");
  };
  $("approve").onclick = decide("approved");
  $("changes").onclick = decide("changes_requested");
  load();
  setInterval(load, 15000);
})();
</script>
</body>
</html>`;
}
