#!/usr/bin/env node
/**
 * Cleanup Script for Stuck Posts
 * 
 * This script fixes posts that are stuck in PUBLISHING status due to:
 * - Legacy code that didn't update status properly
 * - Worker crashes during publishing
 * - Jobs that timed out without cleanup
 * 
 * Usage:
 *   npm run cleanup-stuck-posts
 *   
 * Or with custom timeout:
 *   npm run cleanup-stuck-posts -- --timeout 120
 */

import dotenv from "dotenv";
import { connectDatabase } from "../config/database.js";
import { Post, PostStatus } from "../models/Post.js";
import { recoverLegacyPublishing } from "../services/recoverLegacyPublishing.js";

dotenv.config();

// Default timeout: 5 minutes (same as job timeout)
const DEFAULT_TIMEOUT_SECONDS = 5 * 60;

interface CleanupStats {
  total: number;
  fixed: number;
  skipped: number;
  errors: number;
}

async function cleanupStuckPosts(timeoutSeconds: number = DEFAULT_TIMEOUT_SECONDS) {
  console.log("\nStarting cleanup of stuck posts...\n");
  
  const stats: CleanupStats = {
    total: 0,
    fixed: 0,
    skipped: 0,
    errors: 0,
  };

  try {
    await connectDatabase();
    console.log("Connected to database\n");

    // Find all posts stuck in PUBLISHING status
    const stuckPosts = await Post.find({
      status: PostStatus.PUBLISHING,
      publishingExecutionId: null,
    });

    stats.total = stuckPosts.length;
    console.log(`Found ${stats.total} posts in PUBLISHING status\n`);

    if (stats.total === 0) {
      console.log("No stuck posts found! Database is clean.\n");
      return stats;
    }

    const cutoffTime = new Date(Date.now() - timeoutSeconds * 1000);
    console.log(`Cutoff time: ${cutoffTime.toISOString()}`);
    console.log(`Recovering legacy posts stuck for more than ${timeoutSeconds}s\n`);

    for (const post of stuckPosts) {
      const startedAt = post.publishingProgress?.startedAt ?? post.updatedAt;
      if (startedAt >= cutoffTime) {
        stats.skipped++;
        continue;
      }
      const recovered = await recoverLegacyPublishing(post);
      if (!recovered) {
        stats.skipped++;
        continue;
      }
      stats.fixed++;
      console.log(`Post ${post._id}: ${recovered.publishingNeedsReview ? "Needs review on Threads" : "Recovered recorded publication"}`);
    }

    console.log("\n" + "=".repeat(60));
    console.log("Cleanup Summary:");
    console.log("=".repeat(60));
    console.log(`Total posts checked:     ${stats.total}`);
    console.log(`Recovered:                ${stats.fixed}`);
    console.log(`Skipped:                  ${stats.skipped}`);
    console.log(`Errors:                   ${stats.errors}`);
    console.log("=".repeat(60) + "\n");

  } catch (error) {
    console.error("\nCleanup failed:", error);
    stats.errors++;
  }

  return stats;
}

// Parse command line arguments
const args = process.argv.slice(2);
let timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--timeout" && args[i + 1]) {
    timeoutSeconds = parseInt(args[i + 1], 10);
    if (isNaN(timeoutSeconds) || timeoutSeconds <= 0) {
      console.error("Invalid timeout value. Using default:", DEFAULT_TIMEOUT_SECONDS);
      timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;
    }
  }
}

// Run cleanup
cleanupStuckPosts(timeoutSeconds)
  .then(() => {
    console.log("Cleanup script finished. Exiting...\n");
    process.exit(0);
  })
  .catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
  });
