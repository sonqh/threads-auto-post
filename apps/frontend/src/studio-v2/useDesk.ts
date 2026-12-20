import { useEffect, useState } from "react";
import { addDays, startOfDay } from "date-fns";
import { api } from "@/lib/api";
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

export function useDesk(filters: Filters) {
  const [result, setResult] = useState<{ filters: Filters; page: DeskPage }>();
  const [error, setError] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const { day, ...params } = filters;
    async function load() {
      try {
        const { data } = await api.get("/desk", {
          signal: controller.signal,
          params: { ...params, ...(day && { start: +startOfDay(day), end: +addDays(startOfDay(day), 1) }) },
        });
        if (controller.signal.aborted) return;
        const page: DeskPage = data;
        setResult({ page, filters });
        setError(false);
        if (page.pending) timer = window.setTimeout(load, 1000);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    timer = window.setTimeout(load, filters.q ? 180 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [filters, version]);
  return { page: result?.filters === filters ? result.page : undefined,
    counts: result?.page.counts, error, reload: () => refresh(n => n + 1) };
}
