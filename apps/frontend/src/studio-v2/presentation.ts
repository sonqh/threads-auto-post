import type { Entry } from "./contract";

export const labels = {
  publish: "Publish now", retry: "Retry post", reply: "Retry reply", cancel: "Cancel schedule",
  edit: "Edit draft", schedule: "Schedule",
};
export type Action = keyof typeof labels;

export function status(post: Entry) {
  if (post.review) return "Verify on Threads";
  if (post.commentStatus === "FAILED") return "Reply failed";
  if (post.commentStatus === "POSTING") return "Sending reply";
  if (post.running) return post.publishingProgress?.status === "pending" ? "Queued" : "Publishing";
  if (post.status === "FAILED") return "Post failed";
  return post.status[0] + post.status.slice(1).toLowerCase();
}
