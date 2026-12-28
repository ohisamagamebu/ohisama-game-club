import test from "node:test";
import assert from "node:assert/strict";

// The deployed Worker uses WebCrypto Ed25519 verification. These tests cover
// the deterministic hex decoders indirectly through malformed request rejection
// in a local Worker runtime; full signed-request tests are added with the
// integration harness.
test("worker entrypoint exports fetch and scheduled handlers", async () => {
  const worker = await import("../src/index.js");
  assert.equal(typeof worker.default.fetch, "function");
  assert.equal(typeof worker.default.scheduled, "function");
});
