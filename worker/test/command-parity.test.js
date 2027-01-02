import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const legacySource = readFileSync(new URL("../../bot/src/commands.js", import.meta.url), "utf8");
const workerSource = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const databaseSource = readFileSync(new URL("../src/database.js", import.meta.url), "utf8");

test("every legacy slash command is routed or explicitly accounted for", () => {
  const legacyCommands = [...legacySource.matchAll(/new SlashCommandBuilder\(\)\.setName\(['"]([^'"]+)['"]\)/g)]
    .map((match) => match[1]);
  assert.equal(new Set(legacyCommands).size, legacyCommands.length, "legacy slash command names must be unique");
  assert.equal(legacyCommands.length, 42, "review this audit when the legacy command registry changes");

  const routed = new Set([
    ...[...workerSource.matchAll(/interaction\.data\?\.name\s*===\s*["']([^"']+)["']/g)].map((match) => match[1]),
    ...[...workerSource.matchAll(/interaction\.data\.name\s*===\s*["']([^"']+)["']/g)].map((match) => match[1]),
    ...[...workerSource.matchAll(/command\s*===\s*["']([^"']+)["']/g)].map((match) => match[1]),
    ...[...workerSource.matchAll(/const recoveryCommands\s*=\s*new Set\(\[([\s\S]*?)\]\)/g)]
      .flatMap((match) => [...match[1].matchAll(/["']([^"']+)["']/g)].map((entry) => entry[1])),
    ...[...workerSource.matchAll(/\[([\s\S]*?)\]\.includes\(interaction\.data\?\.name\)/g)]
      .flatMap((match) => [...match[1].matchAll(/["']([^"']+)["']/g)].map((entry) => entry[1])),
    ...[...workerSource.matchAll(/["\']blog-draft-image-(?:add|replace|remove)["\']/g)].map((match) => match[0].slice(1, -1))
  ]);

  const documentedAlternatives = new Map([
    ["blog-submit", "Replaced by /blog-draft followed by /blog-submit-draft."],
    ["backup-run", "Backup is performed by the encrypted GitHub Actions workflow."],
    ["backup-list", "Backup history is managed through GitHub Actions artifacts."],
    ["backup-verify", "Verification is performed by scripts/prisma-backup.mjs verify."],
    ["backup-restore-preview", "Restore preview is documented in docs/PRISMA_POSTGRES_RECOVERY.md."],
  ]);

  const unaccounted = legacyCommands.filter((name) => !routed.has(name) && !documentedAlternatives.has(name));
  const unexpectedlyRouted = [...documentedAlternatives.keys()].filter((name) => routed.has(name));
  assert.deepEqual(unaccounted, [], "new legacy commands need a Worker route or an explicit migration decision");
  assert.deepEqual(unexpectedlyRouted, [], "review documented exceptions when implementing a replacement");

  const directlyHandled = legacyCommands.filter((name) => routed.has(name));
  assert.equal(directlyHandled.length, 37, "review direct Worker command coverage when the registry changes");
});


test("Worker database SQL templates do not escape parameter interpolation", () => {
  assert.doesNotMatch(databaseSource, /\\\\\$\\{/,
    "escaped ${...} inside tagged SQL templates becomes literal SQL instead of a bound parameter");
});
