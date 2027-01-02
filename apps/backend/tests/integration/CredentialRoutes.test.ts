import { once } from "node:events";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import credentialsRouter from "../../src/routes/credentials.js";
import { testSetup } from "./setup.js";

describe("credential routes", () => {
  const app = express();
  app.use("/api/credentials", credentialsRouter);
  const server = app.listen(0, "127.0.0.1");
  const create = (threadsUserId: string) => testSetup.createMockCredential({
    threadsUserId, accountName: "Account", clientId: "client", clientSecret: "fake", redirectUri: "http://localhost/callback",
  });
  const remove = async (id: string) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server port missing");
    return fetch(`http://127.0.0.1:${address.port}/api/credentials/${id}`, { method: "DELETE" });
  };

  beforeAll(async () => {
    await testSetup.setup();
    if (!server.listening) await once(server, "listening");
    await ThreadsCredential.deleteMany({});
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await testSetup.teardown();
  });

  it("deletes the account that the accounts screen names by its ID, and no other", async () => {
    const account = await create("17800000000000001");
    const other = await create("17800000000000002");

    expect((await remove(String(account._id))).status).toBe(200);
    expect(await ThreadsCredential.find().distinct("_id")).toEqual([other._id]);
    expect((await remove(String(account._id))).status).toBe(404);
  });

  it("still revokes an account by its Threads user ID", async () => {
    const account = await create("17800000000000003");

    expect((await remove("17800000000000003")).status).toBe(200);
    expect(await ThreadsCredential.findById(account._id)).toMatchObject({ status: "REVOKED" });
  });
});
