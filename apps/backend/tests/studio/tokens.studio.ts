import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CredentialStatus, ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { ChangeSource } from "../../src/services/ChangeSource.js";
import { secureStoredCredentials } from "../../src/services/credentialStore.js";
import { ThreadsService } from "../../src/services/ThreadsService.js";
import { afterFailure, afterRenewal, renewalAt } from "../../src/services/tokenRenewal.js";
import { WorkCoordinator } from "../../src/services/WorkCoordinator.js";

const day = 86_400_000;
type Answer = { status: number; data: unknown };
let requests: InternalAxiosRequestConfig[] = [];
let answer: (config: InternalAxiosRequestConfig) => Answer | Promise<Answer>;
const original = axios.defaults.adapter;
const refusal = { status: 400, data: { error: { message: "Token cannot be renewed", code: 190 } } };

beforeAll(async () => { await ThreadsCredential.init(); });
beforeEach(async () => {
  await ThreadsCredential.deleteMany({});
  requests = [];
  axios.defaults.adapter = async (config) => {
    requests.push(config);
    const response = { ...await answer(config), statusText: "", headers: {}, config };
    if (response.status >= 400) throw new AxiosError("Refused", "ERR_BAD_REQUEST", config, null, response);
    return response;
  };
});
afterEach(() => { axios.defaults.adapter = original; });
afterAll(async () => { await postQueue.close(); });

const account = (threadsUserId: string, extra: object = {}) => ThreadsCredential.create({
  threadsUserId, userId: "admin", accountName: threadsUserId, clientId: "c", clientSecret: "s", redirectUri: "r", accessToken: "old-" + threadsUserId, ...extra,
});
async function worker() {
  const coordinator = new WorkCoordinator();
  const changes = new ChangeSource(coordinator);
  changes.start();
  await vi.waitFor(() => expect(coordinator.health.events).toBe(true), 5000);
  return { coordinator, stop: async () => { await changes.stop(); await coordinator.stop(); } };
}
const load = async (id: unknown) => (await ThreadsCredential.findById(id))!;

// Covers: REQ-TOK-001, SCN-TOK-001-1
it("renews at the stored deadline, once, and arms the next one", async () => {
  answer = ({ params }) => ({ status: 200, data: { access_token: "new-" + params.access_token, expires_in: 60 * 86_400 } });
  const { _id: distant } = await account("distant", { expiresAt: new Date(Date.now() + 40 * day) });
  const running = await worker();
  try {
    await vi.waitFor(() => expect(running.coordinator.nextWakeAt).toBeGreaterThan(Date.now() + 29 * day));
    expect(requests).toHaveLength(0);

    const { _id: due } = await account("due", { expiresAt: new Date(Date.now() + 10 * day + 1500), longLivedAccessToken: "long" });
    await vi.waitFor(async () => expect(await load(due)).toMatchObject({ accessToken: "new-long", status: "ACTIVE" }), 5000);
    const renewed = await load(due);
    expect(renewed.longLivedAccessToken).toBeUndefined();
    expect(renewed.refreshAt!.getTime()).toBeGreaterThan(Date.now() + 49 * day);
    // A pasted token has no known expiry, so the worker asks at once.
    const { _id: pasted } = await account("pasted");
    await vi.waitFor(async () => expect((await load(pasted)).accessToken).toBe("new-old-pasted"), 5000);
    await vi.waitFor(() => expect(running.coordinator.nextWakeAt).toBeLessThan(Date.now() + 31 * day));
    expect(requests.map(({ method, url, params }) => [method, url, params.grant_type, params.access_token])).toEqual([
      ["get", "https://graph.threads.net/refresh_access_token", "th_refresh_token", "long"],
      ["get", "https://graph.threads.net/refresh_access_token", "th_refresh_token", "old-pasted"],
    ]);
    expect((await load(distant)).accessToken).toBe("old-distant");
  } finally { await running.stop(); }
});

// Covers: REQ-TOK-001, SCN-TOK-001-2
it("keeps a failing account active until its token expires", async () => {
  answer = () => refusal;
  const { _id } = await account("failing", { expiresAt: new Date(Date.now() + 2000) });
  const running = await worker();
  try {
    await vi.waitFor(async () => expect(await load(_id)).toMatchObject({ status: "ACTIVE", errorCount: 1, lastError: "Token cannot be renewed" }));
    await vi.waitFor(async () => expect(await load(_id)).toMatchObject({ status: "EXPIRED", errorCount: 2 }), 5000);
    expect((await load(_id)).refreshAt).toBeUndefined();
    expect(requests).toHaveLength(2);
  } finally { await running.stop(); }
});

// Covers: REQ-TOK-001, SCN-TOK-001-3
it("keeps a token that the operator saved during a renewal", async () => {
  for (const outcome of [{ status: 200, data: { access_token: "late", expires_in: 1000 } }, refusal]) {
    await ThreadsCredential.deleteMany({});
    const { _id } = await account("replaced");
    answer = async () => {
      const row = await load(_id);
      row.accessToken = "pasted";
      await row.save();
      return outcome;
    };
    await new ThreadsService().renewDue(await load(_id));
    expect(await load(_id)).toMatchObject({ accessToken: "pasted", errorCount: 0, status: "ACTIVE" });
  }
});

// Covers: REQ-TOK-001
it("gives accounts of an older release a deadline and never loops on a short lifetime", async () => {
  await ThreadsCredential.collection.insertMany([
    { threadsUserId: "1", accessToken: "a", status: CredentialStatus.ACTIVE, expiresAt: new Date(Date.now() + 30 * day) },
    { threadsUserId: "2", accessToken: "b", status: CredentialStatus.ACTIVE },
    { threadsUserId: "3", accessToken: "c", status: CredentialStatus.REVOKED },
  ]);
  await secureStoredCredentials();
  const [first, second, third] = await ThreadsCredential.find().sort({ threadsUserId: 1 });
  expect(first.refreshAt).toEqual(new Date(first.expiresAt!.getTime() - 10 * day));
  expect(second.refreshAt!.getTime()).toBeLessThanOrEqual(Date.now());
  expect(third.refreshAt).toBeUndefined();

  const now = Date.now();
  const at = (ms: number) => new Date(now + ms);
  expect(renewalAt(at(day), now)).toEqual(at(0));
  expect(afterRenewal(at(5 * day), now)).toEqual(at(day));
  expect(afterRenewal(at(3_600_000), now)).toEqual(at(3_600_000));
  expect(afterFailure(true, undefined, now)).toEqual(at(3_600_000));
  expect(afterFailure(false, at(1000), now)).toEqual(at(1000));
});
