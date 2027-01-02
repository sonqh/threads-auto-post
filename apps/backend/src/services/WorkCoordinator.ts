import { Types, type FilterQuery, type Model } from "mongoose";
import { log } from "../config/logger.js";
import { Post, PostStatus, type IPost } from "../models/Post.js";
import { PublishingExecution, type PublishingExecutionData } from "../models/PublishingExecution.js";
import { CredentialStatus, ThreadsCredential, type IThreadsCredential } from "../models/ThreadsCredential.js";
import type { Change, ChangeListener } from "./ChangeSource.js";
import { commentPublishingService, retryLimit, type CommentPublishingService } from "./CommentPublishingService.js";
import { publishingService, type PublishingService } from "./PublishingService.js";
import { threadsService } from "./ThreadsService.js";

const pageSize = 50;
const concurrency = 10;
const longestTimer = 2 ** 31 - 1;

type Source = "post" | "execution" | "credential";
const everySource = ["post", "execution", "credential"] as const;

// One kind of due work. The deadline is the stored date in `field`.
interface Lane<T> {
  name: string;
  source: Source;
  model: Model<T>;
  field: string;
  filter: FilterQuery<T>;
  // Time for the process that wrote the row to finish the step itself.
  graceMs?: number;
  // An audit also selects rows whose job should exist, because Redis can lose a job without a signal.
  audit?: FilterQuery<T>;
  // False or an error means that the row still needs work.
  run(row: T): Promise<unknown>;
}
interface Row { _id: unknown; updatedAt?: Date }

interface Retry { lane: string; attempts: number; at: number }

export interface CoordinatorOptions {
  publishing?: PublishingService;
  replies?: CommentPublishingService;
  sweepMs?: number;
}

interface PassOptions {
  audit?: boolean;
  accountId?: string;
  isCurrent?: () => boolean;
  visit(lane: Lane<Row>, row: Row): Promise<unknown>;
}

// REQ-WAKE-001. MongoDB holds every deadline. This class holds one timer for the earliest one.
// Two workers can wake for the same row. The conditional writes in the services pick one winner.
export class WorkCoordinator implements ChangeListener {
  private readonly lanes: Lane<Row>[];
  private readonly heads = new Map<string, number>();
  private readonly retries = new Map<string, Retry>();
  private readonly dirty = new Set<Source>();
  private timer?: NodeJS.Timeout;
  private sweepTimer?: NodeJS.Timeout;
  private auditing = false;
  private queueAvailable = false;
  private running?: Promise<void>;
  // Changes when the source is lost, so a pass that read old state cannot dispatch or arm a timer.
  private epoch = 0;
  private isLive = false;

  constructor(private readonly options: CoordinatorOptions = {}) {
    const publishing = options.publishing ?? publishingService;
    const schedules: Lane<IPost> = {
      name: "schedule", source: "post", model: Post, field: "scheduledAt",
      filter: { status: PostStatus.SCHEDULED, publishingExecutionId: null },
      run: (post) => publishing.accept(post, { occurrenceAt: post.scheduledAt, backoffMs: 5000 }),
    };
    const replies = options.replies ?? commentPublishingService;
    const execution = (
      name: string, field: keyof PublishingExecutionData | "updatedAt",
      lane: Pick<Lane<PublishingExecutionData>, "filter" | "run" | "graceMs" | "audit">,
    ): Lane<PublishingExecutionData> => ({ name, source: "execution", model: PublishingExecution, field, ...lane });
    // REQ-WAKE-002
    const recovery = [
      execution("publish-queue", "updatedAt", {
        graceMs: 2000, filter: { state: "QUEUED", queuedAt: null }, audit: { state: "QUEUED" },
        run: (row) => publishing.resume(row),
      }),
      execution("publish-lease", "leaseUntil", { filter: { state: "RUNNING" }, run: (row) => publishing.resume(row) }),
      execution("publish-result", "finishedAt", {
        graceMs: 5000, filter: { state: { $in: ["SUCCEEDED", "FAILED", "REVIEW"] }, projectedAt: null },
        run: (row) => publishing.project(row),
      }),
      execution("reply-queue", "updatedAt", {
        graceMs: 2000, filter: { commentState: "PENDING", projectedAt: { $ne: null }, commentQueuedAt: null },
        audit: { commentState: "PENDING", projectedAt: { $ne: null } },
        run: (row) => replies.tryQueue(row),
      }),
      execution("reply-lease", "commentLeaseUntil", {
        filter: { commentState: "POSTING" }, run: (row) => replies.tryQueue(row),
      }),
      execution("reply-retry", "commentRetryAt", {
        filter: { commentState: "FAILED", commentAttempts: { $lt: retryLimit } },
        // False means that a manual retry won. That row is no longer due.
        run: async (row) => { await replies.retry(row._id); },
      }),
      execution("reply-result", "updatedAt", {
        graceMs: 5000, filter: { commentState: { $in: ["POSTED", "FAILED", "REVIEW"] }, commentProjectedAt: null },
        run: (row) => replies.syncTerminalState(row),
      }),
    ];
    // REQ-TOK-001. The request can take 30 seconds, so due posts do not wait for it.
    // The stored outcome changes the row, and that change sets the next deadline.
    const tokens: Lane<IThreadsCredential> = {
      name: "token-renewal", source: "credential", model: ThreadsCredential, field: "refreshAt",
      filter: { status: CredentialStatus.ACTIVE },
      run: async (row) => {
        void threadsService.renewDue(row).catch((error: unknown) => log.warn("Token renewal was not stored", {
          accountId: String(row._id), error: error instanceof Error ? error.message : "Unknown error",
        }));
      },
    };
    this.lanes = [schedules, ...recovery, tokens] as unknown as Lane<Row>[];
  }

  get health() { return { events: this.isLive, queue: this.queueAvailable }; }
  get nextWakeAt() { return this.isLive ? this.earliest() : undefined; }

  live() {
    this.epoch++;
    this.isLive = true;
    this.audit();
    this.sweepLater();
  }

  lost() {
    this.epoch++;
    this.isLive = false;
    this.heads.clear();
    this.dirty.clear();
    this.auditing = false;
    clearTimeout(this.timer);
    clearTimeout(this.sweepTimer);
  }

  change(change: Change) {
    if (!change.bookkeeping) this.wake(change.kind);
  }

  // Redis came back, or it reported that a job left the queue without finishing.
  queueChanged(available: boolean, event?: string) {
    const recovered = available && !this.queueAvailable;
    this.queueAvailable = available;
    if (recovered || event === "stalled" || event === "removed") this.audit();
  }

  // Compare every accepted request with the queue, and give deferred rows a new set of attempts.
  private audit() {
    this.auditing = true;
    this.retries.clear();
    this.wake(...everySource);
  }

  // The only repeating read. It repairs a loss that no signal reported. SCN-WAKE-002-3
  private sweepLater() {
    clearTimeout(this.sweepTimer);
    const { epoch } = this;
    this.sweepTimer = setTimeout(() => void (async () => {
      if (this.queueAvailable) {
        this.audit();
        await this.running;
      }
      if (epoch === this.epoch) this.sweepLater();
    })(), this.options.sweepMs ?? 5 * 60_000);
  }

  // REQ-PUSH-005. An operator can ask for the same reconciliation for one account. It never sends directly.
  async repair(accountId: string, dryRun: boolean): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    const delivery = this.lanes.filter((lane) => lane.source !== "credential");
    await this.scan(delivery, Date.now(), { audit: true, accountId, visit: async (lane, row) => {
      counts[lane.name] = (counts[lane.name] ?? 0) + 1;
      if (dryRun) return;
      try {
        if (await lane.run(row) === false) throw new Error("The queue is unavailable");
      } catch (error: unknown) {
        counts.deferred = (counts.deferred ?? 0) + 1;
        log.warn("Repair deferred", {
          lane: lane.name, id: String(row._id), error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    } });
    log.info("Delivery repair", { accountId, dryRun, counts });
    return counts;
  }

  async stop() {
    this.lost();
    await this.running;
  }

  private wake(...sources: Source[]) {
    if (!this.isLive) return;
    for (const source of sources) this.dirty.add(source);
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
      // A signal can arrive after the last check of the loop.
      if (this.dirty.size) this.wake();
    });
  }

  private async drain() {
    while (this.dirty.size) {
      const { epoch } = this;
      const sources = new Set(this.dirty);
      this.dirty.clear();
      try {
        await this.pass(this.lanes.filter((lane) => sources.has(lane.source)), epoch);
      } catch (error: unknown) {
        log.error("Work selection failed", { error: error instanceof Error ? error.message : "Unknown error" });
        if (epoch !== this.epoch) continue;
        this.heads.clear();
        this.auditing = true;
        this.dirty.clear();
        this.defer("select", "select");
      }
    }
    this.arm();
  }

  private async pass(lanes: Lane<Row>[], epoch: number) {
    const now = Date.now();
    const seen = new Set<string>();
    const isCurrent = () => epoch === this.epoch;
    const audit = this.auditing && lanes.length === this.lanes.length;
    if (audit) this.auditing = false;
    await this.scan(lanes, now, { audit, isCurrent, visit: (lane, row) => this.process(lane, row, seen) });
    for (const lane of lanes) {
      const next = await lane.model.findOne({ $and: [lane.filter, { [lane.field]: { $gt: new Date(now - (lane.graceMs ?? 0)) } }] })
        .sort({ [lane.field]: 1, _id: 1 }).select(lane.field);
      if (!isCurrent()) return;
      if (next) this.heads.set(lane.name, (next.get(lane.field) as Date).getTime() + (lane.graceMs ?? 0));
      else this.heads.delete(lane.name);
    }
    // Forget rows that another writer finished, moved or removed.
    const names = new Set(["select", ...lanes.map((lane) => lane.name)]);
    for (const [key, retry] of this.retries) {
      if (names.has(retry.lane) && !seen.has(key)) this.retries.delete(key);
    }
  }

  // Take one page from each lane in turn, so a large backlog in one lane cannot starve the others.
  private async scan(lanes: Lane<Row>[], now: number, { audit, accountId, isCurrent, visit }: PassOptions) {
    let open = lanes.map((lane) => ({ lane, after: undefined as { date: Date; id: unknown } | undefined }));
    while (open.length) {
      const more: typeof open = [];
      for (const { lane, after } of open) {
        const due = new Date(audit ? now : now - (lane.graceMs ?? 0));
        const rows = await lane.model.find({ $and: [
          audit && lane.audit ? lane.audit : lane.filter,
          { [lane.field]: { $lte: due, $type: "date" } },
          accountId === undefined ? {}
            : lane.source === "post" ? { threadsAccountId: new Types.ObjectId(accountId) } : { accountId },
          after ? { $or: [
            { [lane.field]: { $gt: after.date } }, { [lane.field]: after.date, _id: { $gt: after.id } },
          ] } : {},
        ] }).sort({ [lane.field]: 1, _id: 1 }).limit(pageSize);
        const last = rows.at(-1);
        const next = last && { date: last.get(lane.field) as Date, id: last._id };
        for (let i = 0; i < rows.length; i += concurrency) {
          if (isCurrent?.() === false) return;
          await Promise.all(rows.slice(i, i + concurrency).map((row) => visit(lane, row)));
        }
        if (next && rows.length === pageSize) more.push({ lane, after: next });
      }
      open = more;
    }
  }

  private async process(lane: Lane<Row>, row: Row, seen: Set<string>) {
    // An edited row starts again with a fresh set of attempts.
    const key = `${lane.name}:${String(row._id)}:${row.updatedAt?.getTime()}`;
    seen.add(key);
    const retry = this.retries.get(key);
    if (retry && retry.at > Date.now()) return;
    try {
      if (await lane.run(row) === false) throw new Error("The queue did not accept the job");
      this.retries.delete(key);
    } catch (error: unknown) {
      const attempts = this.defer(key, lane.name);
      log.warn("Due work deferred", {
        lane: lane.name, id: String(row._id), attempts, error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  // Five attempts within about a minute. After that, only a new signal tries the row again.
  private defer(key: string, lane: string) {
    const attempts = (this.retries.get(key)?.attempts ?? 0) + 1;
    this.retries.set(key, {
      lane, attempts, at: attempts > 5 ? Infinity : Date.now() + 2000 * 2 ** (attempts - 1) * (0.75 + Math.random() / 2),
    });
    return attempts;
  }

  private earliest() {
    const at = Math.min(...this.heads.values(), ...[...this.retries.values()].map((retry) => retry.at));
    return Number.isFinite(at) ? at : undefined;
  }

  private readonly arm = () => {
    clearTimeout(this.timer);
    const at = this.earliest();
    if (!this.isLive || at === undefined) return;
    const wait = Math.max(0, at - Date.now());
    // A distant date needs several timers, but no query before the date itself.
    this.timer = wait > longestTimer
      ? setTimeout(this.arm, longestTimer)
      : setTimeout(() => this.wake(...everySource), wait);
  };
}
