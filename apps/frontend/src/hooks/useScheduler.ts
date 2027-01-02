import { useState, useCallback } from "react";
import { postsApi } from "../lib/api";
import { useLiveResource } from "../live/useLive";

interface ScheduleConfig {
  pattern: "ONCE" | "WEEKLY" | "MONTHLY" | "DATE_RANGE";
  scheduledAt: string;
  daysOfWeek?: number[];
  dayOfMonth?: number;
  endDate?: string;
  time?: string;
}

interface PublishingProgress {
  status: "pending" | "publishing" | "published" | "failed";
  startedAt?: string | Date;
  completedAt?: string | Date;
  currentStep?: string;
  error?: string;
}

export const useScheduler = () => {
  const [scheduling, setScheduling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const schedulePost = useCallback(
    async (postId: string, config: ScheduleConfig) => {
      setScheduling(true);
      setError(null);
      try {
        const result = await postsApi.schedulePost(postId, config);
        return result;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to schedule post";
        setError(message);
        throw err;
      } finally {
        setScheduling(false);
      }
    },
    []
  );

  return { schedulePost, scheduling, error };
};

const progressResources = ["detail"] as const;

export const usePublishingProgress = (postId: string) => {
  const [progress, setProgress] = useState<PublishingProgress | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setProgress(await postsApi.getPublishingProgress(postId));
      return true;
    } catch (err) {
      console.error("Failed to fetch progress:", err);
      return false;
    } finally {
      setLoading(false);
    }
  }, [postId]);
  useLiveResource(progressResources, load, { postId });

  return { progress, loading };
};
