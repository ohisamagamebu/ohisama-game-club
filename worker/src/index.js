const MAX_CLOCK_SKEW_SECONDS = 5 * 60;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });
}

function fromHex(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function fromHexSignature(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{128}$/i.test(value)) return null;
  const bytes = new Uint8Array(64);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function verifyDiscordRequest(request, rawBody, publicKeyHex) {
  const publicKey = fromHex(publicKeyHex);
  const signature = fromHexSignature(request.headers.get("X-Signature-Ed25519"));
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!publicKey || !signature || !timestamp || !/^\d{1,16}$/.test(timestamp)) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > MAX_CLOCK_SKEW_SECONDS) return false;

  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message);
  } catch {
    return false;
  }
}

async function handleDiscordInteraction(request, env) {
  const rawBody = await request.text();
  if (!(await verifyDiscordRequest(request, rawBody, env.DISCORD_PUBLIC_KEY))) {
    return json({ error: "Invalid Discord request signature." }, 401);
  }

  let interaction;
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  // Discord endpoint validation handshake.
  if (interaction.type === 1) return json({ type: 1 });

  // Command and component handlers are added in the migration stages.
  // Never acknowledge an action as completed until its database transaction succeeds.
  return json({
    type: 4,
    data: {
      content: "現在システム移行中です。操作はまだ受け付けていません。",
      flags: 64
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      const configured = Boolean(env.DISCORD_PUBLIC_KEY && env.DATABASE_URL);
      return json({
        status: configured ? "configured" : "needs_configuration",
        discordEndpoint: Boolean(env.DISCORD_PUBLIC_KEY),
        database: Boolean(env.DATABASE_URL),
        note: "Configuration presence only; connectivity and feature readiness are not yet verified."
      }, configured ? 200 : 503, { "cache-control": "no-store" });
    }

    if (url.pathname === "/discord/interactions" && request.method === "POST") {
      return handleDiscordInteraction(request, env);
    }

    if (url.pathname === "/discord/interactions") {
      return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
    }

    return json({ error: "Not Found" }, 404);
  },

  async scheduled(_event, _env, _ctx) {
    // Scheduled publishing, backup retention and recovery monitoring will be
    // migrated here after their database operations are made Worker-compatible.
  }
};
