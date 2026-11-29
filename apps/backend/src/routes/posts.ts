import { Router } from "express";
import { isObjectIdOrHexString } from "mongoose";
import { PostService } from "../services/PostService.js";
import { commentPublishingService } from "../services/CommentPublishingService.js";
import { monitoringService } from "../services/MonitoringService.js";
import { CommentStatus, Post, PostStatus, SchedulePattern } from "../models/Post.js";
import type { ScheduleConfig, IPost } from "../models/Post.js";

const router = Router();
const postService = new PostService();

// Get all posts
router.get("/", async (req, res) => {
  try {
    const { status, limit = 50, skip = 0, accountId } = req.query;
    const options = {
      status: status as string | undefined,
      limit: Number(limit),
      skip: Number(skip),
      accountId: accountId as string | undefined,
    };
    console.log("options == ", options);
    const result = await postService.getPosts(options);
    res.json({
      posts: result.posts,
      total: result.total,
      limit: options.limit,
      skip: options.skip,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Get single post
router.get("/:id", async (req, res) => {
  try {
    const post = await postService.getPost(req.params.id);
    if (!post) {
      return res.status(404).json({ error: "Post not found" });
    }
    res.json(post);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Fix specific stuck PUBLISHING post
router.post("/:id/fix-stuck", async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) {
      return res.status(404).json({ error: "Post not found" });
    }

    if (post.status !== PostStatus.PUBLISHING) {
      return res.json({
        success: false,
        message: `Post is not stuck (current status: ${post.status})`,
        post,
      });
    }

    if (post.publishingExecutionId) {
      return res.status(409).json({ error: "This execution is managed by the publishing worker." });
    }
    // Check if post was actually published (has threadsPostId)
    if (post.threadsPostId) {
      // Post was published successfully, just update the status
      post.status = PostStatus.PUBLISHED;
      post.error = undefined;
      post.publishingProgress = {
        status: "published",
        completedAt: new Date(),
        currentStep: "Published successfully (recovered from stuck state)",
      };
      await post.save();

      return res.json({
        success: true,
        message:
          "Fixed! Post has threadsPostId - marked as PUBLISHED (was actually published)",
        post,
      });
    } else {
      // Post has no threadsPostId, so publishing failed
      post.status = PostStatus.FAILED;
      post.error = "Publishing timed out - worker stopped responding";
      post.publishingProgress = {
        status: "failed",
        completedAt: new Date(),
        currentStep: "Publishing failed",
        error: "Worker stopped responding",
      };
      await post.save();

      return res.json({
        success: true,
        message:
          "Fixed! Post has no threadsPostId - marked as FAILED (publishing likely failed)",
        post,
      });
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Create post
router.post("/", async (req, res) => {
  try {
    const post = await postService.createPost(req.body);
    res.status(201).json(post);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(400).json({ error: message });
  }
});

// Update post
router.put("/:id", async (req, res) => {
  try {
    const post = await postService.updatePost(req.params.id, req.body);
    res.json(post);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(400).json({ error: message });
  }
});

// Delete post
router.delete("/:id", async (req, res) => {
  try {
    await postService.deletePost(req.params.id);
    res.json({ message: "Post deleted successfully" });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Bulk delete posts
router.post("/bulk-delete", async (req, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ error: "ids array is required" });
    }
    await postService.bulkDelete(ids);
    res.json({ message: "Posts deleted successfully" });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Publish post to Threads
router.post("/:id/publish", async (req, res) => {
  try {
    const { accountId } = req.body;
    if (!isObjectIdOrHexString(req.params.id) ||
        (accountId !== undefined && (typeof accountId !== "string" || !isObjectIdOrHexString(accountId)))) {
      return res.status(400).json({ error: "Choose a valid post and Threads account." });
    }
    const accepted = await postService.publishPost(req.params.id, accountId);
    res.status(202).json(accepted);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(400).json({ error: message });
  }
});

// Get publishing progress
router.get("/:id/progress", async (req, res) => {
  try {
    const progress = await postService.getPublishingProgress(req.params.id);
    res.json(progress || { status: "idle" });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(404).json({ error: message });
  }
});

// REQ-UX-001
function parseSchedule(body: Record<string, unknown>): ScheduleConfig {
  const { pattern, scheduledAt, daysOfWeek, dayOfMonth, endDate, time, timeZone } = body;
  if (!Object.values(SchedulePattern).includes(pattern as SchedulePattern)) {
    throw new Error("Choose a valid schedule pattern");
  }
  const date = typeof scheduledAt === "string" ? new Date(scheduledAt) : new Date(NaN);
  if (!Number.isFinite(date.getTime()) || date <= new Date()) {
    throw new Error("Scheduled time must be in the future");
  }
  const schedule: ScheduleConfig = { pattern: pattern as SchedulePattern, scheduledAt: date };

  if (time !== undefined) {
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new Error("Choose a valid time");
    }
    schedule.time = time;
  }
  if (timeZone !== undefined) {
    if (typeof timeZone !== "string") throw new Error("Choose a valid timezone");
    try {
      schedule.timeZone = new Intl.DateTimeFormat(undefined, { timeZone }).resolvedOptions().timeZone;
    } catch {
      throw new Error("Choose a valid timezone");
    }
  }
  if (schedule.pattern === SchedulePattern.WEEKLY && daysOfWeek !== undefined) {
    if (!Array.isArray(daysOfWeek) || !daysOfWeek.length ||
        !daysOfWeek.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
      throw new Error("Choose at least one valid day of the week");
    }
    schedule.daysOfWeek = Array.from(new Set(daysOfWeek));
  }
  if (schedule.pattern === SchedulePattern.MONTHLY && dayOfMonth !== undefined) {
    if (typeof dayOfMonth !== "number" || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      throw new Error("Choose a day of the month from 1 to 31");
    }
    schedule.dayOfMonth = dayOfMonth;
  }
  if (schedule.pattern === SchedulePattern.DATE_RANGE) {
    const end = typeof endDate === "string" ? new Date(endDate) : new Date(NaN);
    if (!Number.isFinite(end.getTime()) || end < date) throw new Error("Choose an end date after the start time");
    schedule.endDate = end;
  }
  return schedule;
}

function parseAccountIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length ||
      !value.every((entry): entry is string => typeof entry === "string" && isObjectIdOrHexString(entry))) {
    throw new Error("Choose at least one valid Threads account");
  }
  return Array.from(new Set(value));
}

router.post("/:id/schedule", async (req, res) => {
  try {
    const schedule = parseSchedule(req.body);
    const accountIds = req.body.accountIds === undefined ? [] : parseAccountIds(req.body.accountIds);
    if (accountIds.length > 1) {
      return res.status(400).json({ error: "Use multi-account scheduling for more than one account" });
    }
    res.json(await postService.schedulePost(req.params.id, schedule, accountIds[0]));
  } catch (error: unknown) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not save the schedule" });
  }
});

router.post("/:id/schedule-multi-account", async (req, res) => {
  try {
    const schedule = parseSchedule(req.body);
    const accountIds = parseAccountIds(req.body.accountIds);
    const result = await postService.scheduleToMultipleAccounts(req.params.id, schedule, accountIds);
    res.json({
      success: true,
      message: `Scheduled ${result.posts.length} posts to ${accountIds.length} account(s)`,
      groupId: result.groupId,
      posts: result.posts.map((post) => ({
        _id: post._id,
        threadsAccountId: post.threadsAccountId,
        status: post.status,
        scheduledAt: post.scheduledAt,
        bulkPostId: post.bulkPostId,
      })),
    });
  } catch (error: unknown) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not save the schedule" });
  }
});

// Cancel scheduled post

router.post("/:id/cancel", async (req, res) => {
  try {
    const post = await postService.cancelSchedule(req.params.id);
    res.json(post);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Bulk schedule posts with random distribution
// Body: { postIds: string[], startTime: string, endTime: string, randomizeOrder?: boolean, seed?: number }
router.post("/bulk-schedule", async (req, res) => {
  try {
    const { postIds, startTime, endTime, randomizeOrder, seed, accountId, accountIds } = req.body;
    const targets = accountIds !== undefined
      ? parseAccountIds(accountIds)
      : accountId !== undefined ? parseAccountIds([accountId]) : undefined;

    console.log(`\nBULK SCHEDULE REQUEST RECEIVED:`);
    console.log(`   Post Count: ${postIds?.length || 0}`);
    console.log(`   Start Time: ${startTime}`);
    console.log(`   End Time: ${endTime}`);
    console.log(`   Account ID: ${accountId || "default"}`);
    console.log(`   Randomize Order: ${randomizeOrder || false}`);

    // Validate required fields
    if (!postIds || !Array.isArray(postIds) || postIds.length === 0) {
      console.log(`Invalid request: postIds required`);
      return res.status(400).json({
        error: "postIds array is required and must not be empty",
      });
    }

    if (!startTime || !endTime) {
      console.log(`Invalid request: missing time range`);
      return res.status(400).json({
        error: "startTime and endTime are required",
      });
    }

    // Parse dates
    const startDate = new Date(startTime);
    const endDate = new Date(endTime);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      console.log(`Invalid date format`);
      return res.status(400).json({
        error: "Invalid date format for startTime or endTime",
      });
    }

    console.log(`   Parsed Start: ${startDate.toISOString()}`);
    console.log(`   Parsed End: ${endDate.toISOString()}`);
    console.log(
      `   Duration: ${Math.round(
        (endDate.getTime() - startDate.getTime()) / 60000,
      )} minutes`,
    );

    // Call the bulk scheduling service
    const results = await postService.bulkScheduleWithRandomDistribution(
      postIds,
      startDate,
      endDate,
      {
        randomizeOrder,
        seed,
        accountIds: targets,
      },
    );

    console.log(` Bulk schedule completed successfully`);
    console.log(`   Scheduled ${results.length} posts`);

    // Return scheduled posts with timestamps
    res.json({
      success: true,
      count: results.length,
      posts: results.map((r) => ({
        postId: r.post._id,
        content: r.post.content.substring(0, 50) + "...",
        scheduledAt: r.scheduledAt.toISOString(),
        accountId: r.post.threadsAccountId,
        status: r.post.status,
      })),
      timeRange: {
        start: startDate.toISOString(),
        end: endDate.toISOString(),
        durationMinutes: Math.round(
          (endDate.getTime() - startDate.getTime()) / 60000,
        ),
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Bulk schedule error: ${message}`);
    res.status(400).json({
      success: false,
      error: message,
    });
  }
});

// Cancel bulk scheduled posts
router.post("/bulk-cancel", async (req, res) => {
  try {
    const { postIds } = req.body;

    console.log(`\nBULK CANCEL REQUEST RECEIVED:`);
    console.log(`   Post Count: ${postIds?.length || 0}`);

    // Validate required fields
    if (!postIds || !Array.isArray(postIds) || postIds.length === 0) {
      console.log(`Invalid request: postIds required`);
      return res.status(400).json({
        error: "postIds array is required and must not be empty",
      });
    }

    // Call the cancel scheduling service
    const results = await postService.cancelScheduledPosts(postIds);

    console.log(` Bulk cancel completed successfully`);
    console.log(`   Cancelled ${results.cancelled} posts`);
    console.log(`   Already published ${results.alreadyPublished} posts`);
    console.log(`   Not found ${results.notFound} posts`);

    // Return results
    res.json({
      success: true,
      cancelled: results.cancelled,
      alreadyPublished: results.alreadyPublished,
      notFound: results.notFound,
      total: results.cancelled + results.alreadyPublished + results.notFound,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Bulk cancel error: ${message}`);
    res.status(400).json({
      success: false,
      error: message,
    });
  }
});

// ============================================
// Job Monitoring Endpoints
// ============================================

// Get queue statistics
router.get("/monitoring/stats", async (req, res) => {
  try {
    const stats = await monitoringService.getQueueStats();
    res.json(stats);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Get queue health
router.get("/monitoring/health", async (req, res) => {
  try {
    const health = await monitoringService.getQueueHealth();
    res.json(health);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Get recent jobs
router.get("/monitoring/jobs/recent", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const [jobs, scheduledPosts] = await Promise.all([
      monitoringService.getRecentJobs(limit),
      monitoringService.getScheduledPosts(limit),
    ]);

    // Convert scheduled posts to job-like format for consistency
    const scheduledJobsFromDB = scheduledPosts.map((post) => ({
      id: `scheduled-${post._id}`,
      name: "scheduled-post",
      state: "scheduled",
      data: {
        postId: post._id,
        content: post.content,
      },
      progress: 0,
      attemptsMade: 0,
      maxAttempts: 3,
      timestamp: post.createdAt
        ? new Date(post.createdAt).getTime()
        : Date.now(),
      scheduledAt: post.scheduledAt
        ? new Date(post.scheduledAt).getTime()
        : undefined,
    }));

    res.json({
      ...jobs,
      scheduled: scheduledJobsFromDB,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Get jobs by state
router.get("/monitoring/jobs/state/:state", async (req, res) => {
  try {
    const state = req.params.state as
      | "active"
      | "completed"
      | "failed"
      | "delayed"
      | "waiting";
    const validStates = ["active", "completed", "failed", "delayed", "waiting"];
    if (!validStates.includes(state)) {
      return res.status(400).json({ error: "Invalid state" });
    }
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const jobs = await monitoringService.getJobsByState(state, limit);
    res.json(jobs);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Get specific job details
router.get("/monitoring/jobs/:jobId", async (req, res) => {
  try {
    const job = await monitoringService.getJobDetails(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: "Job not found" });
    }
    res.json(job);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Debug: Check scheduler status and SCHEDULED posts
router.get("/debug/scheduler-status", async (req, res) => {
  try {
    const scheduledPosts = await Post.find({ status: "SCHEDULED" }).limit(5);
    const now = new Date();

    const postsInfo = scheduledPosts.map((post: IPost) => {
      const scheduledTime = post.scheduledAt;
      const isDue = scheduledTime && scheduledTime <= now;
      const timeDiff = scheduledTime
        ? scheduledTime.getTime() - now.getTime()
        : 0;
      const secondsDiff = Math.floor(timeDiff / 1000);

      return {
        id: post._id,
        content: post.content.substring(0, 50),
        scheduledAt: {
          iso: scheduledTime?.toISOString(),
          local: scheduledTime?.toLocaleString(),
        },
        isDue,
        timeDiffSeconds: secondsDiff,
        timeDiffFormatted: isDue
          ? `${Math.abs(secondsDiff)}s ago`
          : `in ${Math.floor(secondsDiff / 3600)}h ${Math.floor(
              (secondsDiff % 3600) / 60,
            )}m`,
        pattern: post.scheduleConfig?.pattern || "ONCE",
      };
    });

    res.json({
      schedulerMessage: "Current scheduled posts status",
      totalScheduledPosts: scheduledPosts.length,
      now: {
        iso: now.toISOString(),
        local: now.toLocaleString(),
      },
      posts: postsInfo,
      instructions: [
        "✓ isDue = true: Post should be published immediately",
        "✓ isDue = false: Post is waiting for its scheduled time",
        "✓ Check timeDiffFormatted to see how long until it runs",
      ],
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Retry failed post
// REQ-POST-003
router.post("/:id/retry", async (req, res) => {
  try {
    if (!isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ error: "Invalid post ID" });
    }
    const post = await postService.retryFailedPost(req.params.id);
    if (post === "not-found") {
      return res.status(404).json({ error: "Post not found" });
    }
    if (post === "conflict") {
      return res.status(409).json({ error: "Only failed posts without a Threads post ID can be retried" });
    }
    res.json({
      success: true,
      message: post.status === PostStatus.SCHEDULED
        ? "Post reset to SCHEDULED - will retry automatically"
        : "Post reset to DRAFT - edit and publish manually",
      post,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Fix stuck PUBLISHING posts (cleanup utility)
router.post("/fix/stuck-publishing", async (req, res) => {
  try {
    // Find all posts stuck in PUBLISHING status for more than 5 minutes
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
    const stuckPosts = await Post.find({
      status: PostStatus.PUBLISHING,
      publishingExecutionId: null,
      updatedAt: { $lt: fiveMinutesAgo },
    });

    if (stuckPosts.length === 0) {
      return res.json({
        success: true,
        message: "No stuck posts found",
        fixed: [],
      });
    }

    const fixed = [];
    for (const post of stuckPosts) {
      // Check if post actually has a threadsPostId (meaning it was published successfully)
      if (post.threadsPostId) {
        // Post was published successfully, just update the status
        post.status = PostStatus.PUBLISHED;
        post.error = undefined;
        post.publishingProgress = {
          status: "published",
          completedAt: new Date(),
          currentStep: "Published successfully (recovered)",
        };
        fixed.push({
          _id: post._id,
          reason: "Post has threadsPostId - was published successfully",
          action: "Updated to PUBLISHED",
        });
      } else {
        // Post failed to publish, mark as failed
        post.status = PostStatus.FAILED;
        post.error = "Publishing timed out (worker stopped responding)";
        post.publishingProgress = {
          status: "failed",
          completedAt: new Date(),
          currentStep: "Publishing failed",
          error: "Worker stopped responding",
        };
        fixed.push({
          _id: post._id,
          reason: "No threadsPostId - publishing likely failed",
          action: "Updated to FAILED",
        });
      }
      await post.save();
    }

    res.json({
      success: true,
      message: `Fixed ${fixed.length} stuck post(s)`,
      fixed,
      stuckCount: stuckPosts.length,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    res.status(500).json({ error: message });
  }
});

// Duplicate post to other accounts
router.post("/:id/duplicate", async (req, res) => {
  try {
    const { targetAccountIds } = req.body;

    if (!targetAccountIds || !Array.isArray(targetAccountIds)) {
      return res.status(400).json({
        error: "targetAccountIds array is required",
      });
    }

    if (targetAccountIds.length === 0) {
      return res.status(400).json({
        error: "At least one target account is required",
      });
    }

    const result = await postService.duplicatePost(
      req.params.id,
      targetAccountIds,
    );

    res.json({
      success: true,
      message: `Post duplicated to ${result.duplicatedPosts.length} account(s)`,
      duplicatedPosts: result.duplicatedPosts.map((p) => ({
        _id: p._id,
        threadsAccountId: p.threadsAccountId,
        content: p.content.substring(0, 50) + "...",
        status: p.status,
      })),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Duplicate post error: ${message}`);
    res.status(400).json({ error: message });
  }
});

// Bulk assign account
router.post("/bulk-assign-account", async (req, res) => {
  try {
    const { postIds, targetAccountId } = req.body;

    if (!postIds || !Array.isArray(postIds) || postIds.length === 0) {
      return res.status(400).json({
        error: "postIds array is required and must not be empty",
      });
    }

    if (!targetAccountId) {
      return res.status(400).json({
        error: "targetAccountId is required",
      });
    }

    const result = await postService.bulkAssignAccount(
      postIds,
      targetAccountId,
    );

    res.json({
      success: true,
      message: `Assigned ${result.modifiedCount} post(s) to account`,
      modifiedCount: result.modifiedCount,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Bulk assign account error: ${message}`);
    res.status(400).json({ error: message });
  }
});

// REQ-PUB-002
router.post("/:id/retry-comment", async (req, res) => {
  try {
    if (!isObjectIdOrHexString(req.params.id)) return res.status(400).json({ error: "Invalid post ID." });
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ error: "Post not found." });
    if (!post.threadsPostId || !post.latestPublishedExecutionId ||
        post.commentStatus !== CommentStatus.FAILED || post.commentNeedsReview ||
        !await commentPublishingService.retry(post.latestPublishedExecutionId)) {
      return res.status(409).json({ error: "This comment cannot be retried. Verify its result on Threads." });
    }
    res.status(202).json({ accepted: true });
  } catch {
    res.status(500).json({ error: "Could not queue the comment retry." });
  }
});

// REQ-UX-002
router.post("/bulk-update-status", (_req, res) => {
  res.status(409).json({ error: "Use the schedule, cancel, publish, or retry action to change post status." });
});

export default router;
