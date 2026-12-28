import {
  checkDatabase,
  getEmergencyStateWorker,
  listIncidentsWorker,
  listPublicBlogs,
  listPublicMembers,
  listRecoveryTasksWorker,
  listWebsiteMembersWorker
} from "../src/database.js";

const url = process.env.PRISMA_TEST_DATABASE_URL;
if (!url) throw new Error("PRISMA_TEST_DATABASE_URL is required.");
const env = { DATABASE_URL: url };

if (!(await checkDatabase(env))) throw new Error("Prisma Postgres connectivity check failed.");
const [members, blogs, allMembers, incidents, tasks, emergency] = await Promise.all([
  listPublicMembers(env),
  listPublicBlogs(env, 5, 0),
  listWebsiteMembersWorker(env, true),
  listIncidentsWorker(env, 5),
  listRecoveryTasksWorker(env, 5),
  getEmergencyStateWorker(env)
]);

if (!Array.isArray(members) || !Array.isArray(blogs) || !Array.isArray(allMembers) ||
    !Array.isArray(incidents) || !Array.isArray(tasks) || !emergency || typeof emergency !== "object") {
  throw new Error("Prisma Postgres smoke test returned an unexpected data shape.");
}

process.stdout.write(JSON.stringify({
  connected: true,
  publicMembers: members.length,
  publicBlogs: blogs.length,
  allMembers: allMembers.length,
  incidents: incidents.length,
  recoveryTasks: tasks.length,
  emergencyStopConfigured: typeof emergency.enabled === "boolean"
}) + "\n");
