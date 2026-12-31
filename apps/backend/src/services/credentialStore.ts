import { log } from "../config/logger.js";
import { CredentialStatus, ThreadsCredential, type IThreadsCredential } from "../models/ThreadsCredential.js";
import { decryptSecret, encryptSecret, isEncrypted, requireCredentialsKey } from "./credentialSecrets.js";
import { renewalAt } from "./tokenRenewal.js";

const secrets = ["clientSecret", "accessToken", "refreshToken", "longLivedAccessToken"] as const;

// REQ-CRED-001. The API and the worker both call this before they do any work.
// Each write names the plain value that it replaces, so two processes cannot encrypt it twice.
export async function secureStoredCredentials() {
  requireCredentialsKey();
  const rows = await ThreadsCredential.collection
    .find({}, { projection: Object.fromEntries(secrets.map((name) => [name, 1])) }).toArray();
  // Check every row before the first write.
  for (const row of rows) for (const name of secrets) decryptSecret(row[name]);
  let count = 0;
  for (const row of rows) {
    for (const name of secrets) {
      const value: unknown = row[name];
      if (typeof value !== "string" || !value || isEncrypted(value)) continue;
      const { modifiedCount } = await ThreadsCredential.collection
        .updateOne({ _id: row._id, [name]: value }, { $set: { [name]: encryptSecret(value) } });
      count += modifiedCount;
    }
  }
  if (count) log.info("Encrypted stored account secrets", { count });
  // REQ-TOK-001. Accounts from an older release have no deadline yet.
  for (const { _id, expiresAt } of await ThreadsCredential.find({ status: CredentialStatus.ACTIVE, refreshAt: null }, "expiresAt").lean()) {
    await ThreadsCredential.updateOne({ _id, refreshAt: null }, { refreshAt: renewalAt(expiresAt) });
  }
}

// REQ-CRED-002. Name each public field. A new field stays private until someone adds it here.
export function publicCredential(credential: IThreadsCredential) {
  const { accountName, accountDescription, threadsUserId, threadsUserName, isDefault, status,
    expiresAt, lastRefreshedAt, lastError, createdAt, updatedAt } = credential;
  return { id: String(credential._id), accountName, accountDescription, threadsUserId, threadsUserName, isDefault, status,
    expiresAt, lastRefreshedAt, lastError, createdAt, updatedAt };
}
