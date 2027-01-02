import { ThreadsCredential, type IThreadsCredential } from "../models/ThreadsCredential.js";
import { decryptSecret, requireCredentialsKey } from "./credentialSecrets.js";

const secrets = ["clientSecret", "accessToken", "refreshToken", "longLivedAccessToken"] as const;

// REQ-CRED-001. The API and the worker both call this before they do any work.
export async function requireMatchingKey() {
  requireCredentialsKey();
  const rows = await ThreadsCredential.collection
    .find({}, { projection: Object.fromEntries(secrets.map((name) => [name, 1])) }).toArray();
  for (const row of rows) for (const name of secrets) decryptSecret(row[name]);
}

// REQ-CRED-002. Name each public field. A new field stays private until someone adds it here.
export function publicCredential(credential: IThreadsCredential) {
  const { accountName, accountDescription, threadsUserId, threadsUserName, isDefault, status,
    expiresAt, lastRefreshedAt, lastError, createdAt, updatedAt } = credential;
  return { id: String(credential._id), accountName, accountDescription, threadsUserId, threadsUserName, isDefault, status,
    expiresAt, lastRefreshedAt, lastError, createdAt, updatedAt };
}
