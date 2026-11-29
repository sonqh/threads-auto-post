import {
  Post,
  PostStatus,
} from "../models/Post.js";
import { publishingService } from "./PublishingService.js";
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
    } catch (error: unknown) {
      log.error("Polling scheduler check failed", error);
    } finally {
      this.running = false;
    }
  }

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
