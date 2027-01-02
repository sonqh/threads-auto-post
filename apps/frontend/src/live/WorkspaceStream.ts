import { announce, sessionEnded, sessionRestored } from "../session/session";
import type { EventResource, WorkspaceEvent } from "../../../../shared/events";

// connecting: no answer yet. live: the stream is open and every visible read succeeded.
// stale: the data was live and can now be old. unavailable: the server offers no live updates.
export type LiveStatus = "connecting" | "live" | "stale" | "unavailable" | "forbidden";
export interface LiveState {
  status: LiveStatus;
  lastSync?: Date;
  queueAvailable?: boolean;
}
export interface Reader {
  resources: readonly EventResource[];
  // Limits detail events to one post.
  postId?: string;
  // Resolve to false when the read failed. The previous data stays on screen.
  load: (signal: AbortSignal) => Promise<boolean>;
  // The first read already happened elsewhere. Wait for the next event.
  loaded?: boolean;
}
interface Entry extends Reader { dirty: boolean; failed: boolean; request?: AbortController }

const silenceMs = 60_000; // The server sends a comment every 20 seconds.
const answerMs = 2000;
const longAbsenceMs = 5 * 60_000;

// REQ-PUSH-001, REQ-PUSH-002, REQ-PUSH-003. One instance per mounted workspace.
// No timer in this class reads business data. Timers only reopen a lost connection.
export class WorkspaceStream {
  private state: LiveState = { status: "connecting" };
  private readonly listeners = new Set<() => void>();
  private readonly entries = new Set<Entry>();
  private connection?: AbortController;
  // Null means that the scope is not known yet.
  private scope: string | undefined | null = null;
  private started = false;
  private answered = false;
  private generation?: string;
  private sequence = 0;
  private wasLive = false;
  private failures = 0;
  private hiddenAt?: number;
  private retry?: number;
  private silence?: number;
  private answer?: number;

  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start() {
    this.started = true;
    window.addEventListener("online", this.reconnect);
    window.addEventListener(sessionRestored, this.reconnect);
    window.addEventListener("pageshow", this.restored);
    document.addEventListener("resume", this.reconnect);
    document.addEventListener("visibilitychange", this.visibility);
    this.connect();
  }

  stop() {
    this.started = false;
    window.removeEventListener("online", this.reconnect);
    window.removeEventListener(sessionRestored, this.reconnect);
    window.removeEventListener("pageshow", this.restored);
    document.removeEventListener("resume", this.reconnect);
    document.removeEventListener("visibilitychange", this.visibility);
    this.disconnect();
  }

  setScope(scope: string | undefined | null) {
    if (scope === this.scope) return;
    this.scope = scope;
    this.wasLive = false;
    this.failures = 0;
    this.update({ status: "connecting" });
    this.connect();
  }

  register(reader: Reader) {
    const entry: Entry = { ...reader, dirty: !reader.loaded, failed: false };
    this.entries.add(entry);
    if (this.answered) this.read(entry);
    return () => {
      this.entries.delete(entry);
      entry.request?.abort();
    };
  }

  // The operator asked for current data. This also ends a wait for the next connection attempt.
  readonly refresh = () => {
    if (this.generation) this.readAll();
    else {
      this.reconnect();
      this.readAll();
    }
  };

  private readonly reconnect = () => { this.failures = 0; this.connect(); };
  private readonly restored = (event: PageTransitionEvent) => { if (event.persisted) this.reconnect(); };
  private readonly visibility = () => {
    if (document.hidden) {
      this.hiddenAt = Date.now();
      return;
    }
    const away = Date.now() - (this.hiddenAt ?? Date.now());
    this.hiddenAt = undefined;
    if (away > longAbsenceMs) this.reconnect();
    else for (const entry of this.entries) this.read(entry);
  };

  private update(change: Partial<LiveState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private disconnect() {
    this.connection?.abort();
    this.connection = undefined;
    this.generation = undefined;
    this.answered = false;
    clearTimeout(this.retry);
    clearTimeout(this.silence);
    clearTimeout(this.answer);
  }

  private connect() {
    this.disconnect();
    if (!this.started || this.scope === null) return;
    const connection = this.connection = new AbortController();
    // Show data even when the stream needs a long time to answer.
    this.answer = window.setTimeout(() => this.firstReads(), answerMs);
    void this.open(connection).then(
      (permanent) => { if (this.connection === connection) this.lost(permanent); },
      () => { if (this.connection === connection) this.lost(); },
    );
  }

  // Resolves when the connection ends. The value names a refusal that a new attempt cannot change.
  private async open({ signal }: AbortController): Promise<LiveStatus | undefined> {
    this.listen();
    const query = this.scope ? `?accountId=${encodeURIComponent(this.scope)}` : "";
    const response = await fetch(`/api/events${query}`, { signal, cache: "no-store", headers: { Accept: "text/event-stream" } });
    if (response.status === 401) announce(sessionEnded);
    if (response.status === 403) return "forbidden";
    if (response.status >= 400 && response.status < 500 && response.status !== 429) return "unavailable";
    if (!response.ok || !response.body) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) return;
      this.listen();
      const frames = (buffer + value).split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (frame.startsWith("data: ")) this.receive(JSON.parse(frame.slice(6)) as WorkspaceEvent);
      }
    }
  }

  // A dead link delivers no error. Silence is the only sign.
  private listen() {
    clearTimeout(this.silence);
    const { connection } = this;
    this.silence = window.setTimeout(() => {
      if (this.connection !== connection) return;
      connection?.abort();
      this.lost();
    }, silenceMs);
  }

  private receive(event: WorkspaceEvent) {
    if (event.v !== 1) return;
    if (event.queueAvailable !== this.state.queueAvailable) this.update({ queueAvailable: event.queueAvailable });
    if (event.type === "degraded") {
      this.generation = undefined;
      this.outOfDate();
      this.firstReads();
      return;
    }
    if (event.type === "ready") {
      this.generation = event.generation;
      this.sequence = event.sequence;
      this.failures = 0;
      this.readAll();
      return;
    }
    const sameGeneration = event.generation === this.generation;
    if (sameGeneration && event.sequence <= this.sequence) return; // A duplicate.
    const gap = !sameGeneration || event.sequence !== this.sequence + 1;
    this.generation = event.generation;
    this.sequence = event.sequence;
    if (gap || event.type === "reset") return this.readAll();
    for (const entry of this.entries) {
      const affected = entry.resources.some((resource) => event.resources?.includes(resource) &&
        (resource !== "detail" || !entry.postId || !event.postIds || event.postIds.includes(entry.postId)));
      if (affected) this.invalidate(entry);
    }
  }

  private lost(permanent?: LiveStatus) {
    this.disconnect();
    if (permanent) {
      // Access changed, so what is on screen may no longer be allowed. Ask once more, then stop.
      this.update({ status: permanent });
      this.readAll();
      return;
    }
    this.outOfDate();
    this.firstReads();
    if (!navigator.onLine) return; // The online event continues.
    const longest = Math.min(30_000, 2000 * 2 ** this.failures++);
    this.retry = window.setTimeout(() => this.connect(), 1000 + Math.random() * (longest - 1000));
  }

  private outOfDate() {
    this.update({ status: this.wasLive ? "stale" : "unavailable" });
  }

  // Readers wait for the stream, so that no change can fall between the first read and the first event.
  private firstReads() {
    this.answered = true;
    clearTimeout(this.answer);
    for (const entry of this.entries) this.read(entry);
  }

  private readAll() {
    this.answered = true;
    clearTimeout(this.answer);
    if (!this.entries.size) this.settle();
    for (const entry of this.entries) this.invalidate(entry);
  }

  private invalidate(entry: Entry) {
    entry.dirty = true;
    this.read(entry);
  }

  // A change during a read marks the entry again, so the read repeats once when it ends.
  private read(entry: Entry) {
    if (!entry.dirty || entry.request || (document.hidden && this.wasLive)) return;
    entry.dirty = false;
    const request = entry.request = new AbortController();
    void entry.load(request.signal).catch(() => false).then((ok) => {
      if (request.signal.aborted) return;
      entry.request = undefined;
      entry.failed = !ok;
      if (entry.dirty) this.read(entry);
      else this.settle();
    });
  }

  private settle() {
    const entries = [...this.entries];
    if (entries.some((entry) => entry.dirty || entry.request)) return;
    if (entries.some((entry) => entry.failed)) {
      if (this.generation) this.outOfDate();
      return;
    }
    if (!this.generation) return;
    this.wasLive = true;
    this.update({ status: "live", lastSync: new Date() });
  }
}
