import type { Attempt } from "../../../shared/desk";
import { WorkspaceEvents } from "../../backend/src/services/WorkspaceEvents.ts";
import { seed, type MockPost } from "./fixtures.ts";

// Everything lives in memory. The mock sends the same events as the API.
export class MockStore {
  readonly accounts;
  readonly posts;
  readonly executions = new Map<string, Attempt>();
  readonly hub = new WorkspaceEvents();
  queueAvailable = true;
  private waiting: (() => void)[] = [];

  constructor(origin: string) {
    ({ accounts: this.accounts, posts: this.posts } = seed(origin));
    this.hub.queueChanged(true);
    this.hub.live();
    for (const post of this.posts) {
      const base = { accountId: post.threadsAccountId, attempt: 1, queuedAt: String(post.createdAt), replyAttempts: 0 };
      const { publishingExecutionId: current, latestPublishedExecutionId: latest } = post;
      if (current) this.executions.set(current, { ...base, id: current, state: post.status === "FAILED" ? "FAILED" : "RUNNING" });
      if (latest) this.executions.set(latest, {
        ...base, id: latest, state: "SUCCEEDED", platformPostId: post.threadsPostId,
        ...(post.commentStatus === "FAILED" && { replyState: "FAILED", replyAttempts: 1 }),
      });
    }
  }

  changed(post?: MockPost, moved = !post) {
    this.hub.change({
      kind: "post", id: post?._id ?? "", postId: post?._id, accountId: post?.threadsAccountId,
      moved, removed: false, awaitingQueue: false, bookkeeping: false,
    });
  }

  removeAccount(id: string) {
    this.hub.change({ kind: "credential", id, moved: false, removed: true, awaitingQueue: false, bookkeeping: false });
  }

  update(post: MockPost, fields: Partial<MockPost> = {}) {
    const owner = post.threadsAccountId;
    Object.assign(post, fields, { _id: post._id, revision: post.revision + 1, updatedAt: new Date().toISOString() });
    this.changed(post, owner !== post.threadsAccountId);
    return post;
  }

  // Accepted work waits here while the simulated queue is down.
  enqueue(work: () => void) {
    if (this.queueAvailable) work();
    else this.waiting.push(work);
  }
  setQueue(available: boolean) {
    this.queueAvailable = available;
    this.hub.queueChanged(available);
    if (available) for (const work of this.waiting.splice(0)) work();
  }
}
