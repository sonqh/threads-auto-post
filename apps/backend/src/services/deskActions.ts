import type { DeskAction, DeskDetail } from "../../../../shared/desk.js";
import { retryLimit } from "./CommentPublishingService.js";

// REQ-DESK-002, REQ-DESK-003
export function allowedActions(post: DeskDetail, active: boolean): DeskAction[] {
  const actions: DeskAction[] = [];
  if (post.status === "SCHEDULED" && !post.current) actions.push("cancel");
  if (post.status === "DRAFT") actions.push("edit");
  if (!active || post.review) return actions;
  const ready = post.content.trim() && (post.postType === "TEXT" || post.imageUrls.length || post.videoUrl);
  if (ready && post.status === "DRAFT" && !post.threadsPostId && !post.current) actions.push("publish", "schedule");
  if (post.status === "FAILED" && !post.threadsPostId &&
      (!post.current || (post.current.state === "FAILED" && !post.current.platformPostId))) actions.push("retry");
  if (post.threadsPostId && post.commentStatus === "FAILED" &&
      post.latest?.state === "SUCCEEDED" && post.latest.platformPostId === post.threadsPostId &&
      post.latest.replyState === "FAILED" && post.latest.replyAttempts < retryLimit) actions.push("reply");
  return actions;
}
