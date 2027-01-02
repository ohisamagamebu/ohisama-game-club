import test from "node:test";
import assert from "node:assert/strict";
import { buildWorkerCommandPayload, verifyRegisteredWorkerCommands } from "../src/worker-command-payload.js";
import { commands } from "../src/commands.js";

const legacyNames = [
  "emergency-stop", "emergency-status", "recovery-progress", "incident-create",
  "incident-update", "incident-list", "recovery-report", "recovery-task-create",
  "recovery-task-assign", "recovery-task-list", "recovery-task-history",
  "recovery-task-update", "recovery-task-complete", "recovery-task-test",
  "recovery-task-approve", "emergency-resume-request", "audit-recent",
  "proxy-admin-grant", "proxy-admin-list", "proxy-admin-revoke",
  "backup-run", "backup-list", "backup-verify", "backup-restore-preview",
  "panel", "member-list", "member-create", "member-edit", "member-status",
  "blog-image-cleanup", "blog-stats", "blog-unpublish", "blog-republish",
  "blog-edit", "blog-draft", "blog-draft-edit", "blog-draft-image-add",
  "blog-draft-image-replace", "blog-draft-image-remove", "blog-my-drafts",
  "blog-submit-draft", "blog-submit"
];

test("Worker registrar filters exactly the five legacy-only commands", () => {
  const payload = buildWorkerCommandPayload(legacyNames.map(name => ({ name })));
  assert.equal(payload.length, 37);
  assert.deepEqual(payload.map(command => command.name), legacyNames.filter(name =>
    !["blog-submit", "backup-run", "backup-list", "backup-verify", "backup-restore-preview"].includes(name)
  ));
});

test("Worker registrar refuses unexpected command registry changes", () => {
  assert.throws(() => buildWorkerCommandPayload(legacyNames.slice(1).map(name => ({ name }))), /Expected 37/);
  assert.throws(() => buildWorkerCommandPayload(null), /array/);
});

test("Worker registrar refuses duplicate or unnamed commands before Guild overwrite", () => {
  const duplicate = [...legacyNames.slice(0, -1), legacyNames[0]].map(name => ({ name }));
  assert.throws(() => buildWorkerCommandPayload(duplicate), /Duplicate command names/);
  assert.throws(() => buildWorkerCommandPayload([...legacyNames.slice(0, -1), ""].map(name => ({ name }))), /non-empty name/);
});

test("Worker registrar verifies Discord's returned command set", () => {
  const expected = buildWorkerCommandPayload(legacyNames.map(name => ({ name })));
  assert.equal(verifyRegisteredWorkerCommands(expected, [...expected].reverse()), 37);
  assert.throws(() => verifyRegisteredWorkerCommands(expected, expected.slice(1)), /Missing/);
  assert.throws(() => verifyRegisteredWorkerCommands(expected, [...expected, { name: "backup-run" }]), /Unexpected/);
  assert.throws(() => verifyRegisteredWorkerCommands(expected, [...expected, expected[0]]), /duplicate/);
});

test("Worker registrar stays in sync with the actual Discord command definitions", () => {
  const actualCommands = commands.map(command => command.toJSON());
  const payload = buildWorkerCommandPayload(actualCommands);
  assert.equal(actualCommands.length, 42);
  assert.equal(payload.length, 37);
  assert.deepEqual(payload.map(command => command.name), actualCommands
    .filter(command => !["blog-submit", "backup-run", "backup-list", "backup-verify", "backup-restore-preview"].includes(command.name))
    .map(command => command.name));
});
