import type { FilterQuery, Model } from "mongoose";
import { log } from "../config/logger.js";
import { Post, PostStatus, type IPost } from "../models/Post.js";
import type { Change, ChangeListener } from "./ChangeSource.js";
import { publishingService, type PublishingService } from "./PublishingService.js";

const pageSize = 50;
const concurrency = 10;
const longestTimer = 2 ** 31 - 1;

type Source = "post" | "execution";

// One kind of due work. The deadline is the stored date in `field`.
interface Lane<T> {
  name: string;
  source: Source;
  model: Model<T>;
  field: string;
  filter: FilterQuery<T>;
  run(row: T): Promise<unknown>;
}
interface Row { _id: unknown; updatedAt?: Date }

interface Retry { lane: string; attempts: number; at: number }

export interface CoordinatorOptions {
  // Observation reports the work that is due and never reserves, queues or changes it.
  observe?: (lane: string, id: string) => void;
  publishing?: PublishingService;
}

// REQ-WAKE-001. MongoDB holds every deadline. This class holds one timer for the earliest one.
// Two workers can wake for the same row. The conditional writes in the services pick one winner.
export class WorkCoordinator implements ChangeListener {
  private readonly lanes: Lane<Row>[];
  private readonly heads = new Map<string, number>();
  private readonly retries = new Map<string, Retry>();
  private readonly dirty = new Set<Source>();
  private timer?: NodeJS.Timeout;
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
    this.lanes = [schedules as unknown as Lane<Row>];
  }

  get nextWakeAt() { return this.isLive ? this.earliest() : undefined; }

  live() {
    this.epoch++;
    this.isLive = true;
    this.retries.clear();
    this.wake("post", "execution");
  }

  lost() {
    this.epoch++;
    this.isLive = false;
    this.heads.clear();
    this.dirty.clear();
    clearTimeout(this.timer);
  }

  change(change: Change) {
    if (change.kind !== "credential") this.wake(change.kind);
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
        this.defer("select", "select");
      }
    }
    this.arm();
  }

  // Take one page from each lane in turn, so a large backlog in one lane cannot starve the others.
  private async pass(lanes: Lane<Row>[], epoch: number) {
    const now = Date.now();
    const seen = new Set<string>();
    let open = lanes.map((lane) => ({ lane, after: undefined as { date: Date; id: unknown } | undefined }));
    while (open.length) {
      const more: typeof open = [];
      for (const cursor of open) {
        const { lane, after } = cursor;
        const rows = await lane.model.find({ $and: [lane.filter, {
          [lane.field]: { $lte: new Date(now), $type: "date" },
          ...(after && { $or: [
            { [lane.field]: { $gt: after.date } }, { [lane.field]: after.date, _id: { $gt: after.id } },
          ] }),
        }] }).sort({ [lane.field]: 1, _id: 1 }).limit(pageSize);
        for (let i = 0; i < rows.length; i += concurrency) {
          if (epoch !== this.epoch) return;
          await Promise.all(rows.slice(i, i + concurrency).map((row) => this.process(lane, row, seen)));
        }
        const last = rows.at(-1);
        if (last && rows.length === pageSize) {
          more.push({ lane, after: { date: last.get(lane.field) as Date, id: last._id } });
        }
      }
      open = more;
    }
    for (const lane of lanes) {
      const next = await lane.model.findOne({ $and: [lane.filter, { [lane.field]: { $gt: new Date(now) } }] })
        .sort({ [lane.field]: 1, _id: 1 }).select(lane.field);
      if (epoch !== this.epoch) return;
      if (next) this.heads.set(lane.name, (next.get(lane.field) as Date).getTime());
      else this.heads.delete(lane.name);
    }
    // Forget rows that another writer finished, moved or removed.
    const names = new Set(["select", ...lanes.map((lane) => lane.name)]);
    for (const [key, retry] of this.retries) {
      if (names.has(retry.lane) && !seen.has(key)) this.retries.delete(key);
    }
  }

  private async process(lane: Lane<Row>, row: Row, seen: Set<string>) {
    // An edited row starts again with a fresh set of attempts.
    const key = `${lane.name}:${String(row._id)}:${row.updatedAt?.getTime()}`;
    seen.add(key);
    if (this.options.observe) return this.options.observe(lane.name, String(row._id));
    const retry = this.retries.get(key);
    if (retry && retry.at > Date.now()) return;
    try {
      await lane.run(row);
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
      : setTimeout(() => this.wake("post", "execution"), wait);
  };
}
