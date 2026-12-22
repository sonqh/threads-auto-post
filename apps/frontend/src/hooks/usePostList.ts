import { useState, useCallback, useRef } from "react";
import type { Post, PostStatusType } from "../types";
import { getApiErrorMessage, postsApi } from "../lib/api";

export const usePostList = (initialStatus?: PostStatusType) => {
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const latestRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(50);

  const fetchPosts = useCallback(
    async (
      status?: PostStatusType | string,
      pageNum = 0,
      pageLimit?: number,
      accountId?: string,
      quiet = false,
    ): Promise<boolean> => {
      const request = ++latestRequest.current;
      if (!quiet) setLoading(true);
      if (!quiet) setError(null);
      try {
        const finalLimit = pageLimit ?? limit;
        const result = await postsApi.getPosts({
          status,
          limit: finalLimit,
          skip: pageNum * finalLimit,
          accountId,
        });
        if (request !== latestRequest.current) return true;
        setPosts(result.posts);
        setTotal(result.total);
        setPage(pageNum);
        setError(null);
        return true;
      } catch (err) {
        // A quiet refresh keeps the last posts on screen. The live indicator reports the failure.
        if (request === latestRequest.current && !quiet) setError(getApiErrorMessage(err, "Could not load posts."));
        return false;
      } finally {
        if (request === latestRequest.current) setLoading(false);
      }
    },
    [limit]
  );

  const refetch = useCallback(
    () => fetchPosts(initialStatus, page),
    [fetchPosts, initialStatus, page]
  );

  const deletePost = useCallback(async (id: string) => {
    try {
      await postsApi.deletePost(id);
      setPosts((prev) => prev.filter((p) => p._id !== id));
    } catch (err) {
      throw err instanceof Error ? err : new Error("Failed to delete post");
    }
  }, []);

  const bulkDelete = useCallback(async (ids: string[]) => {
    try {
      await postsApi.bulkDelete(ids);
      setPosts((prev) => prev.filter((p) => !ids.includes(p._id)));
    } catch (err) {
      throw err instanceof Error ? err : new Error("Failed to delete posts");
    }
  }, []);

  const createPost = useCallback(async (data: Partial<Post>): Promise<Post> => {
    try {
      // Ensure types are properly cast for the API
      const apiData = {
        ...data,
        status: data.status as
          | "DRAFT"
          | "SCHEDULED"
          | "PUBLISHED"
          | "FAILED"
          | undefined,
        postType: data.postType as
          | "TEXT"
          | "IMAGE"
          | "CAROUSEL"
          | "VIDEO"
          | undefined,
        scheduledAt:
          data.scheduledAt instanceof Date
            ? data.scheduledAt.toISOString()
            : data.scheduledAt,
        createdAt:
          data.createdAt instanceof Date
            ? data.createdAt.toISOString()
            : data.createdAt,
        updatedAt:
          data.updatedAt instanceof Date
            ? data.updatedAt.toISOString()
            : data.updatedAt,
        publishingProgress: data.publishingProgress
          ? {
              ...data.publishingProgress,
              startedAt:
                data.publishingProgress.startedAt instanceof Date
                  ? data.publishingProgress.startedAt.toISOString()
                  : data.publishingProgress.startedAt,
              completedAt:
                data.publishingProgress.completedAt instanceof Date
                  ? data.publishingProgress.completedAt.toISOString()
                  : data.publishingProgress.completedAt,
            }
          : undefined,
      };
      const newPost = await postsApi.createPost(apiData);
      setPosts((prev) => [newPost, ...prev]);
      setTotal((prev) => prev + 1);
      return newPost;
    } catch (err) {
      throw err instanceof Error ? err : new Error("Failed to create post");
    }
  }, []);

  const updatePost = useCallback(async (id: string, data: Partial<Post>) => {
    try {
      // Ensure types are properly cast for the API
      const apiData = {
        ...data,
        status: data.status as
          | "DRAFT"
          | "SCHEDULED"
          | "PUBLISHED"
          | "FAILED"
          | undefined,
        postType: data.postType as
          | "TEXT"
          | "IMAGE"
          | "CAROUSEL"
          | "VIDEO"
          | undefined,
        scheduledAt:
          data.scheduledAt instanceof Date
            ? data.scheduledAt.toISOString()
            : data.scheduledAt,
        createdAt:
          data.createdAt instanceof Date
            ? data.createdAt.toISOString()
            : data.createdAt,
        updatedAt:
          data.updatedAt instanceof Date
            ? data.updatedAt.toISOString()
            : data.updatedAt,
        publishingProgress: data.publishingProgress
          ? {
              ...data.publishingProgress,
              startedAt:
                data.publishingProgress.startedAt instanceof Date
                  ? data.publishingProgress.startedAt.toISOString()
                  : data.publishingProgress.startedAt,
              completedAt:
                data.publishingProgress.completedAt instanceof Date
                  ? data.publishingProgress.completedAt.toISOString()
                  : data.publishingProgress.completedAt,
            }
          : undefined,
      };
      const updated = await postsApi.updatePost(id, apiData);
      setPosts((prev) => prev.map((p) => (p._id === id ? updated : p)));
      return updated;
    } catch (err) {
      throw err instanceof Error ? err : new Error("Failed to update post");
    }
  }, []);

  return {
    posts,
    loading,
    error,
    total,
    page,
    setPage,
    limit,
    setLimit,
    fetchPosts,
    refetch,
    deletePost,
    bulkDelete,
    createPost,
    updatePost,
  };
};
