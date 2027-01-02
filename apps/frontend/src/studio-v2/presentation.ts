import type { DeskAction, DeskItem } from "../../../../shared/desk";

export const labels: Record<DeskAction, string> = {
  publish: "Publish now", retry: "Retry post", reply: "Retry reply", cancel: "Cancel schedule",
  edit: "Edit draft", schedule: "Schedule",
};

// REQ-DESK-003. A post that waits for its result never reads as published.
export function status(post: DeskItem): { text: string; tone: string } {
  if (post.review) return { text: "Verify on Threads", tone: "review" };
  if (post.status === "FAILED") return { text: "Post failed", tone: "FAILED" };
  if (post.commentStatus === "FAILED") return { text: "Reply failed", tone: "reply-error" };
  const replying = post.commentStatus === "PENDING" || post.commentStatus === "POSTING";
  if (post.status === "PUBLISHING" || (post.running && !replying)) return { text: "Publishing", tone: "PUBLISHING" };
  if (replying) return { text: post.commentStatus === "POSTING" ? "Sending reply" : "Reply queued", tone: "PUBLISHING" };
  return { text: post.status[0] + post.status.slice(1).toLowerCase(), tone: post.status };
}
