import axios from "axios";
import {
  ThreadsCredential,
  IThreadsCredential,
  CredentialStatus,
} from "../models/ThreadsCredential.js";
import { log } from "../config/logger.js";
import { afterFailure, afterRenewal } from "./tokenRenewal.js";

interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
}

interface MeResponse {
  id: string;
  username: string;
  name?: string;
}

// Shared by every instance, because callers create their own.
// The value is the reason of a failed renewal.
const refreshes = new Map<string, Promise<string | undefined>>();

const renewed = ["accessToken", "longLivedAccessToken", "refreshToken", "expiresAt", "longLivedExpiresAt", "refreshAt",
  "lastRefreshedAt", "errorCount", "lastError", "status"] as const;

export class ThreadsService {
  private apiVersion: string = "v1.0";
  private baseUrl: string = `https://graph.threads.net/${this.apiVersion}`;
  private tokenUrl: string = "https://graph.threads.net/access_token";
  private refreshUrl: string = "https://graph.threads.net/refresh_access_token";

  /**
   * Exchange authorization code for access token (OAuth callback)
   */
  async exchangeCodeForToken(
    clientId: string,
    clientSecret: string,
    code: string,
    redirectUri: string
  ): Promise<{ accessToken: string; userId: string; userName: string }> {
    try {
      // Step 1: Exchange code for short-lived token
      const tokenResponse = await axios.post(this.tokenUrl, {
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code,
      });

      const shortLivedToken = tokenResponse.data.access_token;

      // Step 2: Exchange short-lived token for long-lived token
      const longLivedResponse = await axios.post(this.tokenUrl, {
        grant_type: "th_exchange_token",
        client_secret: clientSecret,
        access_token: shortLivedToken,
      });

      const longLivedToken = longLivedResponse.data.access_token;
      const expiresIn = longLivedResponse.data.expires_in || 5184000; // 60 days default

      // Step 3: Get user info
      const meResponse = await axios.get<MeResponse>(`${this.baseUrl}/me`, {
        params: { access_token: longLivedToken },
      });

      const userId = meResponse.data.id;
      const userName = meResponse.data.username;

      // Step 4: Save credentials
      await this.saveCredential({
        clientId,
        clientSecret,
        redirectUri,
        accessToken: longLivedToken,
        threadsUserId: userId,
        threadsUserName: userName,
        expiresAt: new Date(Date.now() + expiresIn * 1000),
        scope: ["threads_basic_access", "threads_manage_metadata"],
        status: CredentialStatus.ACTIVE,
        errorCount: 0,
      });

      return {
        accessToken: longLivedToken,
        userId,
        userName,
      };
    } catch (error) {
      const message = this.extractErrorMessage(error);
      throw new Error(`Failed to exchange code for token: ${message}`);
    }
  }

  /**
   * Renew the token of one account and load the result into the given document.
   * Concurrent callers for one account share a single request. REQ-WAKE-003
   */
  async refreshToken(credential: IThreadsCredential): Promise<void> {
    const failure = await this.renew(credential);
    const current = await ThreadsCredential.findById(credential._id);
    if (current) {
      for (const field of renewed) credential.set(field, current.get(field));
    }
    if (failure) throw new Error(`Failed to refresh token: ${failure}`);
  }

  /**
   * The worker calls this at the stored deadline. The outcome and the next deadline are in MongoDB. REQ-TOK-001
   */
  async renewDue(credential: IThreadsCredential): Promise<void> {
    const failure = await this.renew(credential);
    const fields = { accountId: String(credential._id) };
    if (failure) log.warn("Token renewal failed", { ...fields, reason: failure });
    else log.info("Token renewed", fields);
  }

  private renew(credential: IThreadsCredential) {
    const id = String(credential._id);
    const running = refreshes.get(id) ?? this.requestRefresh(credential).finally(() => refreshes.delete(id));
    refreshes.set(id, running);
    return running;
  }

  private async requestRefresh(credential: IThreadsCredential): Promise<string | undefined> {
    // Match the stored ciphertext, so that a token which the operator saved meanwhile stays. SCN-TOK-001-3
    const stored = (field: string): unknown => credential.get(field, null, { getters: false }) ?? null;
    const same = { _id: credential._id, accessToken: stored("accessToken"), longLivedAccessToken: stored("longLivedAccessToken") };
    try {
      const { data } = await axios.get<Partial<TokenResponse>>(this.refreshUrl, {
        params: { grant_type: "th_refresh_token", access_token: credential.longLivedAccessToken || credential.accessToken },
        timeout: 30_000,
      });
      if (!data.access_token) throw new Error("Threads returned no token");
      const expiresAt = new Date(Date.now() + (data.expires_in || 5184000) * 1000);
      await ThreadsCredential.updateOne(same, {
        $set: { accessToken: data.access_token, expiresAt, refreshAt: afterRenewal(expiresAt), lastRefreshedAt: new Date(),
          errorCount: 0, status: CredentialStatus.ACTIVE },
        $unset: { longLivedAccessToken: 1, longLivedExpiresAt: 1, refreshToken: 1, lastError: 1 },
      });
      return undefined;
    } catch (error) {
      const lastError = this.extractErrorMessage(error);
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const { expiresAt } = credential;
      const expired = expiresAt && expiresAt.getTime() <= Date.now();
      await ThreadsCredential.updateOne(same, {
        $inc: { errorCount: 1 },
        ...(expired
          ? { $set: { lastError, status: CredentialStatus.EXPIRED }, $unset: { refreshAt: 1 } }
          : { $set: { lastError, refreshAt: afterFailure(!status || status === 429 || status >= 500, expiresAt) } }),
      });
      return lastError;
    }
  }

  /**
   * Get credential by MongoDB ID
   */
  async getCredentialById(
    credentialId: string
  ): Promise<IThreadsCredential | null> {
    try {
      const credential = await ThreadsCredential.findById(credentialId);
      return credential;
    } catch (error) {
      console.error(`Failed to get credential ${credentialId}:`, error);
      return null;
    }
  }

  /**
   * Get the accounts that the operator uses or has to repair. REQ-CRED-002
   */
  async getAllCredentials(): Promise<IThreadsCredential[]> {
    return ThreadsCredential.find({
      status: { $in: [CredentialStatus.ACTIVE, CredentialStatus.EXPIRED] },
    }).sort({ createdAt: -1 });
  }

  /**
   * Save or update credential
   */
  async saveCredential(
    data: Partial<IThreadsCredential>
  ): Promise<IThreadsCredential> {
    const existingCredential = await ThreadsCredential.findOne({
      threadsUserId: data.threadsUserId,
    });

    if (existingCredential) {
      Object.assign(existingCredential, data);
      return existingCredential.save();
    }

    const credential = new ThreadsCredential(data);
    return credential.save();
  }

  /**
   * Revoke credential
   */
  async revokeCredential(threadsUserId: string): Promise<void> {
    const credential = await ThreadsCredential.findOne({
      threadsUserId,
    });

    if (credential) {
      credential.status = CredentialStatus.REVOKED;
      await credential.save();
    }
  }

  /**
   * Verify credential is valid by calling Threads API
   */
  async verifyCredential(credential: IThreadsCredential): Promise<boolean> {
    try {
      const response = await axios.get<MeResponse>(`${this.baseUrl}/me`, {
        params: { access_token: credential.accessToken },
        timeout: 5000,
      });

      return response.data.id === credential.threadsUserId;
    } catch (error) {
      return false;
    }
  }

  /**
   * Extract error message from various error types
   */
  /**
   * Generate OAuth authorization URL
   */
  getOAuthUrl(redirectUri: string): string {
    const clientId = process.env.THREADS_CLIENT_ID;
    if (!clientId) {
      throw new Error("THREADS_CLIENT_ID is not configured");
    }

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "threads_basic_access,threads_manage_metadata",
    });

    return `https://threads.net/oauth/authorize?${params.toString()}`;
  }

  private extractErrorMessage(error: unknown): string {
    if (axios.isAxiosError(error)) {
      // Threads reports an object with a message. The OAuth routes report plain text.
      const data = error.response?.data;
      return String(data?.error_description || data?.error?.message || data?.error || error.message);
    }
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }
}

export const threadsService = new ThreadsService();
