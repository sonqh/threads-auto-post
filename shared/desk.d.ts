// REQ-DESK-001. Wire values are UTC strings, never Mongoose documents.
export type Folder = "ALL" | "ATTENTION" | "PUBLISHING" | "DRAFT" | "SCHEDULED" | "PUBLISHED";
export type DeskAction = "edit" | "publish" | "schedule" | "cancel" | "retry" | "reply";
export interface DeskItem {
  _id: string;
  revision: number;
  threadsAccountId?: string;
  content: string;
  postType: "TEXT" | "CAROUSEL" | "VIDEO" | "IMAGE";
  status: "DRAFT" | "SCHEDULED" | "PUBLISHING" | "PUBLISHED" | "FAILED";
  commentStatus: "NONE" | "PENDING" | "POSTING" | "POSTED" | "FAILED";
  createdAt: string;
  scheduledAt?: string;
  publishedAt?: string;
  threadsPostId?: string;
  running: boolean;
  review: boolean;
  publishingNeedsReview: boolean;
  commentNeedsReview: boolean;
}
export interface Attempt {
  id: string;
  accountId?: string;
  state: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "REVIEW" | "CANCELLED";
  attempt: number;
  occurrenceAt?: string;
  queuedAt?: string;
  platformPostId?: string;
  replyState?: "PENDING" | "POSTING" | "POSTED" | "FAILED" | "REVIEW";
  replyAttempts: number;
}
export interface DeskDetail extends DeskItem {
  topic?: string;
  comment?: string;
  videoUrl?: string;
  imageUrls: string[];
  scheduleConfig?: {
    pattern: "ONCE" | "WEEKLY" | "MONTHLY" | "DATE_RANGE";
    scheduledAt: string;
    endDate?: string;
    daysOfWeek?: number[];
    dayOfMonth?: number;
    timeZone?: string;
    time?: string;
  };
  current?: Attempt;
  latest?: Attempt;
  allowedActions: DeskAction[];
  error?: string;
  commentError?: string;
}
export interface DeskResult {
  items: DeskItem[];
  total: number;
  counts: Record<Folder, number>;
  nextCursor?: string;
  asOf: string;
}
export interface CalendarResult {
  days: Record<string, number>;
  upcoming: DeskItem[];
  asOf: string;
}
