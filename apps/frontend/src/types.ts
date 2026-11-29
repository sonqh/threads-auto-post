export const PostStatus = {
  DRAFT: "DRAFT",
  PUBLISHING: "PUBLISHING",
  SCHEDULED: "SCHEDULED",
  PUBLISHED: "PUBLISHED",
  FAILED: "FAILED",
} as const;

export type PostStatusType = (typeof PostStatus)[keyof typeof PostStatus];

export const PostType = {
  TEXT: "TEXT",
  IMAGE: "IMAGE",
  CAROUSEL: "CAROUSEL",
  VIDEO: "VIDEO",
} as const;

export type PostTypeType = (typeof PostType)[keyof typeof PostType];

export interface ScheduleConfig {
  pattern: "ONCE" | "WEEKLY" | "MONTHLY" | "DATE_RANGE";
  scheduledAt: string;
  daysOfWeek?: number[];
  dayOfMonth?: number;
  endDate?: string;
  time?: string;
  timeZone?: string;
}

export interface Post {
  _id: string;
  content: string;
  postType: PostTypeType | string;
  status: PostStatusType | string;
  imageUrls: string[];
  videoUrl?: string;
  topic?: string;
  skipAI?: boolean;
  comment?: string;
  commentStatus?: "NONE" | "PENDING" | "POSTING" | "POSTED" | "FAILED";
  commentError?: string;
  commentNeedsReview?: boolean;
  threadsPostId?: string;
  publishingExecutionId?: string;
  publishingNeedsReview?: boolean;
  latestPublishedExecutionId?: string;
  threadsAccountId?: string;
  scheduledAt?: string | Date;
  scheduleConfig?: ScheduleConfig;
  publishingProgress?: {
    status: "pending" | "publishing" | "published" | "failed";
    startedAt?: string | Date;
    completedAt?: string | Date;
    currentStep?: string;
    error?: string;
  };
  jobId?: string;
  excelId?: string;
  error?: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export interface ThreadsCredential {
  _id: string;
  threadsUserId: string;
  clientId: string;
  clientSecret?: string;
  accessToken: string;
  refreshToken?: string;
  longLivedAccessToken?: string;
  expiresAt?: Date;
  longLivedExpiresAt?: Date;
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
  scope?: string[];
  errorCount: number;
  lastError?: string;
  lastRefreshedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
