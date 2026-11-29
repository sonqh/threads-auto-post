import {
  Post,
  PostStatus,
  CommentStatus,
} from "../models/Post.js";
import { publishingService } from "./PublishingService.js";
import { postQueue } from "../queue/postQueue.js";
import { log } from "../config/logger.js";

export class SchedulerService {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), 60_000);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.processScheduledPosts();
      await this.processFailedComments();
    } catch (error: unknown) {
      log.error("Polling scheduler check failed", error);
    } finally {
      this.running = false;
    }
  }

  /**
   * Process posts with failed comments that need retry
   */
  private async processFailedComments(): Promise<void> {
    try {
      const maxRetries = parseInt(process.env.COMMENT_MAX_RETRIES || "3", 10);

      // Find published posts with failed comments that haven't exceeded retry limit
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

      log.info(
        `Found ${postsWithFailedComments.length} posts with failed comments to retry`
      );

      for (const post of postsWithFailedComments) {
        try {
          const jobId = `comment-retry-${post._id}-${Date.now()}`;

          await postQueue.add(
            "publish-post",
            {
              postId: post._id,
              commentOnlyRetry: true, // Signal to worker this is comment-only retry
            },
            {
              jobId,
              attempts: 1, // Single attempt for comment retry
            }
          );

          log.info(`Queued comment retry for post ${post._id}`);
        } catch (error) {
          log.error(`Failed to queue comment retry for post ${post._id}:`, {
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

  /**
   * Check for scheduled posts that are due and publish them
   */
  // REQ-PUB-001
  async processScheduledPosts(): Promise<void> {
    const posts = await Post.find({
      status: PostStatus.SCHEDULED, scheduledAt: { $lte: new Date() }, publishingExecutionId: null,
    }).sort({ scheduledAt: 1 });
    for (const post of posts) {
      if (!post.scheduledAt) continue;
      try {
        await publishingService.accept(post, { occurrenceAt: post.scheduledAt });
      } catch (error: unknown) {
        log.error(`Could not queue scheduled post ${post._id}`, error);
      }
    }
  }
}

export const schedulerService = new SchedulerService();
