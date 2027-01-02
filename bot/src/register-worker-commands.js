import "dotenv/config";
import { commands } from "./commands.js";
import { buildWorkerCommandPayload, verifyRegisteredWorkerCommands } from "./worker-command-payload.js";

const required = ["DISCORD_TOKEN", "DISCORD_APPLICATION_ID", "DISCORD_GUILD_ID"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}

const payload = buildWorkerCommandPayload(commands.map(command => command.toJSON()));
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
const count = verifyRegisteredWorkerCommands(payload, registered);
console.log(`Verified all ${count} Worker-compatible guild commands registered successfully.`);
