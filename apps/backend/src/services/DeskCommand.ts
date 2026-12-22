import { PostType, type IPost, type ScheduleConfig } from "../models/Post.js";
import { commentPublishingService } from "./CommentPublishingService.js";
import { postService } from "./PostService.js";
import { deskTransaction } from "./deskTransaction.js";
import { deskDetail, DeskError, deskScope, invalid, objectId } from "./DeskQuery.js";
import type { DeskAction } from "../../../../shared/desk.js";

function conflict(): never { throw new DeskError(409, "Post or account changed. Refresh and review before retrying."); }
export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function draftFields(input: unknown): Partial<IPost> {
  if (!record(input) || typeof input.content !== "string" || !input.content.trim() || input.content.length > 500) invalid();
  const fields: Partial<IPost> = { content: input.content.trim() };
  for (const key of ["topic", "comment", "videoUrl"] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || (key === "comment" && value.length > 300)) invalid();
    fields[key] = value;
  }
  if (input.postType !== undefined) {
    if (!Object.values(PostType).includes(input.postType as PostType)) invalid();
    fields.postType = input.postType as PostType;
  }
  if (input.imageUrls !== undefined) {
    if (!Array.isArray(input.imageUrls) || input.imageUrls.length > 10 ||
        !input.imageUrls.every(url => typeof url === "string" && /^https?:\/\//.test(url))) invalid();
    fields.imageUrls = input.imageUrls;
  }
  if (fields.videoUrl && !/^https?:\/\//.test(fields.videoUrl)) invalid();
  return fields;
}

// REQ-DESK-002, REQ-DESK-003. A concurrent change makes Mongo retry the
// transaction, including the revision and eligibility checks.
export async function deskCommand(user: string, id: string, input: unknown, schedule?: ScheduleConfig) {
  objectId(id);
  if (!record(input)) invalid();
  const { accountId, revision, action, executionId } = input;
  if (typeof accountId !== "string" || typeof revision !== "number" || !Number.isSafeInteger(revision) ||
      revision < 0 || typeof action !== "string" || !["publish", "retry", "reply", "edit", "schedule", "cancel"].includes(action)) invalid();
  objectId(accountId);
  return deskTransaction(async () => {
    const scope = await deskScope(user, accountId).catch((error: unknown) => {
      if (error instanceof DeskError && error.status === 403) conflict();
      throw error;
    });
    const post = await deskDetail(scope, id).catch((error: unknown) => {
      if (error instanceof DeskError && error.status === 404) conflict();
      throw error;
    });
    if (post.revision !== revision || !post.allowedActions.includes(action as DeskAction)) conflict();
    const expected = action === "reply" ? post.latest?.id : post.current?.id;
    if (executionId !== expected) conflict();

    switch (action) {
      case "publish":
        return postService.publishPost(id, accountId);
      case "reply":
        if (!expected || !await commentPublishingService.retry(expected)) conflict();
        return { accepted: true, executionId: expected };
      case "retry": {
        const result = await postService.retryFailedPost(id);
        if (typeof result === "string") conflict();
        if (expected) return { accepted: true, executionId: expected };
        break;
      }
      case "schedule":
        if (!schedule) invalid();
        await postService.schedulePost(id, schedule, accountId);
        break;
      case "cancel":
        await postService.cancelSchedule(id);
        break;
      case "edit": {
        const fields = draftFields(input.fields);
        if (input.targetAccountId !== undefined && input.targetAccountId !== accountId) {
          if (typeof input.targetAccountId !== "string") invalid();
          const target = await deskScope(user, input.targetAccountId);
          if (!target.credentials.some(c => c._id.equals(String(input.targetAccountId)) && c.status === "ACTIVE")) conflict();
          fields.threadsAccountId = input.targetAccountId;
        }
        await postService.updatePost(id, fields);
        break;
      }
    }
    return deskDetail(await deskScope(user), id);
  });
}
