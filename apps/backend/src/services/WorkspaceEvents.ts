import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { EventResource, WorkspaceEvent } from "../../../../shared/events.js";
import type { Change, ChangeListener } from "./ChangeSource.js";

const maxPendingBytes = 64 * 1024;
const maxTrackedPosts = 100;
const maxClients = 200;
const everything: EventResource[] = ["list", "detail", "calendar", "accounts", "monitoring"];

interface Pending {
  since: number;
  reset: boolean;
  resources: Set<EventResource>;
  // Undefined means that any post can be affected.
  postIds?: Set<string>;
}

interface Client {
  response: ServerResponse;
  accountId?: string;
  accounts: Set<string>;
  sequence: number;
  pending?: Pending;
  flushTimer?: NodeJS.Timeout;
  stallTimer?: NodeJS.Timeout;
}

export interface ClientScope {
  accountId?: string;
  // Accounts whose post IDs this client is allowed to receive.
  accounts: Iterable<string>;
}

// REQ-PUSH-002, REQ-PUSH-004, REQ-PUSH-005
export class WorkspaceEvents implements ChangeListener {
  private readonly clients = new Set<Client>();
  private generation?: string;
  private queueAvailable = false;
  private heartbeat?: NodeJS.Timeout;
  private delayedCheck?: NodeJS.Timeout;
  private lastAwaiting = 0;

  constructor(private readonly limits = { heartbeatMs: 20_000, stallMs: 5000, queueDelayMs: 61_000 }) {}

  get size() { return this.clients.size; }
  get healthy() { return this.generation !== undefined; }
  get health() { return { events: this.healthy, queue: this.queueAvailable }; }

  // Registration is synchronous, so no change can fall between it and the ready event.
  connect(response: ServerResponse, scope: ClientScope): boolean {
    if (this.clients.size >= maxClients) return false;
    const client: Client = { response, accountId: scope.accountId, accounts: new Set(scope.accounts), sequence: 0 };
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    this.clients.add(client);
    response.on("close", () => this.drop(client));
    response.on("error", () => this.drop(client));
    this.heartbeat ??= setInterval(() => {
      for (const each of this.clients) this.write(each, ": keep-alive\n\n");
    }, this.limits.heartbeatMs);
    this.send(client, this.healthy ? "ready" : "degraded");
    return true;
  }

  live() {
    this.generation = randomUUID();
    for (const client of this.clients) {
      this.clearPending(client);
      client.sequence = 0;
      this.send(client, "ready");
    }
  }

  lost() {
    this.generation = undefined;
    for (const client of this.clients) {
      this.clearPending(client);
      this.send(client, "degraded");
    }
  }

  change(change: Change) {
    if (change.kind === "credential") {
      for (const client of this.clients) {
        this.queue(client, ["accounts"]);
        // The next handshake checks the scope again and refuses a removed account.
        if (change.removed && client.accountId === change.id) this.drop(client);
      }
      return;
    }
    if (change.removed || (change.kind === "post" && change.moved)) {
      for (const client of this.clients) this.queue(client, everything, undefined, true);
      return;
    }
    if (change.awaitingQueue) this.checkDelayedLater();
    const resources: EventResource[] = change.kind === "post"
      ? ["list", "calendar", "detail", "monitoring"] : ["detail", "monitoring"];
    for (const client of this.clients) {
      if (client.accountId && client.accountId !== change.accountId) continue;
      const visible = change.accountId !== undefined && client.accounts.has(change.accountId);
      this.queue(client, resources, visible ? change.postId : undefined);
    }
  }

  queueChanged(available = this.queueAvailable) {
    this.queueAvailable = available;
    for (const client of this.clients) this.queue(client, ["monitoring"]);
  }

  close() {
    clearTimeout(this.delayedCheck);
    this.delayedCheck = undefined;
    for (const client of [...this.clients]) this.drop(client);
  }

  private readonly reportDelayed = () => {
    this.queueChanged();
    const remaining = this.lastAwaiting + this.limits.queueDelayMs - Date.now();
    this.delayedCheck = remaining > 0 ? setTimeout(this.reportDelayed, remaining) : undefined;
  };

  // A request that never reaches Redis becomes "delayed" through time alone. No write reports that moment.
  private checkDelayedLater() {
    this.lastAwaiting = Date.now();
    this.delayedCheck ??= setTimeout(this.reportDelayed, this.limits.queueDelayMs);
  }

  private queue(client: Client, resources: EventResource[], postId?: string, reset = false) {
    if (!this.healthy) return;
    const pending = client.pending ??= { since: Date.now(), reset: false, resources: new Set(), postIds: new Set() };
    pending.reset ||= reset;
    for (const resource of resources) pending.resources.add(resource);
    if (resources.includes("detail")) {
      if (postId) pending.postIds?.add(postId);
      else pending.postIds = undefined;
      if (pending.postIds && pending.postIds.size > maxTrackedPosts) pending.reset = true;
    }
    clearTimeout(client.flushTimer);
    const delay = Math.max(0, Math.min(150, pending.since + 500 - Date.now()));
    client.flushTimer = setTimeout(() => this.flush(client), delay);
  }

  private flush(client: Client) {
    const { pending } = client;
    this.clearPending(client);
    if (!pending) return;
    if (pending.reset) this.send(client, "reset");
    else this.send(client, "invalidate", {
      resources: [...pending.resources],
      ...(pending.resources.has("detail") && pending.postIds && { postIds: [...pending.postIds] }),
    });
  }

  private clearPending(client: Client) {
    clearTimeout(client.flushTimer);
    client.pending = undefined;
  }

  private send(client: Client, type: WorkspaceEvent["type"], detail: Pick<WorkspaceEvent, "resources" | "postIds"> = {}) {
    const event: WorkspaceEvent = {
      v: 1, type, generation: this.generation ?? "", sequence: client.sequence++,
      queueAvailable: this.queueAvailable, ...detail,
    };
    this.write(client, `data: ${JSON.stringify(event)}\n\n`);
  }

  private write(client: Client, chunk: string) {
    const { response } = client;
    const flowing = response.write(chunk);
    if (response.writableLength > maxPendingBytes) return this.drop(client);
    if (flowing || client.stallTimer) return;
    client.stallTimer = setTimeout(() => this.drop(client), this.limits.stallMs);
    response.once("drain", () => {
      clearTimeout(client.stallTimer);
      client.stallTimer = undefined;
    });
  }

  private drop(client: Client) {
    if (!this.clients.delete(client)) return;
    this.clearPending(client);
    clearTimeout(client.stallTimer);
    if (!this.clients.size) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    client.response.destroy();
  }
}
