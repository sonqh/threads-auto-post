// REQ-PUSH-002. Invalidation metadata only. Read the content again through its own endpoint.
export type EventResource = "list" | "detail" | "calendar" | "accounts" | "monitoring";
export interface WorkspaceEvent {
  v: 1;
  // ready: take a new snapshot of everything visible. reset: read every visible resource again.
  // degraded: the source is lost, so visible data is stale until the next ready.
  type: "ready" | "invalidate" | "reset" | "degraded";
  generation: string;
  sequence: number;
  queueAvailable: boolean;
  resources?: EventResource[];
  // Absent means that any post can be affected.
  postIds?: string[];
}
