import test from "node:test";
import assert from "node:assert/strict";
import { getWorkerConfigurationStatus } from "../src/index.js";

const completeEnv = {
  DISCORD_PUBLIC_KEY: "public-key",
  DISCORD_BOT_TOKEN: "bot-token",
  ADMIN_REVIEW_CHANNEL_ID: "123456789012345678",
  DATABASE_URL: "postgres://example",
  OTP_PEPPER: "x".repeat(32),
  CLOUDINARY_CLOUD_NAME: "cloud",
  CLOUDINARY_API_KEY: "key",
  CLOUDINARY_API_SECRET: "secret"
};

test("Worker readiness requires every production integration secret", () => {
  const status = getWorkerConfigurationStatus(completeEnv);
  assert.ok(Object.values(status).every(Boolean));
});

test("Worker readiness fails closed when a required secret is missing", () => {
  for (const key of Object.keys(completeEnv)) {
    const env = { ...completeEnv };
    delete env[key];
    const status = getWorkerConfigurationStatus(env);
    assert.equal(Object.values(status).every(Boolean), false, key);
  }
});

test("Worker readiness rejects an undersized OTP pepper", () => {
  const status = getWorkerConfigurationStatus({ ...completeEnv, OTP_PEPPER: "too-short" });
  assert.equal(status.otpPepper, false);
});
