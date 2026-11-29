import {
  Post,
  PostStatus,
  CommentStatus,
} from "../models/Post.js";
import { postQueue } from "../queue/postQueue.js";
import {
  schedulerQueue,
  getNextExecutionAt,
  setNextExecutionAt,
  getActiveSchedulerJobId,
  setActiveSchedulerJobId,
  clearSchedulerState,
  withSchedulerLock,
  cleanupStaleJobs,
  validateSchedulerState,
} from "../queue/schedulerQueue.js";
import { publishingService } from "./PublishingService.js";
import { log } from "../config/logger.js";

const SCHEDULER_JOB_NAME = "check-due-posts";
const BATCH_WINDOW_MS = 5000; // Execute all posts due within 5 seconds

/**
 * Event-driven scheduler that only runs when posts are due
 * No polling - uses BullMQ delayed jobs and event triggers
 */
export class EventDrivenScheduler {
  private isInitialized = false;

  /**
   * Initialize scheduler on server startup
   */
  async initialize(): Promise<void> {
    if (this.isInitialized) {
      log.warn("Event-driven scheduler already initialized");
      return;
    }

    log.info("Starting Redis-backed event-driven scheduler");

    // Restore scheduler state from Redis
    await this.restoreSchedulerState();

    this.isInitialized = true;
    log.success("Event-driven scheduler initialized");
  }

  /**
   * Restore scheduler state after restart
   * This ensures no scheduled posts are missed
   */
  private async restoreSchedulerState(): Promise<void> {
    try {
      log.info("Restoring scheduler state from Redis...");

      // 🐛 BUG FIX #4: Clean up stale jobs on initialization
      const cleanedCount = await cleanupStaleJobs();
      if (cleanedCount > 0) {
        log.info(`Cleaned up ${cleanedCount} stale jobs`);
      }

      // Validate scheduler state consistency
      const isValid = await validateSchedulerState();
      if (!isValid) {
        log.warn("Scheduler state inconsistent, clearing and rebuilding...");
        await clearSchedulerState();
      }

      // Check if there's an active scheduler job
      const activeJobId = await getActiveSchedulerJobId();
      const nextExecAt = await getNextExecutionAt();

      if (activeJobId) {
        const job = await schedulerQueue.getJob(activeJobId);

        if (job && (await job.getState()) === "delayed") {
          log.info(`Found active scheduler job: ${activeJobId}`);
          log.info(
            `  Next execution: ${new Date(nextExecAt || 0).toISOString()}`
          );
          return;
        }

        // Job doesn't exist or isn't delayed - recreate it
        log.warn("Scheduler job missing or in wrong state, recreating...");
      }

      // Find next scheduled post
      await this.scheduleNextCheck();
    } catch (error) {
      log.error("Failed to restore scheduler state:", {
        error: error instanceof Error ? error.message : String(error),
      });

      // Fallback: schedule a check immediately
      await this.scheduleImmediateCheck();
    }
  }

  /**
   * Main method: Process all posts that are due now
   * This is called by the BullMQ worker when the delayed job executes
   */
  async processDuePosts(): Promise<void> {
    try {
      const now = new Date();
      const windowEnd = new Date(now.getTime() + BATCH_WINDOW_MS);

      log.info(`SCHEDULER CHECK - ${now.toISOString()}`);

      // 🐛 BUG FIX #5: Add defensive status check to prevent re-processing
      // Only query posts with SCHEDULED status to avoid re-processing posts
      // that are already in PUBLISHING or PUBLISHED state
      const duePosts = await Post.find({
        status: PostStatus.SCHEDULED,
        publishingExecutionId: null,
        scheduledAt: {
          $lte: windowEnd, // Posts scheduled up to windowEnd (now + 5s)
        },
      }).sort({ scheduledAt: 1 });

      if (duePosts.length === 0) {
        log.info("No posts due in this window");
      } else {
        log.success(`Found ${duePosts.length} post(s) to process`);

        for (const post of duePosts) {
          try {
            if (post.scheduledAt) {
              await publishingService.accept(post, { occurrenceAt: post.scheduledAt, backoffMs: 5000 });
            }
          } catch (postError) {
            // 🐛 BUG FIX #6: Don't let one post failure stop others
            log.error(`Failed to process post ${post._id}:`, {
              error: postError instanceof Error ? postError.message : String(postError),
            });
            // Continue processing other posts
          }
        }
      }

      // Schedule next check based on upcoming posts
      await this.scheduleNextCheck();

    } catch (error) {
      log.error("Error processing due posts:", {
        error: error instanceof Error ? error.message : String(error),
      });

      // 🐛 BUG FIX #6: Improved error recovery
      try {
        // On error, schedule next check in 60 seconds as fallback
        await this.scheduleCheckAt(new Date(Date.now() + 60000));
      } catch (scheduleError) {
        log.error("Failed to schedule fallback check:", {
          error: scheduleError instanceof Error ? scheduleError.message : String(scheduleError),
        });
        // 🐛 BUG FIX #7: Clear Redis state if we can't recover
        await clearSchedulerState();
      }
    }
  }

  /**
   * Schedule the next scheduler check based on earliest due post
   * 🐛 BUG FIX #9: Add retry logic for better self-healing
   */
  async scheduleNextCheck(): Promise<void> {
    const maxRetries = 3;
    let attempt = 0;
    
    while (attempt < maxRetries) {
      try {
        // Find the earliest scheduled post
        const earliestPost = await Post.findOne({
          status: PostStatus.SCHEDULED,
          publishingExecutionId: null,
          scheduledAt: { $ne: null },
        }).sort({ scheduledAt: 1 });

        if (!earliestPost?.scheduledAt) {
          log.info("No upcoming scheduled posts");
          await clearSchedulerState();
          return;
        }

        const nextCheckTime = earliestPost.scheduledAt;
        await this.scheduleCheckAt(nextCheckTime);
        return; // Success, exit retry loop
      } catch (error) {
        attempt++;
        const isLastAttempt = attempt >= maxRetries;
        
        log.error(`Failed to schedule next check (attempt ${attempt}/${maxRetries}):`, {
          error: error instanceof Error ? error.message : String(error),
        });
        
        if (isLastAttempt) {
          log.error("Scheduler failed to self-heal after retries. Manual intervention may be needed.");
          // Clear state to allow fresh start
          await clearSchedulerState();
        } else {
          // Exponential backoff: 1s, 2s, 4s
          const backoffMs = Math.pow(2, attempt - 1) * 1000;
          log.info(`Retrying in ${backoffMs}ms...`);
          await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
      }
    }
  }

  /**
   * Schedule a check at a specific time
   * 🐛 BUG FIX #1: Use distributed lock to prevent race conditions
   * 🐛 BUG FIX #8: Handle locked jobs gracefully
   */
  private async scheduleCheckAt(checkTime: Date): Promise<void> {
    const now = Date.now();
    const checkTimestamp = checkTime.getTime();
    const delay = Math.max(0, checkTimestamp - now);

    // 🐛 BUG FIX #1: Execute with distributed lock for atomic operation
    const result = await withSchedulerLock(async () => {
      try {
        // Remove existing scheduler job if any
        const existingJobId = await getActiveSchedulerJobId();
        if (existingJobId) {
          const existingJob = await schedulerQueue.getJob(existingJobId);
          if (existingJob) {
            // 🐛 BUG FIX #8: Check job state before removing
            const state = await existingJob.getState();
            if (existingJobId === `scheduler-check-${checkTimestamp}` &&
                (state === "delayed" || state === "waiting" || state === "active")) return;
            
            // Only remove if job is not locked (active)
            if (state === "active" || state === "waiting-children") {
              log.debug(`Skipping removal of active job ${existingJobId}, will replace on completion`);
              // Don't remove active jobs - let them complete
              // The new job will take over after the active one finishes
            } else {
              try {
                await existingJob.remove();
                log.info(`Removed previous scheduler job: ${existingJobId}`);
              } catch (removeError: any) {
                // If removal fails (e.g. job just became active), it's ok
                // The job will auto-remove due to removeOnComplete setting
                log.debug(`Could not remove job ${existingJobId}: ${removeError.message}`);
              }
            }
          }
        }

        // Create new scheduler job
        const jobId = `scheduler-check-${checkTimestamp}`;
        await schedulerQueue.add(
          SCHEDULER_JOB_NAME,
          { checkTime: checkTimestamp },
          {
            jobId,
            delay,
            attempts: 3,
            removeOnComplete: { count: 5 },
            removeOnFail: { count: 10 },
          }
        );

        // Persist state
        await setNextExecutionAt(checkTimestamp);
        await setActiveSchedulerJobId(jobId);

        const delaySeconds = Math.floor(delay / 1000);
        log.info(
          `Next check scheduled in ${delaySeconds}s at ${checkTime.toISOString()}`
        );

        return true;
      } catch (error) {
        log.error("Failed to schedule check:", {
          error: error instanceof Error ? error.message : String(error),
        });
        // 🐛 BUG FIX #7: Clear state on failure
        await clearSchedulerState();
        throw error;
      }
    });

    if (result === null) {
      log.warn("Could not acquire scheduler lock, another instance may be scheduling");
    }
  }

  /**
   * Schedule an immediate check (used on startup or after errors)
   */
  async scheduleImmediateCheck(): Promise<void> {
    await this.scheduleCheckAt(new Date(Date.now() + 1000));
  }

  /**
   * EVENT HANDLERS
   * These are called when posts are created/updated/deleted
   */

  /**
   * Called when a post is scheduled (created or rescheduled)
   * 🐛 BUG FIX #2: Improved error handling in event handler
   */
  async onPostScheduled(postId: string, scheduledAt: Date): Promise<void> {
    try {
      log.info(
        `Event: Post ${postId} scheduled for ${scheduledAt.toISOString()}`
      );

      const currentNextExec = await getNextExecutionAt();

      // If this post is due before the current next execution, reschedule
      if (!currentNextExec || scheduledAt.getTime() < currentNextExec) {
        log.info("Rescheduling: New post is due earlier");
        await this.scheduleNextCheck();
      } else {
        log.info(
          `Post scheduled for ${scheduledAt.toISOString()} (after current next check)`
        );
      }
    } catch (error) {
      log.error("Failed to handle onPostScheduled event:", {
        error: error instanceof Error ? error.message : String(error),
        postId,
        scheduledAt: scheduledAt.toISOString(),
      });
      // Don't throw - this is an event handler, we don't want to break the caller
      // Schedule an immediate check as fallback
      try {
        await this.scheduleImmediateCheck();
      } catch (fallbackError) {
        log.error("Failed to schedule fallback check:", {
          error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        });
      }
    }
  }

  /**
   * Called when a scheduled post is cancelled or deleted
   * 🐛 BUG FIX #2: Improved error handling in event handler
   */
  async onPostCancelled(postId: string): Promise<void> {
    try {
      log.info(`Event: Post ${postId} cancelled`);

      // If the cancelled post was the next scheduled post, find new next post
      const currentNextExec = await getNextExecutionAt();
      const earliestPost = await Post.findOne({
        status: PostStatus.SCHEDULED,
        publishingExecutionId: null,
        scheduledAt: { $ne: null },
      }).sort({ scheduledAt: 1 });

      if (
        !earliestPost ||
        !earliestPost.scheduledAt ||
        earliestPost.scheduledAt.getTime() !== currentNextExec
      ) {
        log.info("Rescheduling: Next post changed after cancellation");
        await this.scheduleNextCheck();
      } else {
        log.info("No reschedule needed, next post unchanged");
      }
    } catch (error) {
      log.error("Failed to handle onPostCancelled event:", {
        error: error instanceof Error ? error.message : String(error),
        postId,
      });
      // Don't throw - schedule fallback check
      try {
        await this.scheduleNextCheck();
      } catch (fallbackError) {
        log.error("Failed to schedule fallback check:", {
          error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        });
      }
    }
  }

  /**
   * Process failed comments (can run periodically or be event-triggered)
   */
  async processFailedComments(): Promise<void> {
    try {
      const maxRetries = parseInt(process.env.COMMENT_MAX_RETRIES || "3", 10);

      const postsWithFailedComments = await Post.find({
        status: PostStatus.PUBLISHED,
        threadsPostId: { $exists: true, $ne: null },
        commentStatus: CommentStatus.FAILED,
        comment: { $exists: true, $ne: "" },
        commentRetryCount: { $lt: maxRetries },
      }).limit(5);

      if (postsWithFailedComments.length === 0) {
        return;
      }

      log.info(`Retrying ${postsWithFailedComments.length} failed comments`);

      for (const post of postsWithFailedComments) {
        try {
          const jobId = `comment-retry-${post._id}-${Date.now()}`;
          await postQueue.add(
            "publish-post",
            {
              postId: post._id,
              commentOnlyRetry: true,
            },
            {
              jobId,
              attempts: 1,
            }
          );

          log.info(`Queued comment retry for ${post._id}`);
        } catch (error) {
          log.error(`Failed to queue comment retry for ${post._id}:`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      log.error("Error in processFailedComments:", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export const eventDrivenScheduler = new EventDrivenScheduler();
