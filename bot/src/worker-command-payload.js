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

export function verifyRegisteredWorkerCommands(expected, registered) {
  if (!Array.isArray(expected) || !Array.isArray(registered)) {
    throw new TypeError("Expected and registered commands must be arrays.");
  }
  const expectedNames = expected.map(command => command?.name);
  const registeredNames = registered.map(command => command?.name);
  if (expectedNames.some(name => typeof name !== "string" || !name) ||
      registeredNames.some(name => typeof name !== "string" || !name)) {
    throw new TypeError("Registered commands must all have non-empty names.");
  }
  if (new Set(registeredNames).size !== registeredNames.length) {
    throw new Error("Discord returned duplicate registered command names.");
  }
  const expectedSet = new Set(expectedNames);
  const registeredSet = new Set(registeredNames);
  const missing = expectedNames.filter(name => !registeredSet.has(name));
  const unexpected = registeredNames.filter(name => !expectedSet.has(name));
  if (missing.length || unexpected.length || registeredNames.length !== expectedNames.length) {
    throw new Error(`Discord command registration mismatch. Missing: ${missing.join(", ") || "none"}. Unexpected: ${unexpected.join(", ") || "none"}.`);
  }
  return registeredNames.length;
}
