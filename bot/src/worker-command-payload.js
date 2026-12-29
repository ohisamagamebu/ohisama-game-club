const REPLACED_COMMANDS = new Set([
  "blog-submit",
  "backup-run",
  "backup-list",
  "backup-verify",
  "backup-restore-preview"
]);

export function buildWorkerCommandPayload(commands) {
  if (!Array.isArray(commands)) throw new TypeError("Commands must be an array.");
  const names = commands.map(command => command?.name);
  if (names.some(name => typeof name !== "string" || !name)) {
    throw new TypeError("Every command must have a non-empty name.");
  }
  if (new Set(names).size !== names.length) {
    throw new Error("Duplicate command names detected; refusing to overwrite the Guild command registry.");
  }
  const payload = commands.filter(command => !REPLACED_COMMANDS.has(command.name));
  if (payload.length !== 37) {
    throw new Error(`Expected 37 Worker-compatible commands, found ${payload.length}. Review command parity before registration.`);
  }
  if (payload.some(command => REPLACED_COMMANDS.has(command.name))) {
    throw new Error("A legacy-only command would be registered against the Worker.");
  }
  return payload;
}
