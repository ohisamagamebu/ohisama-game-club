import "dotenv/config";
import { commands } from "./commands.js";

const required = ["DISCORD_TOKEN", "DISCORD_APPLICATION_ID", "DISCORD_GUILD_ID"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

const replacedCommands = new Set([
  "blog-submit",
  "backup-run",
  "backup-list",
  "backup-verify",
  "backup-restore-preview"
]);
const payload = commands
  .map(command => command.toJSON())
  .filter(command => !replacedCommands.has(command.name));

if (payload.length !== 37) {
  throw new Error(`Expected 37 Worker-compatible commands, found ${payload.length}. Review command parity before registration.`);
}
if (payload.some(command => replacedCommands.has(command.name))) {
  throw new Error("A legacy-only command would be registered against the Worker.");
}

const endpoint = `https://discord.com/api/v10/applications/${encodeURIComponent(process.env.DISCORD_APPLICATION_ID)}/guilds/${encodeURIComponent(process.env.DISCORD_GUILD_ID)}/commands`;
const response = await fetch(endpoint, {
  method: "PUT",
  headers: {
    authorization: `Bot ${process.env.DISCORD_TOKEN}`,
    "content-type": "application/json"
  },
  body: JSON.stringify(payload)
});
if (!response.ok) {
  const detail = await response.text();
  throw new Error(`Discord command registration failed (${response.status}): ${detail.slice(0, 1000)}`);
}
const registered = await response.json();
console.log(`Registered ${registered.length} Worker-compatible guild commands.`);
