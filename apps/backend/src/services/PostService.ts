import { isObjectIdOrHexString } from "mongoose";
import {
  Post,
  PostStatus,
  PostType,
  IPost,
  CommentStatus, // Import CommentStatus
  SchedulePattern,
  type ScheduleConfig,
} from "../models/Post.js";
import { CredentialStatus, ThreadsCredential } from "../models/ThreadsCredential.js";
import { eventDrivenScheduler } from "./EventDrivenScheduler.js";
import { log } from "../config/logger.js";
import { publishingService } from "./PublishingService.js";
import { nextScheduledOccurrence } from "./scheduleOccurrences.js";

// REQ-POST-001
const editablePostFields = [
  "excelId", "topic", "content", "skipAI", "postType", "comment",
  "videoUrl", "imageUrls", "mergeLinks",
] as const;

export class PostEditConflict extends Error {
  constructor() {
    super("The post changed or is queued for publishing. Refresh the list and try again.");
  }
}

function editablePostData(data: Partial<IPost>): Partial<IPost> {
  return Object.fromEntries(
    editablePostFields
      .filter((field) => Object.hasOwn(data, field))
      .map((field) => [field, data[field]]),
  );
}

export class PostService {
  /**
   * Get all posts with optional filtering
   */
  async getPosts(filters?: {
    status?: string;
    postType?: string;
    skip?: number;
    limit?: number;
    accountId?: string;
  }): Promise<{ posts: IPost[]; total: number }> {
    const query: Record<string, any> = {};

    if (filters?.status === "NEEDS_ATTENTION") {
      query.$or = [{ status: PostStatus.FAILED }, { commentStatus: CommentStatus.FAILED }];
    } else if (filters?.status) {
      query.status = filters.status;
    }
    if (filters?.postType) {
      query.postType = filters.postType;
    }
    if (filters?.accountId) {
      query.threadsAccountId = filters.accountId;
    }

    const total = await Post.countDocuments(query);
    const posts = await Post.find(query)
      .sort({ createdAt: -1 })
      .skip(filters?.skip || 0)
      .limit(filters?.limit || 50);

    return { posts, total };
  }

  /**
   * Get single post by ID
   */
  async getPost(id: string): Promise<IPost> {
    const post = await Post.findById(id);
    if (!post) {
      throw new Error(`Post not found: ${id}`);
    }
    return post;
  }

  /**
   * Create new post
   */
  async createPost(data: Partial<IPost>): Promise<IPost> {
    const post = new Post({
      ...editablePostData(data),
      threadsAccountId: data.threadsAccountId,
      status: PostStatus.DRAFT,
    });
    return post.save();
  }

  /**
   * Update post
   */
  async updatePost(id: string, data: Partial<IPost>): Promise<IPost> {
    const post = await this.getPost(id);
    if (post.status === PostStatus.PUBLISHING ||
        (post.status === PostStatus.SCHEDULED && post.publishingExecutionId)) {
      throw new PostEditConflict();
    }
    const fields = editablePostData(data);
    if (post.status === PostStatus.DRAFT && data.threadsAccountId !== undefined) {
      fields.threadsAccountId = data.threadsAccountId;
    }
    const updated = await Post.findOneAndUpdate({
      _id: id,
      status: post.status,
      publishingExecutionId: post.publishingExecutionId ?? null,
      updatedAt: post.updatedAt,
    }, { $set: fields }, { new: true, runValidators: true });
    if (!updated) throw new PostEditConflict();
    return updated;
  }

  /**
   * Delete post
   */
  async deletePost(id: string): Promise<void> {
    const post = await this.getPost(id);
    const wasScheduled = post.status === PostStatus.SCHEDULED;

    const deleted = await Post.deleteOne({ _id: id, status: { $ne: PostStatus.PUBLISHING } });
    if (!deleted.deletedCount) throw new Error("The post is being published");

    // 🎯 EVENT: Notify scheduler if a scheduled post was deleted
    // 🐛 BUG FIX #2: Properly await event handler
    if (wasScheduled && process.env.USE_EVENT_DRIVEN_SCHEDULER === "true") {
      try {
        await eventDrivenScheduler.onPostCancelled(id);
      } catch (err) {
        console.error("Failed to notify scheduler:", err);
        // Don't throw - post is already deleted
      }
    }
  }

  /**
   * Bulk delete posts
   */
  async bulkDelete(ids: string[]): Promise<{ deletedCount: number }> {
    // REQ-POST-002
    const validIds = ids.filter((id) => typeof id === "string" && isObjectIdOrHexString(id));
    if (validIds.length === 0) return { deletedCount: 0 };

    const matching = { _id: { $in: validIds }, status: { $ne: PostStatus.PUBLISHING } };
    const scheduled = process.env.USE_EVENT_DRIVEN_SCHEDULER === "true"
      ? await Post.exists({ ...matching, status: PostStatus.SCHEDULED })
      : null;
    const result = await Post.deleteMany(matching);
    if (scheduled && result.deletedCount > 0) {
      await eventDrivenScheduler.onPostCancelled(scheduled._id.toString());
    }
    return { deletedCount: result.deletedCount };
  }

  // REQ-PUB-001
  async publishPost(postId: string, accountId?: string) {
    const post = await this.getPost(postId);
    if (post.publishingNeedsReview || post.threadsPostId ||
        (post.status !== PostStatus.DRAFT && !(post.status === PostStatus.PUBLISHING && post.publishingExecutionId && !post.scheduledAt))) {
      throw new Error("Only an unpublished draft can be sent now");
    }
    this.validatePostForPublishing(post);
    const execution = await publishingService.accept(post, { accountId });
    return { success: true, executionId: execution._id, accepted: true };
  }

  /**
   * Get publishing progress for a post
   */
  async getPublishingProgress(postId: string) {
    const post = await this.getPost(postId);
    return post.publishingProgress;
  }

  /**
   * Schedule post for publishing with flexible patterns
   */
  async schedulePost(
    postId: string,
    config: ScheduleConfig,
    accountId?: string,
  ): Promise<IPost> {
    // REQ-UX-001
    if (!Number.isFinite(config.scheduledAt.getTime()) || config.scheduledAt <= new Date()) {
      throw new Error("Scheduled time must be in the future");
    }
    if (config.timeZone && config.pattern !== SchedulePattern.ONCE) {
      const occurrence = nextScheduledOccurrence(config, new Date(config.scheduledAt.getTime() - 1));
      if (!occurrence) throw new Error("Choose a range with at least one scheduled occurrence");
      config = { ...config, scheduledAt: occurrence };
    }
    if (accountId) await this.requireActiveAccounts([accountId]);
    const post = await this.getPost(postId);
    this.validatePostForPublishing(post);
    const savedPost = await Post.findOneAndUpdate(
      {
        _id: postId,
        status: { $in: [PostStatus.DRAFT, PostStatus.SCHEDULED] },
        publishingExecutionId: null,
        threadsPostId: { $in: [null, ""] },
      },
      { $set: {
        status: PostStatus.SCHEDULED,
        scheduledAt: config.scheduledAt,
        scheduleConfig: config,
        ...(accountId && { threadsAccountId: accountId }),
      } },
      { new: true, runValidators: true },
    );
    if (!savedPost) throw new Error("Only drafts and unpublished scheduled posts can be scheduled");

    // 🎯 EVENT: Notify scheduler of new scheduled post
    // 🐛 BUG FIX #2: Properly await event handler to ensure scheduler updates before returning
    if (process.env.USE_EVENT_DRIVEN_SCHEDULER === "true") {
      try {
        await eventDrivenScheduler.onPostScheduled(postId, config.scheduledAt);
        console.log(`Scheduler notified successfully`);
      } catch (err) {
        console.error("Failed to notify scheduler:", err);
        // Log but don't throw - post is already saved
        // Scheduler will pick it up on next check or restart
      }
    }

    return savedPost;
  }

  /**
   * Schedule a post to multiple accounts
   * Creates separate post records for each account, all scheduled for the same time
   */
  async scheduleToMultipleAccounts(
    sourcePostId: string,
    config: ScheduleConfig,
    accountIds: string[],
  ): Promise<{
    success: boolean;
    groupId: string;
    posts: IPost[];
  }> {
    console.log(`\nPostService.scheduleToMultipleAccounts() called:`);
    console.log(`   Source Post ID: ${sourcePostId}`);
    console.log(`   Account IDs: ${accountIds.join(", ")}`);
    console.log(`   Config:`, config);

    if (config.scheduledAt <= new Date()) {
      throw new Error("Scheduled time must be in the future");
    }

    if (config.timeZone && config.pattern !== SchedulePattern.ONCE) {
      const occurrence = nextScheduledOccurrence(config, new Date(config.scheduledAt.getTime() - 1));
      if (!occurrence) throw new Error("Choose a range with at least one scheduled occurrence");
      config = { ...config, scheduledAt: occurrence };
    }
    await this.requireActiveAccounts(accountIds);
    const sourcePost = await this.getPost(sourcePostId);
    if (sourcePost.status !== PostStatus.DRAFT || sourcePost.threadsPostId) {
      throw new Error("Only drafts can be scheduled to multiple accounts");
    }
    console.log(
      `   Found source post: "${sourcePost.content.substring(0, 40)}..."`,
    );

    // Validate
    this.validatePostForPublishing(sourcePost);
    console.log(`Post validation passed`);

    // Generate group ID to link all posts together
    const groupId = crypto.randomUUID();
    const scheduledPosts: IPost[] = [];

    for (const accountId of accountIds) {
      console.log(`   Creating scheduled post for account: ${accountId}`);

      // Create new post for this account
      const newPost = new Post({
        content: sourcePost.content,
        postType: sourcePost.postType,
        imageUrls: sourcePost.imageUrls || [],
        videoUrl: sourcePost.videoUrl,
        comment: sourcePost.comment,
        topic: sourcePost.topic,
        threadsAccountId: accountId,
        status: PostStatus.SCHEDULED,
        scheduledAt: config.scheduledAt,
        scheduleConfig: config,
        bulkPostId: groupId, // Link posts together
      });

      await newPost.save();
      scheduledPosts.push(newPost);
      console.log(`   Created post ${newPost._id} for account ${accountId}`);

      // Notify scheduler for each post
      if (process.env.USE_EVENT_DRIVEN_SCHEDULER === "true") {
        try {
          await eventDrivenScheduler.onPostScheduled(
            newPost._id.toString(),
            config.scheduledAt,
          );
          console.log(`   Scheduler notified for post ${newPost._id}`);
        } catch (err) {
          console.error(
            `   Failed to notify scheduler for post ${newPost._id}:`,
            err,
          );
          // Don't throw - post is already saved, scheduler will pick it up
        }
      }
    }

    console.log(
      `\nScheduled ${scheduledPosts.length} posts to ${accountIds.length} accounts`,
    );
    console.log(`   Group ID: ${groupId}`);
    console.log(`   Scheduled At: ${config.scheduledAt.toISOString()}`);

    return {
      success: true,
      groupId,
      posts: scheduledPosts,
    };
  }

  /**
   * Cancel scheduled post
   */
  async cancelSchedule(postId: string): Promise<IPost> {
    // REQ-POST-002
    const post = await Post.findOneAndUpdate(
      { _id: postId, status: PostStatus.SCHEDULED, publishingDispatchId: null },
      [
        { $set: { status: { $cond: [{ $ifNull: ["$threadsPostId", false] }, PostStatus.PUBLISHED, PostStatus.DRAFT] } } },
        { $unset: ["scheduledAt", "scheduleConfig", "jobId", "publishingExecutionId", "publishingProgress"] },
      ],
      { new: true, updatePipeline: true },
    );
    if (!post) throw new Error("Post is not scheduled");

    if (process.env.USE_EVENT_DRIVEN_SCHEDULER === "true") {
      await eventDrivenScheduler.onPostCancelled(postId);
    }
    return post;
  }

  // REQ-POST-003
  async retryFailedPost(postId: string): Promise<IPost | "not-found" | "conflict"> {
    const post = await Post.findById(postId);
    if (!post) return "not-found";
    if (post.status !== PostStatus.FAILED || post.publishingNeedsReview) return "conflict";
    if (post.publishingExecutionId) {
      return await publishingService.retry(post.publishingExecutionId) ? this.getPost(postId) : "conflict";
    }
    if (post.threadsPostId) return "conflict";

    // An overdue retry needs a new scheduled job ID so BullMQ does not return
    // the retained failed job for the previous execution time.
    const scheduledAt = post.scheduleConfig?.pattern && post.scheduledAt
      ? new Date(Math.max(Date.now(), post.scheduledAt.getTime() + 1))
      : undefined;

    const updated = await Post.findOneAndUpdate(
      {
        _id: postId,
        status: PostStatus.FAILED,
        publishingNeedsReview: { $ne: true },
        threadsPostId: { $in: [null, ""] },
      },
      {
        $set: {
          status: scheduledAt ? PostStatus.SCHEDULED : PostStatus.DRAFT,
          publishingProgress: {
            status: "pending",
            currentStep: scheduledAt ? "Ready to retry" : "Reset to draft - edit and publish manually",
          },
          ...(scheduledAt && { scheduledAt }),
        },
        $unset: { error: 1, errorCategory: 1, suggestedAction: 1, jobId: 1 },
      },
      { new: true },
    );
    if (!updated) return "conflict";

    if (scheduledAt && process.env.USE_EVENT_DRIVEN_SCHEDULER === "true") {
      await eventDrivenScheduler.onPostScheduled(postId, scheduledAt);
    }
    return updated;
  }

  /**
   * Bulk schedule multiple posts within a time range with random distribution
   *
   * Algorithm:
   * 1. Calculate total time window (endTime - startTime) in milliseconds
   * 2. Generate N random timestamps within this window
   * 3. Sort timestamps to ensure sequential posting
   * 4. Optionally shuffle post order for natural behavior
   * 5. Assign each post a unique timestamp with no duplicates
   *
   * @param postIds - Array of post IDs to schedule
   * @param startTime - Start of time range
   * @param endTime - End of time range
   * @param options - Additional options (randomize order, seed for deterministic behavior)
   * @returns Array of scheduled posts with their timestamps
   */
  async bulkScheduleWithRandomDistribution(
    postIds: string[],
    startTime: Date,
    endTime: Date,
    options?: {
      randomizeOrder?: boolean;
      seed?: number;
      accountId?: string;
      accountIds?: string[];
    },
  ): Promise<
    Array<{
      post: IPost;
      scheduledAt: Date;
    }>
  > {
    // Validate inputs
    if (!postIds || postIds.length === 0) {
      throw new Error("At least one post ID is required");
    }

    if (startTime >= endTime) {
      throw new Error("Start time must be before end time");
    }

    if (startTime < new Date()) {
      throw new Error("Start time must be in the future");
    }

    if (new Set(postIds).size !== postIds.length || !postIds.every(isObjectIdOrHexString)) {
      throw new Error("Choose distinct, valid posts");
    }
    const targets = options?.accountIds ?? (options?.accountId ? [options.accountId] : []);
    if (targets.length) await this.requireActiveAccounts(targets);
    const drafts = await Post.find({ _id: { $in: postIds }, status: PostStatus.DRAFT, threadsPostId: { $in: [null, ""] } });
    if (drafts.length !== postIds.length) throw new Error("Only drafts can be scheduled in bulk");
    drafts.forEach((post) => this.validatePostForPublishing(post));
    const accountsByPost = new Map(postIds.map((id, index) => [id, targets[index % targets.length]]));

    const postCount = postIds.length;
    const totalDuration = endTime.getTime() - startTime.getTime();

    // Ensure we have enough time between posts (minimum 5 minutes)
    const minGapMs = 300000; // 5 minutes
    const requiredMinTime = postCount * minGapMs;
    if (totalDuration < requiredMinTime) {
      throw new Error(
        `Time range too short. Need at least ${Math.ceil(
          requiredMinTime / 60000,
        )} minutes for ${postCount} posts with 5-minute minimum gaps`,
      );
    }

    // Create seeded random number generator for deterministic results
    const seededRandom = (seed: number) => {
      let state = seed;
      return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
      };
    };
    const rng = options?.seed
      ? seededRandom(options.seed)
      : () => Math.random();

    // Generate random timestamps within the range
    const timestamps: number[] = [];
    const startMs = startTime.getTime();
    const endMs = endTime.getTime();

    // Generate N unique random positions
    for (let i = 0; i < postCount; i++) {
      let timestamp: number;
      let attempts = 0;
      const maxAttempts = 100;

      // Keep generating until we get a unique timestamp (no collision)
      do {
        // Use random distribution across the entire time range
        timestamp = startMs + Math.floor(rng() * totalDuration);
        attempts++;

        // Fallback: if too many attempts, use deterministic spacing
        if (attempts >= maxAttempts) {
          const segment = totalDuration / postCount;
          timestamp =
            startMs +
            Math.floor(segment * i) +
            Math.floor(rng() * segment * 0.8);
          break;
        }
      } while (
        timestamps.some((t) => Math.abs(t - timestamp) < minGapMs) ||
        timestamp > endMs
      );

      timestamps.push(timestamp);
    }

    // Sort timestamps chronologically
    timestamps.sort((a, b) => a - b);

    // Ensure no timestamp exceeds endTime
    for (let i = 0; i < timestamps.length; i++) {
      if (timestamps[i] > endMs) {
        timestamps[i] = endMs - (timestamps.length - i) * minGapMs;
      }
    }

    // Optionally randomize post order
    let orderedPostIds = [...postIds];
    if (options?.randomizeOrder) {
      // Fisher-Yates shuffle with seeded random
      for (let i = orderedPostIds.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [orderedPostIds[i], orderedPostIds[j]] = [
          orderedPostIds[j],
          orderedPostIds[i],
        ];
      }
    }

    // Schedule each post
    const results: Array<{ post: IPost; scheduledAt: Date }> = [];
    for (let i = 0; i < orderedPostIds.length; i++) {
      const postId = orderedPostIds[i];
      const scheduledAt = new Date(timestamps[i]);

      const scheduleConfig: ScheduleConfig = {
        pattern: SchedulePattern.ONCE,
        scheduledAt,
        time: `${scheduledAt
          .getHours()
          .toString()
          .padStart(2, "0")}:${scheduledAt
          .getMinutes()
          .toString()
          .padStart(2, "0")}`,
      };

      const post = await this.schedulePost(
        postId,
        scheduleConfig,
        accountsByPost.get(postId),
      );
      results.push({ post, scheduledAt });

      log.info(
        `Scheduled post ${
          i + 1
        }/${postCount}: ${postId} at ${scheduledAt.toISOString()}`,
      );
    }

    log.success(
      ` Bulk scheduled ${
        results.length
      } posts from ${startTime.toISOString()} to ${endTime.toISOString()}`,
    );

    return results;
  }

  /**
   * Cancel scheduled posts (change SCHEDULED back to DRAFT)
   */
  async cancelScheduledPosts(postIds: string[]): Promise<{
    cancelled: number;
    alreadyPublished: number;
    notFound: number;
  }> {
    let cancelled = 0;
    let alreadyPublished = 0;
    let notFound = 0;

    for (const postId of postIds) {
      try {
        const post = await Post.findById(postId);

        if (!post) {
          notFound++;
          log.warn(`Post ${postId} not found for cancellation`);
          continue;
        }

        if (post.status === PostStatus.PUBLISHED) {
          alreadyPublished++;
          log.warn(`Cannot cancel post ${postId} - already published`);
          continue;
        }

        if (post.status === PostStatus.SCHEDULED) {
          await this.cancelSchedule(postId);
          cancelled++;
        }
      } catch (error) {
        log.error(`Error cancelling post ${postId}:`, {
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    log.info(
      `Bulk cancel completed: ${cancelled} cancelled, ${alreadyPublished} already published, ${notFound} not found`,
    );

    return { cancelled, alreadyPublished, notFound };
  }

  /**
   * Validate post is ready for publishing
   */
  private validatePostForPublishing(post: IPost): void {
    if (!post.content || post.content.trim().length === 0) {
      throw new Error("Post content is required");
    }

    if (!post.postType) {
      throw new Error("Post type is required");
    }

    // Media posts need at least one image/video
    if (
      post.postType !== PostType.TEXT &&
      (!post.imageUrls || post.imageUrls.length === 0) && !post.videoUrl
    ) {
      throw new Error(
        `${post.postType} posts require at least one image/video URL`,
      );
    }
  }

  /**
   * Duplicate a post to one or more target accounts
   */
  async duplicatePost(
    postId: string,
    targetAccountIds: string[],
  ): Promise<{ success: boolean; duplicatedPosts: IPost[] }> {
    const original = await this.getPost(postId);
    const duplicates: IPost[] = [];

    for (const accountId of targetAccountIds) {
      const duplicate = new Post({
        content: original.content,
        postType: original.postType,
        imageUrls: original.imageUrls || [],
        videoUrl: original.videoUrl,
        comment: original.comment,
        topic: original.topic,
        threadsAccountId: accountId,
        status: PostStatus.DRAFT,
        // Don't copy: threadsPostId, jobId, publishing progress, error
      });
      const saved = await duplicate.save();
      duplicates.push(saved);
    }

    log.info(
      `Duplicated post ${postId} to ${targetAccountIds.length} account(s)`,
      { targetAccountIds },
    );

    return { success: true, duplicatedPosts: duplicates };
  }

  /**
   * Bulk assign posts to a different account
   */
  async bulkAssignAccount(
    postIds: string[],
    targetAccountId: string,
  ): Promise<{ success: boolean; modifiedCount: number }> {
    const result = await Post.updateMany(
      { _id: { $in: postIds } },
      { $set: { threadsAccountId: targetAccountId } },
    );

    log.info(
      `Bulk assigned ${result.modifiedCount} posts to account ${targetAccountId}`,
      { postIds: postIds.length },
    );

    return { success: true, modifiedCount: result.modifiedCount || 0 };
  }

  private async requireActiveAccounts(accountIds: string[]): Promise<void> {
    if (!accountIds.length || !accountIds.every(isObjectIdOrHexString) ||
        await ThreadsCredential.countDocuments({
          _id: { $in: accountIds },
          status: CredentialStatus.ACTIVE,
        }) !== new Set(accountIds).size) {
      throw new Error("Choose active Threads accounts");
    }
  }

}

export const postService = new PostService();
