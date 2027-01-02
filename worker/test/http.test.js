import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health endpoint fails closed without exposing secret values", async () => {
  const response = await worker.fetch(new Request("https://worker.example/health"), {});
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, "needs_configuration");
  assert.ok(Object.values(body.configuration).every(value => value === false));
  assert.equal(JSON.stringify(body).includes("secret"), false);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("blog list rejects invalid pagination before database access", async () => {
  for (const query of ["?limit=0", "?limit=51", "?offset=-1", "?offset=1000001", "?limit=1.5"]) {
    const response = await worker.fetch(new Request("https://worker.example/api/blogs" + query), {});
    assert.equal(response.status, 400, query);
    assert.match((await response.json()).error, /limitは1〜50/);
  }
});

test("Discord interactions endpoint rejects methods other than POST", async () => {
  const response = await worker.fetch(new Request("https://worker.example/discord/interactions", {
    method: "GET"
  }), {});
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("CORS only grants the configured official site origin", async () => {
  const allowed = await worker.fetch(new Request("https://worker.example/api/blogs", {
    method: "OPTIONS",
    headers: { Origin: "https://ohisamagamebu.github.io" }
  }), {});
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://ohisamagamebu.github.io");

  const denied = await worker.fetch(new Request("https://worker.example/api/blogs", {
    method: "OPTIONS",
    headers: { Origin: "https://attacker.example" }
  }), {});
  assert.equal(denied.status, 204);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
});
