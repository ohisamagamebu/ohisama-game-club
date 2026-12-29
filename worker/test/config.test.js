import test from "node:test";
import assert from "node:assert/strict";
import { getWorkerConfigurationStatus } from "../src/index.js";

const completeEnv = {
  DISCORD_PUBLIC_KEY: "a".repeat(64),
  DISCORD_BOT_TOKEN: "bot-token",
  ADMIN_REVIEW_CHANNEL_ID: "123456789012345678",
  DATABASE_URL: "postgres://example",
  OTP_PEPPER: "x".repeat(32),
  CLOUDINARY_CLOUD_NAME: "cloud",
  CLOUDINARY_API_KEY: "123456789012345",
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

test("Worker readiness rejects malformed integration identifiers and keys", () => {
  const cases = [
    ["DISCORD_PUBLIC_KEY", "not-a-public-key", "discordPublicKey"],
    ["ADMIN_REVIEW_CHANNEL_ID", "not-a-channel-id", "adminReviewChannel"],
    ["CLOUDINARY_CLOUD_NAME", "invalid cloud name", "cloudinaryCloudName"],
    ["CLOUDINARY_API_KEY", "not-numeric", "cloudinaryApiKey"]
  ];
  for (const [key, value, statusKey] of cases) {
    const status = getWorkerConfigurationStatus({ ...completeEnv, [key]: value });
    assert.equal(status[statusKey], false, key);
  }
});
