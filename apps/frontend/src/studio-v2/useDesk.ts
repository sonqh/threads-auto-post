import { useMemo, useState } from "react";
import { addDays, startOfDay } from "date-fns";
import { api } from "@/lib/api";
import { useLiveResource, useLiveScope, useLiveState } from "@/live/useLive";
import type { DeskPage, Folder } from "./contract";

export interface Filters {
  folder: Folder;
  account: string;
  q: string;
  type: string;
  offset: number;
  day?: Date;
  focus?: string;
}
const resources = ["list", "calendar", "detail"] as const;

// Waits for a pause in typing before the first read. Live reads that follow do not wait.
function pause(ms: number) {
  let done = !ms;
  return async () => {
    if (done) return;
    await new Promise(resolve => setTimeout(resolve, ms));
    done = true;
  };
}

export function useDesk(filters: Filters) {
  const [result, setResult] = useState<{ filters: Filters; page: DeskPage }>();
  const [error, setError] = useState(false);
  const { refresh } = useLiveState();
  useLiveScope(filters.account || undefined);
  const load = useMemo(() => {
    const typing = pause(filters.q ? 180 : 0);
    const { day, ...params } = filters;
    return async (signal: AbortSignal) => {
      await typing();
      if (signal.aborted) return true;
      try {
        const response = await api.get("/desk", {
          signal,
          params: { ...params, ...(day && { start: +startOfDay(day), end: +addDays(startOfDay(day), 1) }) },
        });
        if (signal.aborted) return true;
        const page: DeskPage = response.data;
        setResult({ page, filters });
        setError(false);
        return true;
      } catch {
        if (!signal.aborted) setError(true);
        return false;
      }
    };
  }, [filters]);
  useLiveResource(resources, load);
  return { page: result?.filters === filters ? result.page : undefined,
    counts: result?.page.counts, error, reload: refresh };
}
