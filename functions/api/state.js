// functions/api/state.js

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, max-age=0",
};

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB safety cap (KV supports up to 25 MiB)

function getKvKey(request) {
  const url = new URL(request.url);
  const rawProfile = url.searchParams.get("profile") || "default";
  const safeProfile = rawProfile.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "default";
  return `vocab_recall_trainer_v4:${safeProfile}`;
}

function checkAuth(request, env) {
  // Optional: set SYNC_TOKEN in Cloudflare Pages Environment Variables to lock access
  if (!env.SYNC_TOKEN) return null;

  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  if (token !== env.SYNC_TOKEN) {
    return new Response(
      JSON.stringify({ ok: false, error: "Unauthorized: invalid or missing SYNC_TOKEN" }),
      { status: 401, headers: JSON_HEADERS }
    );
  }
  return null;
}

function checkBinding(env) {
  if (!env.VOCAB_GYM_KV) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "KV binding 'VOCAB_GYM_KV' is missing. Add it in wrangler.toml or Pages Settings > Bindings.",
      }),
      { status: 500, headers: JSON_HEADERS }
    );
  }
  return null;
}

// GET /api/state?profile=default
export async function onRequestGet(context) {
  const { request, env } = context;

  const bindingErr = checkBinding(env);
  if (bindingErr) return bindingErr;

  const authErr = checkAuth(request, env);
  if (authErr) return authErr;

  const kvKey = getKvKey(request);
  const raw = await env.VOCAB_GYM_KV.get(kvKey, "text");

  if (!raw) {
    return new Response(
      JSON.stringify({ ok: true, key: kvKey, updatedAt: 0, state: null }),
      { status: 200, headers: JSON_HEADERS }
    );
  }

  try {
    const parsed = JSON.parse(raw);
    return new Response(
      JSON.stringify({
        ok: true,
        key: kvKey,
        updatedAt: parsed.updatedAt || 0,
        state: parsed.state ?? parsed,
      }),
      { status: 200, headers: JSON_HEADERS }
    );
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "Stored KV JSON could not be parsed." }),
      { status: 500, headers: JSON_HEADERS }
    );
  }
}

// Shared writer for PUT and POST (POST supports tab-unload flushes)
async function saveState(context) {
  const { request, env } = context;

  const bindingErr = checkBinding(env);
  if (bindingErr) return bindingErr;

  const authErr = checkAuth(request, env);
  if (authErr) return authErr;

  const bodyText = await request.text();
  if (!bodyText) {
    return new Response(
      JSON.stringify({ ok: false, error: "Empty request body." }),
      { status: 400, headers: JSON_HEADERS }
    );
  }

  if (bodyText.length > MAX_BYTES) {
    return new Response(
      JSON.stringify({ ok: false, error: "Payload exceeds 5 MB limit." }),
      { status: 413, headers: JSON_HEADERS }
    );
  }

  let incoming;
  try {
    incoming = JSON.parse(bodyText);
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "Invalid JSON payload." }),
      { status: 400, headers: JSON_HEADERS }
    );
  }

  const statePayload = incoming && typeof incoming === "object" && "state" in incoming
    ? incoming.state
    : incoming;

  if (!statePayload || typeof statePayload !== "object") {
    return new Response(
      JSON.stringify({ ok: false, error: "State must be a valid JSON object." }),
      { status: 400, headers: JSON_HEADERS }
    );
  }

  const kvKey = getKvKey(request);
  const updatedAt = Date.now();
  const envelope = JSON.stringify({ updatedAt, state: statePayload });

  await env.VOCAB_GYM_KV.put(kvKey, envelope);

  return new Response(
    JSON.stringify({ ok: true, key: kvKey, updatedAt }),
    { status: 200, headers: JSON_HEADERS }
  );
}

export async function onRequestPut(context) {
  return saveState(context);
}

export async function onRequestPost(context) {
  return saveState(context);
}

// DELETE /api/state?profile=default
export async function onRequestDelete(context) {
  const { request, env } = context;

  const bindingErr = checkBinding(env);
  if (bindingErr) return bindingErr;

  const authErr = checkAuth(request, env);
  if (authErr) return authErr;

  const kvKey = getKvKey(request);
  await env.VOCAB_GYM_KV.delete(kvKey);

  return new Response(
    JSON.stringify({ ok: true, deleted: kvKey }),
    { status: 200, headers: JSON_HEADERS }
  );
}
