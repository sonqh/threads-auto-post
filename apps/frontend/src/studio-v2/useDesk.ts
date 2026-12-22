import { useCallback, useMemo, useState } from "react";
import { isAxiosError } from "axios";
import { format } from "date-fns";
import { api } from "@/lib/api";
import { useLiveResource, useLiveScope } from "@/live/useLive";
import type { Post } from "@/types";
import type { EventResource } from "../../../../shared/events";
import type { CalendarResult, DeskAction, DeskDetail, DeskResult, Folder } from "../../../../shared/desk";

export interface Filters {
  folder: Folder;
  account: string;
  q: string;
  type: string;
  day?: Date;
  // One cursor for each page after the first. The last one opens the current page.
  cursors: string[];
}
interface Request {
  url: string;
  params: Record<string, string | number | undefined>;
  wait?: () => Promise<void>;
}
export const pageSize = 20;
const listResources: EventResource[] = ["list"];
const detailResources: EventResource[] = ["detail"];
const calendarResources: EventResource[] = ["calendar"];
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

// Waits for a pause in typing before the first read. Live reads that follow do not wait.
function pause(ms: number) {
  let done = false;
  return async () => {
    if (!done) await new Promise(resolve => setTimeout(resolve, ms));
    done = true;
  };
}

// REQ-PUSH-002, REQ-PUSH-003. Keeps the last answer to the same request when a later read fails.
function useRead<T>(request: Request | undefined, resources: EventResource[], postId?: string) {
  const [result, setResult] = useState<{ request: Request; data?: T; failure?: number }>();
  const load = useCallback(async (signal: AbortSignal) => {
    if (!request) return true;
    await request.wait?.();
    if (signal.aborted) return true;
    try {
      const response = await api.get(request.url, { signal, params: request.params });
      if (!signal.aborted) setResult({ request, data: response.data });
      return true;
    } catch (error: unknown) {
      if (signal.aborted) return true;
      const failure = isAxiosError(error) ? error.response?.status ?? 0 : 0;
      // The server answered that this resource is not available. That is a current result.
      const refused = failure >= 400 && failure < 500 && failure !== 429;
      setResult(last => ({ request, failure, data: last?.request === request && !refused ? last.data : undefined }));
      return refused;
    }
  }, [request]);
  useLiveResource(resources, load, { postId });
  const current = result?.request === request ? result : undefined;
  return { data: current?.data, failure: current?.failure, last: result };
}

export function useDesk({ folder, account, q, type, day, cursors }: Filters, selected: string) {
  const accountId = account || undefined;
  const cursor = cursors.at(-1);
  const text = q.trim();
  const date = day && format(day, "yyyy-MM-dd");
  useLiveScope(accountId);
  const list = useRead<DeskResult>(useMemo(() => ({
    url: "/desk",
    params: { accountId, folder, type: type || undefined, q: text || undefined, cursor, limit: pageSize,
      ...(date && { day: date, timeZone }) },
    ...(text && { wait: pause(180) }),
  }), [accountId, folder, type, text, cursor, date]), listResources);
  const detail = useRead<DeskDetail>(useMemo(() => selected
    ? { url: "/desk/" + selected, params: { accountId } } : undefined, [selected, accountId]), detailResources, selected);
  const counts = list.last?.request.params.accountId === accountId ? list.last?.data?.counts : undefined;
  return { page: list.data, failure: list.failure, counts, detail: detail.data, detailFailure: detail.failure };
}

export function useCalendar(account: string, month: Date) {
  const key = format(month, "yyyy-MM");
  return useRead<CalendarResult>(useMemo(() => ({
    url: "/desk/calendar", params: { accountId: account || undefined, month: key, timeZone },
  }), [account, key]), calendarResources);
}

export async function createDraft(data: Partial<Post>): Promise<{ _id: string }> {
  return (await api.post("/posts", data)).data;
}

// REQ-DESK-002. Sends the revision that the operator reviewed. The server refuses anything else.
export async function command(post: DeskDetail, action: DeskAction, body: object = {}) {
  const execution = action === "reply" ? post.latest : post.current;
  const { status } = await api.post(`/desk/${post._id}/actions`, {
    action, accountId: post.threadsAccountId, revision: post.revision, executionId: execution?.id, ...body,
  });
  return { accepted: status === 202 };
}
