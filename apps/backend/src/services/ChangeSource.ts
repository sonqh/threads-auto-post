import mongoose from "mongoose";
import { requireEventSource } from "../config/eventSource.js";
import { log } from "../config/logger.js";
import { Post } from "../models/Post.js";
import { PublishingExecution } from "../models/PublishingExecution.js";
import { ThreadsCredential } from "../models/ThreadsCredential.js";

const collections = {
  [Post.collection.name]: "post",
  [PublishingExecution.collection.name]: "execution",
  [ThreadsCredential.collection.name]: "credential",
} as const;

export interface Change {
  kind: "post" | "execution" | "credential";
  id: string;
  removed: boolean;
  // The update replaced the account, so the previous owner is unknown.
  moved: boolean;
  accountId?: string;
  postId?: string;
  awaitingQueue: boolean;
  // The update touched only delivery bookkeeping, so it creates no new work.
  bookkeeping: boolean;
}

const bookkeeping = ["queuedAt", "commentQueuedAt", "projectedAt", "commentProjectedAt", "updatedAt"];

interface RawChange {
  operationType: string;
  ns?: { coll?: string };
  documentKey?: { _id?: unknown };
  moved?: boolean;
  bookkeeping?: boolean;
  doc?: { threadsAccountId?: unknown; accountId?: unknown; postId?: unknown; state?: string; queuedAt?: unknown };
}

export interface ChangeCursor {
  tryNext(): Promise<unknown>;
  next(): Promise<unknown>;
  close(): Promise<void>;
}

// The server drops content and credentials before a change leaves MongoDB.
async function openCursor(): Promise<ChangeCursor> {
  const db = mongoose.connection.db;
  if (!db) throw new Error("MongoDB is not connected");
  await requireEventSource(db);
  return db.watch([
    { $match: {
      "ns.coll": { $in: Object.keys(collections) },
      operationType: { $in: ["insert", "update", "replace", "delete", "drop", "rename"] },
    } },
    { $project: {
      operationType: 1, "ns.coll": 1, "documentKey._id": 1,
      moved: { $or: [
        { $eq: ["$operationType", "replace"] },
        { $ne: [{ $type: "$updateDescription.updatedFields.threadsAccountId" }, "missing"] },
        { $in: ["threadsAccountId", { $ifNull: ["$updateDescription.removedFields", []] }] },
      ] },
      bookkeeping: { $and: [
        { $eq: ["$operationType", "update"] },
        { $eq: [{ $size: { $ifNull: ["$updateDescription.removedFields", []] } }, 0] },
        { $setIsSubset: [
          { $map: { input: { $objectToArray: { $ifNull: ["$updateDescription.updatedFields", {}] } }, in: "$$this.k" } },
          bookkeeping,
        ] },
      ] },
      "doc.threadsAccountId": "$fullDocument.threadsAccountId", "doc.accountId": "$fullDocument.accountId",
      "doc.postId": "$fullDocument.postId", "doc.state": "$fullDocument.state", "doc.queuedAt": "$fullDocument.queuedAt",
    } },
  ], { fullDocument: "updateLookup" });
}

const text = (value: unknown) => value === undefined || value === null ? undefined : String(value);

function parse(raw: RawChange): Change | undefined {
  const kind = collections[raw.ns?.coll ?? ""];
  if (!kind) return;
  return {
    kind,
    id: text(raw.documentKey?._id) ?? "",
    removed: !["insert", "update", "replace"].includes(raw.operationType),
    moved: Boolean(raw.moved),
    bookkeeping: Boolean(raw.bookkeeping),
    accountId: text(raw.doc?.threadsAccountId ?? raw.doc?.accountId),
    postId: kind === "post" ? text(raw.documentKey?._id) : text(raw.doc?.postId),
    awaitingQueue: kind === "execution" && raw.doc?.state === "QUEUED" && !raw.doc.queuedAt,
  };
}

export interface ChangeListener {
  // The cursor is open. Everything committed from now on arrives, so read a snapshot after this call.
  live(): void;
  change(change: Change): void;
  lost(): void;
}

// REQ-PUSH-003, REQ-WAKE-004. One cursor per process. A reopened cursor starts at the present,
// and live() tells the listener to rebuild from stored state instead of replaying a gap.
export class ChangeSource {
  private cursor?: ChangeCursor;
  private stopped = true;
  private failures = 0;
  private retry?: NodeJS.Timeout;
  private isLive = false;

  constructor(
    private readonly listener: ChangeListener,
    private readonly open: () => Promise<ChangeCursor> = openCursor,
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    mongoose.connection.on("disconnected", this.interrupt);
    void this.run();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    mongoose.connection.off("disconnected", this.interrupt);
    await this.cursor?.close().catch(() => undefined);
  }

  // The driver can wait a long time for a primary. Report the loss immediately.
  readonly interrupt = () => { void this.cursor?.close().catch(() => undefined); };

  private async run() {
    let reason: unknown;
    try {
      const cursor = this.cursor = await this.open();
      // The first poll proves that the server accepted the cursor.
      const first = await cursor.tryNext();
      if (!this.stopped) {
        this.isLive = true;
        this.failures = 0;
        this.listener.live();
        if (first) this.emit(first);
        while (!this.stopped) this.emit(await cursor.next());
      }
    } catch (error: unknown) {
      reason = error;
    }
    await this.cursor?.close().catch(() => undefined);
    this.cursor = undefined;
    if (this.isLive) {
      this.isLive = false;
      this.listener.lost();
    }
    if (this.stopped) return;
    const delay = Math.min(30_000, 1000 * 2 ** this.failures) * (0.5 + Math.random() / 2);
    if (!this.failures++) {
      log.warn("Change stream unavailable", { error: reason instanceof Error ? reason.message : "Cursor closed" });
    }
    this.retry = setTimeout(() => void this.run(), delay);
  }

  private emit(raw: unknown) {
    const change = parse(raw as RawChange);
    if (change) this.listener.change(change);
  }
}
