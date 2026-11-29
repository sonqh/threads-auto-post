import { Post, PostStatus, type IPost } from "../models/Post.js";

// REQ-PUB-001
export function recoverLegacyPublishing(post: IPost): Promise<IPost | null> {
  const published = Boolean(post.threadsPostId);
  const error = "An older publishing job may already have reached Threads. Verify the result.";
  return Post.findOneAndUpdate({
    _id: post._id, status: PostStatus.PUBLISHING, publishingExecutionId: null,
    updatedAt: post.updatedAt,
  }, {
    $set: {
      status: published ? PostStatus.PUBLISHED : PostStatus.FAILED,
      publishingNeedsReview: !published,
      publishingProgress: {
        status: published ? "published" : "failed",
        currentStep: published ? "Published" : "Verify result on Threads",
        completedAt: new Date(),
        ...(published ? {} : { error }),
      },
      ...(published ? {} : { error }),
    },
    ...(published && { $unset: { error: 1 } }),
  }, { new: true }).exec();
}
