import { once } from "node:events";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, requireCredentialsKey } from "../../src/services/credentialSecrets.js";
import { secureStoredCredentials } from "../../src/services/credentialStore.js";
import { ThreadsService } from "../../src/services/ThreadsService.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import credentialsRouter from "../../src/routes/credentials.js";
import { testSetup } from "./setup.js";

describe("credential routes", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/credentials", credentialsRouter);
  const server = app.listen(0, "127.0.0.1");
  const create = (threadsUserId: string) => testSetup.createMockCredential({
    threadsUserId, accountName: "Account", clientId: "client", clientSecret: "fake", redirectUri: "http://localhost/callback",
  });
  const call = async (path: string, method = "GET", body?: object) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server port missing");
    return fetch(`http://127.0.0.1:${address.port}/api/credentials${path}`, {
      method, body: body && JSON.stringify(body), headers: { "Content-Type": "application/json" },
    });
  };
  const remove = (id: string) => call("/" + id, "DELETE");
  const raw = (id: unknown) => ThreadsCredential.collection.findOne({ _id: id as never });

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

  // Covers: REQ-CRED-001, SCN-CRED-001-1
  it("encrypts plain rows once when two processes start together", async () => {
    await ThreadsCredential.deleteMany({});
    const { insertedId } = await ThreadsCredential.collection.insertOne({ threadsUserId: "plain", userId: "admin", accountName: "Plain",
      clientId: "c", clientSecret: "manual-setup", redirectUri: "r", accessToken: "plain-token", status: "ACTIVE" });
    await Promise.all([secureStoredCredentials(), secureStoredCredentials()]);
    const stored = await raw(insertedId);
    expect(stored?.accessToken).toMatch(/^enc:v1:/);
    expect(stored?.clientSecret).toMatch(/^enc:v1:/);
    expect(stored).not.toHaveProperty("refreshToken");
    await secureStoredCredentials();
    expect(await raw(insertedId)).toEqual(stored);

    const credential = (await ThreadsCredential.findById(insertedId))!;
    expect(credential).toMatchObject({ accessToken: "plain-token", clientSecret: "manual-setup" });
    credential.accountName = "Renamed";
    await credential.save();
    expect((await raw(insertedId))?.accessToken).toBe(stored?.accessToken);
    await ThreadsCredential.updateOne({ _id: insertedId }, { accessToken: "second-token" });
    expect(JSON.stringify(await raw(insertedId))).not.toContain("second-token");
    expect((await ThreadsCredential.findById(insertedId))?.accessToken).toBe("second-token");
  });

  // Covers: REQ-CRED-001, SCN-CRED-001-2
  it("refuses a missing or different key and changes no row", async () => {
    await ThreadsCredential.collection.insertOne({ threadsUserId: "later", accessToken: "still-plain", status: "ACTIVE" });
    const before = await ThreadsCredential.collection.find().toArray();
    for (const [key, message] of [["", "openssl"], ["short", "openssl"], ["f".repeat(64), "does not match"]]) {
      vi.stubEnv("CREDENTIALS_KEY", key);
      await expect(secureStoredCredentials()).rejects.toThrow(message);
    }
    vi.unstubAllEnvs();
    expect(await ThreadsCredential.collection.find().toArray()).toEqual(before);
    expect(requireCredentialsKey()).toHaveLength(32);
    const changed = Buffer.from((encryptSecret("x") as string).slice(7), "base64");
    changed[changed.length - 1] ^= 1;
    expect(() => decryptSecret("enc:v1:" + changed.toString("base64"))).toThrow("does not match");
  });

  // Covers: REQ-CRED-002, SCN-CRED-002-1
  it("returns no secret from any account route and lists an expired account", async () => {
    await ThreadsCredential.deleteMany({});
    vi.spyOn(ThreadsService.prototype, "refreshToken").mockResolvedValue(undefined);
    const secrets = { accessToken: "secret-access", refreshToken: "secret-refresh", clientSecret: "secret-client" };
    const setup = await call("/setup", "POST", { accountName: "New", threadsUserId: "1790", ...secrets });
    const { data: { id } } = await setup.clone().json() as { data: { id: string } };
    await ThreadsCredential.updateOne({ _id: id }, { status: "EXPIRED", longLivedAccessToken: "secret-long", clientSecret: "secret-client" });
    const answers = await Promise.all([
      setup, call("/"), call("/1790"), call("/1790/refresh", "POST"), call(`/${id}/default`, "PATCH"),
      call("/", "POST", { threadsUserId: "1790", clientId: "c", ...secrets }),
    ]);
    for (const answer of answers) {
      expect(answer.ok).toBe(true);
      expect(await answer.text()).not.toMatch(/secret-|enc:v1|clientSecret|accessToken|refreshToken/i);
    }
    expect(await (await call("/")).json()).toEqual([expect.objectContaining({ id, status: "EXPIRED", threadsUserId: "1790" })]);
  });
});
