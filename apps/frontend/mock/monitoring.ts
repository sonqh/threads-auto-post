import type { MockPost } from "./fixtures.ts";

export function monitor(posts: MockPost[], path: string, limit: number) {
  const states: Record<string, string> = {
    PUBLISHED: "completed", FAILED: "failed", PUBLISHING: "active", SCHEDULED: "scheduled",
  };
  const jobs = posts.filter(post => states[post.status]).map(post => ({
    id: `job-${post._id}`, name: "publish-post", state: states[post.status],
    data: { postId: post._id, content: post.content, accountId: post.threadsAccountId },
    timestamp: new Date(post.createdAt).getTime(),
    scheduledAt: post.scheduledAt && new Date(post.scheduledAt).getTime(),
    finishedOn: post.publishedAt && Date.parse(post.publishedAt),
    failedReason: post.error, attemptsMade: post.error ? 3 : 0, maxAttempts: 3,
  }));
  const byState = (state: string) => jobs.filter(job => job.state === state);
  const stats = {
    totalJobs: jobs.length - byState("scheduled").length, activeJobs: byState("active").length,
    completedJobs: byState("completed").length, failedJobs: byState("failed").length,
    delayedJobs: 0, waitingJobs: 0,
  };
  const failureRate = Math.round(100 * stats.failedJobs / Math.max(1, stats.totalJobs));
  switch (path) {
    case "stats": return stats;
    case "health": return {
      stats, status: stats.failedJobs ? "degraded" : "healthy",
      healthScore: 100 - failureRate, failureRate,
    };
    case "publishing": return {
      delayedEnqueue: 0,
      needsReview: posts.filter(p => p.publishingNeedsReview || p.commentNeedsReview).length,
    };
    case "jobs/recent": return {
      active: byState("active").slice(0, limit), completed: byState("completed").slice(0, limit),
      failed: byState("failed").slice(0, limit), scheduled: byState("scheduled").slice(0, limit),
      delayed: [],
    };
  }
  if (path.startsWith("jobs/state/")) return byState(path.slice(11)).slice(0, limit);
  return jobs.find(job => path === `jobs/${job.id}`);
}
