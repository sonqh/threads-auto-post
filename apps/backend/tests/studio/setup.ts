import mongoose from "mongoose";
import { Redis } from "ioredis";
import { afterAll, vi } from "vitest";
import { requireEventSource } from "../../src/config/eventSource.js";
import { appConfig } from "../../src/config/env.js";

vi.mock("../../src/adapters/ThreadsAdapter.js", () => ({
  ThreadsAdapter: class {
    constructor() { throw new Error("Live Threads is disabled in Studio tests"); }
  },
}));

const owner = process.env.STUDIO_TEST_ID ?? "";
const uri = appConfig.database.mongodbUri;
const { host, port } = appConfig.redis;
if (!/^[a-f0-9]{12}$/.test(owner) || process.env.NODE_ENV !== "test" ||
    !/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri) ||
    !uri.endsWith(`/studio_test_${owner}?replicaSet=studio&directConnection=true`) ||
    host !== "127.0.0.1" || !Number.isInteger(port) || [6379, 6380].includes(port)) {
  throw new Error("Run test:studio:isolated with disposable targets");
}
const redis = new Redis({ host, port, retryStrategy: () => null });
try {
  if (await redis.get("studio:owner") !== owner) throw new Error("Unexpected Redis target");
} finally {
  redis.disconnect();
}
await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
afterAll(async () => { await mongoose.disconnect(); });
const db = mongoose.connection.db!;
await requireEventSource(db);
if (!await db.collection<{ _id: string }>("isolation").findOne({ _id: owner })) {
  throw new Error("Unexpected MongoDB target");
}
// The guards above prove that this run owns the database. Each file starts empty.
for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
  if (name !== "isolation") await db.collection(name).deleteMany({});
}
