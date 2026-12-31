// Browser side of the Tantra agent: sends one turn to the gateway and returns
//   { spoken, display, plan }
// The gateway holds the AI credentials; the browser never sees them.

export async function askTantra({ text, mode, project, history, signal }) {
  const res = await fetch("/api/tantra", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, mode, project, history }),
    signal,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Gateway answered ${res.status}`);
    err.code = body.code || "gateway_error";
    throw err;
  }
  return {
    spoken: String(body.spoken || body.display || "Done."),
    display: String(body.display || body.spoken || ""),
    plan: body.plan && Array.isArray(body.plan.steps) && body.plan.steps.length ? body.plan : null,
    provider: body.provider,
  };
}

export async function gatewayHealth() {
  try {
    const res = await fetch("/api/health");
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
