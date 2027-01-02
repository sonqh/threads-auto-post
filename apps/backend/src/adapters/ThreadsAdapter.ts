import axios from "axios";
import {
  BasePlatformAdapter,
  PublishPostData,
  PublishResult,
  CommentPublishResult,
} from "./BasePlatformAdapter.js";
import { log } from "../config/logger.js";
import { sleep } from "../services/shutdown.js";

interface ThreadsMediaContainer {
  id: string;
}

// Meta needs seconds to prepare media. Never ask more often than this.
const readinessInterval = 5000;

export class ThreadsAdapter extends BasePlatformAdapter {
  private userId: string;
  private accessToken: string;
  private apiVersion: string;
  private baseUrl: string;

  constructor(userId?: string, accessToken?: string, private readonly signal?: AbortSignal) {
    super();
    this.userId = userId || process.env.THREADS_USER_ID || "";
    this.accessToken = accessToken || process.env.THREADS_ACCESS_TOKEN || "";
    this.apiVersion = process.env.THREADS_API_VERSION || "v1.0";
    this.baseUrl = `https://graph.threads.net/${this.apiVersion}`;

    if (!this.userId || !this.accessToken) {
      log.warn(
        "Threads credentials not configured. Set THREADS_USER_ID and THREADS_ACCESS_TOKEN or pass them as constructor parameters."
      );
    }
  }

  getName(): string {
    return "Threads";
  }

  async validateMedia(url: string): Promise<boolean> {
    try {
      const response = await axios.head(url, { timeout: 5000 });
      return response.status === 200;
    } catch (error) {
      log.error(`Media validation failed for ${url}`, error);
      return false;
    }
  }

  /**
   * Extract URLs from text
   */
  private extractUrls(text: string): string[] {
    const urlRegex = /https?:\/\/[^\s]+/g;
    return text.match(urlRegex) || [];
  }

  // REQ-PUB-002
  splitComment(text: string): string[] {
    const parts: string[] = [];
    let part = "";
    let links = 0;
    for (const token of text.split(/(\s+)/)) {
      const count = this.extractUrls(token).length;
      if (count && links === 5) {
        parts.push(part.trim());
        part = "";
        links = 0;
      }
      part += token;
      links += count;
    }
    if (part.trim()) parts.push(part.trim());
    return parts;
  }

  createReplyContainer(postId: string, text: string): Promise<string> {
    return this.createCommentContainer(postId, text);
  }

  // REQ-PUB-001
  async createPostContainer(data: PublishPostData): Promise<string> {
    if (!this.userId || !this.accessToken) throw new Error("Threads credentials are missing");
    if (data.videoUrl) return this.createVideoContainer(data.content, data.videoUrl);
    if (data.mediaUrls && data.mediaUrls.length > 1) {
      return this.createCarouselContainer(data.content, data.mediaUrls);
    }
    if (data.mediaUrls?.length === 1) {
      return this.createImageContainer(data.content, data.mediaUrls[0]);
    }
    return this.createTextContainer(data.content);
  }

  sendContainerOnce(containerId: string): Promise<string> {
    return this.publishContainer(containerId, 1);
  }

  async publishPost(data: PublishPostData): Promise<PublishResult> {
    let commentResult: CommentPublishResult | undefined;

    try {
      log.info("Starting publishPost", {
        hasComment: !!data.comment,
        skipComment: data.skipComment || false,
        hasVideoUrl: !!data.videoUrl,
        mediaUrlsCount: data.mediaUrls?.length || 0,
        contentLength: data.content.length,
        commentLength: data.comment?.length || 0,
      });

      // ✅ PHASE 2: Report initial progress
      data.progressCallback?.("Starting publish process...");

      if (!this.userId || !this.accessToken) {
        return {
          success: false,
          error: "Threads credentials not configured",
        };
      }

      const containerId = await this.createPostContainer(data);

      // Step 2: Publish the container
      // ✅ PHASE 2: Report progress
      data.progressCallback?.("Waiting for media processing...");
      
      // WAIT for container to be ready - Fixes race condition (Code 24)
      if (await this.waitForContainerStatus(containerId) === "PUBLISHED") {
        throw new Error("Container already published. Verify the post on Threads.");
      }
      
      data.progressCallback?.("Publishing to Threads API...");
      log.info(`Publishing container ${containerId}`);
      const postId = await this.publishContainer(containerId);
      log.thread(`Post published successfully with ID: ${postId}`);

      // Step 3: Handle comments (unless skipComment is true)
      // Comment failures should NOT fail the entire post - track separately
      if (data.comment && !data.skipComment) {
        // ✅ PHASE 2: Report progress
        data.progressCallback?.("Creating comment...");
        log.info("Publishing comment separately from post...");
        commentResult = await this.publishComment(postId, data.comment);

        if (!commentResult.success) {
          log.warn(
            `Comment failed but post succeeded. Comment error: ${commentResult.error}`
          );
          // Don't throw - post is still successful
        }
      }

      return {
        success: true,
        platformPostId: postId,
        commentResult, // Include comment result for separate tracking
      };
    } catch (error: any) {
      log.error("Error in publishPost", {
        errorType: error.constructor.name,
        errorMessage: error.message,
      });

      if (axios.isAxiosError(error)) {
        log.error("Threads API error", {
          status: error.response?.status,
          statusText: error.response?.statusText,
          errorMessage: error.response?.data?.error?.message,
          errorCode: error.response?.data?.error?.code,
          errorType: error.response?.data?.error?.type,
          errorUserMsg: error.response?.data?.error?.error_user_msg,
          requestUrl: error.config?.url,
          requestMethod: error.config?.method,
        });
      } else {
        log.error("Threads publish error", {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      }

      // Extract error message from Threads API response
      let errorMessage = "Failed to publish to Threads";

      if (error.response?.data?.error) {
        const apiError = error.response.data.error;
        errorMessage =
          apiError.message || apiError.error_user_msg || errorMessage;

        // Check for token expiration
        if (apiError.code === 190 || errorMessage.includes("expired")) {
          errorMessage = `Access token has expired. Please refresh your token. Details: ${errorMessage}`;
        }
      } else if (error.message) {
        errorMessage = error.message;
      }

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Publish a comment to an existing post
   * This method is idempotent and always replies to the ORIGINAL post ID
   * to ensure comments are not chained as replies to each other
   */
  async publishComment(
    originPostId: string,
    comment: string
  ): Promise<CommentPublishResult> {
    try {
      log.info("Starting publishComment", {
        originPostId,
        commentLength: comment.length,
      });

      // Check if comment has more than 5 links - split if needed
      const commentUrls = this.extractUrls(comment);
      log.info("Analyzing comment", {
        totalUrls: commentUrls.length,
        commentLength: comment.length,
      });

      let lastCommentId: string | undefined;

      if (commentUrls.length > 5) {
        // Split comment into multiple parts
        const commentParts = this.splitComment(comment);
        log.info(
          `Comment split into ${commentParts.length} parts due to link limit`
        );

        // IMPORTANT: All comment parts reply to the ORIGINAL POST, not to each other
        for (let i = 0; i < commentParts.length; i++) {
          const part = commentParts[i];
          const partUrls = this.extractUrls(part);

          log.info(`Posting comment part ${i + 1}/${commentParts.length}`, {
            urlCount: partUrls.length,
            textLength: part.length,
            replyingTo: originPostId,
            note: "All parts reply to original post",
          });

          if (i > 0) {
            // Wait 30s between comments to avoid rate limiting
            await new Promise((resolve) => setTimeout(resolve, 30000));
          }

          const commentContainerId = await this.createCommentContainer(
            originPostId,
            part
          );
          log.debug(` Comment container created: ${commentContainerId}`);

          // WAIT for container to be ready - Fixes race condition (Code 24)
          if (await this.waitForContainerStatus(commentContainerId, 60_000) === "PUBLISHED") {
            throw new Error("Container already published. Verify the comment on Threads.");
          }

          lastCommentId = await this.publishContainer(commentContainerId);
          log.success(
            `Comment part ${i + 1} published with ID: ${lastCommentId}`
          );
        }
      } else {
        // Single comment
        log.info("Comment within link limit, posting single comment", {
          urlCount: commentUrls.length,
        });

        const commentContainerId = await this.createCommentContainer(
          originPostId,
          comment
        );
        log.debug(` Comment container created: ${commentContainerId}`);

        // WAIT for container to be ready - Fixes race condition (Code 24)
        if (await this.waitForContainerStatus(commentContainerId, 60_000) === "PUBLISHED") {
          throw new Error("Container already published. Verify the comment on Threads.");
        }

        lastCommentId = await this.publishContainer(commentContainerId);
        log.success(`Comment published with ID: ${lastCommentId}`);
      }

      return {
        success: true,
        commentId: lastCommentId,
      };
    } catch (error: any) {
      log.error("Error in publishComment", {
        errorType: error.constructor.name,
        errorMessage: error.message,
        originPostId,
      });

      // Extract error message
      let errorMessage = "Failed to publish comment";
      if (axios.isAxiosError(error) && error.response?.data?.error) {
        const apiError = error.response.data.error;
        errorMessage =
          apiError.message || apiError.error_user_msg || errorMessage;
      } else if (error.message) {
        errorMessage = error.message;
      }

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  private async createTextContainer(text: string): Promise<string> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/${this.userId}/threads`,
        {
          media_type: "TEXT",
          text,
          access_token: this.accessToken,
        },
        { timeout: 30_000, signal: this.signal },
      );
      return response.data.id;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        log.debug("Threads text container request failed", {
          status: error.response?.status,
          code: error.response?.data?.error?.code ?? error.code,
        });
      }
      throw error;
    }
  }

  private async createCommentContainer(
    replyToId: string,
    text: string
  ): Promise<string> {
    try {
      log.debug(`Creating comment for post ${replyToId}`, {
        textLength: text.length,
      });
      const response = await axios.post(
        `${this.baseUrl}/${this.userId}/threads`,
        {
          media_type: "TEXT",
          text,
          reply_to_id: replyToId,
          access_token: this.accessToken,
        },
        { timeout: 30_000, signal: this.signal },
      );
      log.debug(`Comment container created: ${response.data.id}`);
      return response.data.id;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        log.debug("Threads comment container request failed", {
          status: error.response?.status,
          code: error.response?.data?.error?.code ?? error.code, replyToId,
        });
      }
      throw error;
    }
  }

  private async createImageContainer(
    text: string,
    imageUrl: string
  ): Promise<string> {
    try {
      const payload = {
        media_type: "IMAGE",
        image_url: imageUrl,
        text,
        access_token: this.accessToken,
      };

      log.debug("Sending image container request", {
        url: `${this.baseUrl}/${this.userId}/threads`,
        payloadKeys: Object.keys(payload),
      });

      const response = await axios.post(
        `${this.baseUrl}/${this.userId}/threads`,
        payload,
        { timeout: 30_000, signal: this.signal },
      );

      log.debug("Image container created", {
        containerId: response.data.id,
        status: response.status,
      });

      return response.data.id;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        log.debug("Threads image container request failed", {
          status: error.response?.status,
          code: error.response?.data?.error?.code ?? error.code,
        });
      }
      throw error;
    }
  }

  private async createVideoContainer(
    text: string,
    videoUrl: string
  ): Promise<string> {
    const response = await axios.post(
      `${this.baseUrl}/${this.userId}/threads`,
      {
        media_type: "VIDEO",
        video_url: videoUrl,
        text,
        access_token: this.accessToken,
      },
      { timeout: 30_000, signal: this.signal },
    );
    return response.data.id;
  }

  private async createCarouselContainer(
    text: string,
    mediaUrls: string[]
  ): Promise<string> {
    log.debug(`Creating carousel with ${mediaUrls.length} items`);

    // Create individual media containers (supports both images and videos)
    const mediaContainerIds: string[] = [];

    for (let i = 0; i < mediaUrls.slice(0, 10).length; i++) {
      const mediaUrl = mediaUrls[i];
      const mediaType = this.detectMediaType(mediaUrl);

      log.debug(`  Creating child ${i + 1}/${mediaUrls.length}: ${mediaType}`);

      const payload: any = {
        media_type: mediaType,
        is_carousel_item: true,
        access_token: this.accessToken,
      };

      if (mediaType === "VIDEO") {
        payload.video_url = mediaUrl;
      } else {
        payload.image_url = mediaUrl;
      }

      try {
        const response = await axios.post(
          `${this.baseUrl}/${this.userId}/threads`,
          payload,
          { timeout: 30_000, signal: this.signal },
        );
        const childId = response.data.id;
        mediaContainerIds.push(childId);
        log.debug(`   Child ${i + 1} created: ${childId}`);
      } catch (error) {
        log.debug("Threads carousel child request failed", {
          index: i + 1,
          status: axios.isAxiosError(error) ? error.response?.status : undefined,
        });
        throw error;
      }
    }

    log.debug(`All ${mediaContainerIds.length} carousel items created`);
    log.debug(`Carousel child IDs: ${mediaContainerIds.join(", ")}`);

    // Wait briefly for all children to be processed (optional but recommended)
    await sleep(1000, this.signal);

    // Create carousel container
    log.debug("Creating carousel container");
    try {
      const response = await axios.post(
        `${this.baseUrl}/${this.userId}/threads`,
        {
          media_type: "CAROUSEL",
          children: mediaContainerIds,
          text,
          access_token: this.accessToken,
        },
        { timeout: 30_000, signal: this.signal },
      );
      log.debug(`Carousel container created: ${response.data.id}`);
      return response.data.id;
    } catch (error) {
      log.debug("Threads carousel container request failed", {
        status: axios.isAxiosError(error) ? error.response?.status : undefined,
        childIds: mediaContainerIds,
      });
      throw error;
    }
  }

  private detectMediaType(url: string): "IMAGE" | "VIDEO" {
    const videoExtensions = [
      ".mp4",
      ".mov",
      ".avi",
      ".webm",
      ".mkv",
      ".flv",
      ".wmv",
      ".m4v",
    ];
    const lowerUrl = url.toLowerCase();
    return videoExtensions.some((ext) => lowerUrl.includes(ext))
      ? "VIDEO"
      : "IMAGE";
  }

  private async publishContainer(
    containerId: string,
    maxRetries: number = 3
  ): Promise<string> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        log.debug("Sending Threads container", { containerId, attempt, maxRetries });

        const payload = {
          creation_id: containerId,
          access_token: this.accessToken,
        };

        const response = await axios.post(
          `${this.baseUrl}/${this.userId}/threads_publish`,
          payload,
          { timeout: 30_000 }
        );

        log.debug("Threads confirmed the container", {
          publishedId: response.data.id,
          status: response.status,
          containerId,
          attempt,
        });

        return response.data.id;
      } catch (error) {
        lastError = error as Error;

        if (axios.isAxiosError(error)) {
          const status = error.response?.status;
          const errorMessage =
            error.response?.data?.error?.message || error.message;

          log.debug(
            "Threads publish request failed",
            {
              status,
              code: error.response?.data?.error?.code ?? error.code,
              containerId,
              attempt, maxRetries,
            }
          );

          // Retry on 5xx server errors or specific transient errors
          const isRetryable = status && status >= 500 && status < 600;
          const isTransientError =
            errorMessage?.toLowerCase().includes("unexpected error") ||
            errorMessage?.toLowerCase().includes("retry");

          if ((isRetryable || isTransientError) && attempt < maxRetries) {
            const delay = 5000 * attempt; // 5s, 10s, 15s
            log.warn(`Retrying in ${delay / 1000}s due to server error...`);
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
        }

        // Non-retryable error or max retries reached
        throw error;
      }
    }

    // Should not reach here, but just in case
    throw lastError || new Error("Failed to publish container after retries");
  }

  /**
   * Check the status of a media container
   */
  async checkContainerStatus(containerId: string, signal?: AbortSignal): Promise<{
    status: "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED";
    errorMessage?: string;
  }> {
    try {
      const response = await axios.get(
        `${this.baseUrl}/${containerId}`,
        {
          timeout: 15_000,
          signal,
          params: {
            fields: "status,error_message",
            access_token: this.accessToken,
          },
        }
      );
      
      const { status, error_message } = response.data;
      return { status, errorMessage: error_message };
    } catch (error) {
      log.debug("Threads container status request failed", {
        containerId,
        status: axios.isAxiosError(error) ? error.response?.status : undefined,
      });
      throw error;
    }
  }

  /**
   * Wait for a container to be ready for publishing. The limit includes request time.
   * Stop at a final status, a refused request, a shutdown or the limit. REQ-WAKE-003
   */
  async waitForContainerStatus(
    containerId: string, 
    timeoutMs: number = 300000 // 5 minutes default timeout (video processing can be slow)
  ): Promise<"FINISHED" | "PUBLISHED"> {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), timeoutMs);
    const signal = this.signal ? AbortSignal.any([this.signal, limit.signal]) : limit.signal;
    const endsAt = Date.now() + timeoutMs;

    log.debug("Waiting for Threads container", { containerId });
    try {
      while (!signal.aborted) {
        const result = await this.checkContainerStatus(containerId, signal).catch((error: unknown) => {
          const status = axios.isAxiosError(error) ? error.response?.status : undefined;
          // A lost connection, a rate limit or a server error says nothing about the container.
          if (signal.aborted || (axios.isAxiosError(error) && (!status || status === 429 || status >= 500))) return;
          throw error;
        });
        if (result?.status === "FINISHED" || result?.status === "PUBLISHED") return result.status;
        if (result?.status === "ERROR") {
          throw new Error(`Container creation failed: ${result.errorMessage || "Unknown error"}`);
        }
        if (result?.status === "EXPIRED") throw new Error(`Container ${containerId} has expired`);
        if (Date.now() + readinessInterval >= endsAt) break;
        await sleep(readinessInterval, signal).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
    }
    if (this.signal?.aborted) throw new Error("The worker is shutting down");
    throw new Error(`Timeout waiting for container ${containerId} to be ready`);
  }
}
