import { useEffect, useRef, useState } from "react";
import { format, startOfMonth } from "date-fns";
import {
  AtSign, CalendarDays, CheckCheck, ChevronLeft, ChevronRight, CircleAlert, FilePenLine,
  Layers, Menu, Plus, Search, Send, Users, X, ArrowUpRight,
} from "lucide-react";
import { Modal } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EditPostModal } from "@/components/EditPostModal";
import { SchedulerModal } from "@/components/SchedulerModal";
import { useAccountContext } from "@/hooks/useAccountContext";
import { getApiErrorMessage } from "@/lib/api";
import { focusHeading } from "@/lib/focusHeading";
import { LiveIndicator } from "@/live/LiveIndicator";
import { useLiveState } from "@/live/useLive";
import type { Post } from "@/types";
import type { DeskAction, DeskDetail, Folder } from "../../../../shared/desk";
import { Planner } from "../studio/Planner";
import { when } from "../studio/when";
import { Detail, Author } from "./Detail";
import { labels, status } from "./presentation";
import { command, createDraft, pageSize, useCalendar, useDesk, type Filters } from "./useDesk";

const folders = {
  ALL: ["All posts", Layers], ATTENTION: ["Needs attention", CircleAlert], PUBLISHING: ["In progress", Send],
  DRAFT: ["Drafts", FilePenLine], SCHEDULED: ["Scheduled", CalendarDays], PUBLISHED: ["Published", CheckCheck],
} as const;
const initial: Filters = { folder: "ATTENTION", q: "", type: "", account: "", cursors: [] };
type Dialog = { action: DeskAction; post: DeskDetail; version?: number } | { action: "new"; post: Post; version?: number };
const isMock = Boolean(import.meta.env.MOCK_STUDIO);

function DeskCalendar({ account, day, accountName, choose, open }: {
  account: string; day?: Date; accountName: (id?: string) => string; choose: (day: Date | null) => void; open: (id: string) => void;
}) {
  const [month, setMonth] = useState(() => startOfMonth(day ?? new Date()));
  const { data, failure } = useCalendar(account, month);
  return <div className="studio-popup">
    {failure !== undefined && <p role="alert">Could not load the calendar.</p>}
    <Planner month={month} setMonth={setMonth} count={date => data?.days[format(date, "yyyy-MM-dd")] ?? 0}
      upcoming={data?.upcoming ?? []} accountName={accountName} day={day ?? null} choose={choose} open={post => open(post._id)} />
  </div>;
}

// REQ-DESK-002, REQ-DESK-003, REQ-DESK-004
export function Desk() {
  const { accounts, isInitialized, error: accountError, fetchAccounts } = useAccountContext();
  const { status: liveStatus, queueAvailable, refresh } = useLiveState();
  const [filters, setFilters] = useState(initial);
  const [selected, select] = useState("");
  const { page, failure, counts, detail, detailFailure } = useDesk(filters, selected);
  const [panel, setPanel] = useState<"folders" | "calendar" | "detail" | null>(null);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const live = liveStatus === "live";
  const active = accounts.filter(a => a.status === "ACTIVE");
  const name = (id?: string) => accounts.find(a => a.id === id)?.accountName.replace("[Mock] ", "") ?? "Unknown account";
  const account = filters.account || active[0]?.id;

  // Keep the selection by ID. A later change to the list cannot move it to another post.
  if (!selected && page?.items.length) select(page.items[0]._id);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3600);
    return () => clearTimeout(timer);
  }, [notice]);

  // A change can remove the control that has focus, for example the button that sent a post.
  const focused = useRef<Element>(null);
  useEffect(() => {
    if (panel || dialog || !focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) focusHeading();
  });

  function filter(change: Partial<Filters>) {
    setFilters(current => ({ ...current, cursors: [], ...change }));
    select(""); setPanel(null);
  }
  function go(folder: Folder, day?: Date) {
    filter({ folder, day, q: "", type: "" });
  }
  function pick(id: string) {
    select(id);
    setPanel(window.matchMedia("(max-width: 980px)").matches ? "detail" : null);
  }
  function draft() {
    setDialog({ action: "new", post: { _id: "new-desk", content: "", imageUrls: [], status: "DRAFT", postType: "TEXT",
      threadsAccountId: account, createdAt: new Date(), updatedAt: new Date() } });
  }
  function close() { setDialog(undefined); setProblem(""); }

  function renderDialog(current: NonNullable<typeof dialog>) {
    const { post, action, version } = current;
    if (action === "new" || action === "edit") {
      const latest = detail?._id === post._id ? detail : undefined;
      const gone = detailFailure === 404 || detailFailure === 403 || (latest && !latest.allowedActions.includes("edit"));
      const asNew = { label: "Save as a new draft", choose: () => setDialog({
        action: "new", version, post: { ...post, _id: "new-desk", status: "DRAFT", updatedAt: post.createdAt },
      }) };
      const conflict = action === "new" ? undefined
        : gone ? { message: "This draft can no longer be edited here. Your text is still here.", choices: [asNew] }
        : latest && latest.revision !== post.revision ? {
          message: "This draft changed after you opened it. Your text is still here. The saved version is:",
          latest: latest.content,
          choices: [
            { label: "Keep my text", choose: () => setDialog({ action, version, post: latest }) },
            { label: "Use the saved version", choose: () => setDialog({ action, version: (version ?? 0) + 1, post: latest }) },
          ],
        } : undefined;
      return <EditPostModal key={version ?? 0} post={{ ...post, updatedAt: post.createdAt }} credentials={active}
        conflict={conflict} onClose={close} onSave={async data => {
          const { threadsAccountId: target, ...fields } = data;
          let id = post._id;
          if (current.action === "new") id = (await createDraft(data))._id;
          else await command(current.post, "edit", { fields, targetAccountId: target });
          close(); setNotice("Draft saved");
          if (action === "new") filter({ ...initial, folder: "DRAFT", account: filters.account && (target ?? "") });
          else if (filters.account && target !== filters.account) filter({ account: target });
          pick(id);
        }} />;
    }
    if (action === "schedule") return <SchedulerModal onClose={close}
      fixedTargets={[{ accountName: name(post.threadsAccountId), count: 1 }]}
      onSchedule={async config => {
        try { await command(post, "schedule", { schedule: config }); }
        catch (error: unknown) { throw new Error(getApiErrorMessage(error, "Could not save the schedule."), { cause: error }); }
        close(); setNotice("Scheduled for " + when(config.scheduledAt));
      }} />;
    // The server refuses an old revision. Tell the operator before the attempt.
    const changed = !busy && detail?._id === post._id && detail.revision !== post.revision;
    const confirm = async () => {
      setBusy(true);
      try {
        const { accepted } = await command(post, action);
        close();
        setNotice(accepted ? (action === "reply" ? "Reply accepted" : "Post accepted. Wait for the confirmation.") : "Post updated");
      } catch (error: unknown) {
        // The result can be unknown. Read the current state once and never send again automatically.
        setProblem(getApiErrorMessage(error, "Could not confirm the result. Check the post before retrying."));
        refresh();
      } finally { setBusy(false); }
    };
    return <Modal title={labels[action]} description={name(post.threadsAccountId)} busy={busy} onClose={close}>
      <p className="whitespace-pre-wrap break-words">{action === "reply" ? post.comment : post.content}</p>
      {action === "reply" && <p className="mt-3 text-sm">Only the reply to {post.threadsPostId} will be sent.</p>}
      {(problem || changed || !live) && <p className="mt-3 text-red-800" role="alert">{problem ||
        (changed ? "This post changed. Go back and review it." : "Live updates stopped. Go back and refresh the data.")}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <Button disabled={busy} variant="outline" onClick={close}>Go back</Button>
        <Button disabled={busy || !!problem || changed || !live} onClick={confirm}>{labels[action]}</Button>
      </div>
    </Modal>;
  }

  const nav = <nav aria-label="Posts">
    {(Object.keys(folders) as Folder[]).map(key => {
      const [label, Icon] = folders[key];
      return <button key={key} onClick={() => go(key)} aria-pressed={filters.folder === key}>
        <Icon />{label}<span>{counts?.[key]}</span></button>;
    })}
    <button onClick={() => setPanel("calendar")}><CalendarDays />Calendar</button>
    <a href="/">Classic view<ArrowUpRight /></a>
    <a href="/?tab=control">Control center<ArrowUpRight /></a>
    <a href="/?tab=settings">Manage accounts<ArrowUpRight /></a>
  </nav>;
  const inspector = detail
    ? <Detail post={detail} name={name(detail.threadsAccountId)} live={live} queueAvailable={queueAvailable}
      act={action => { setProblem(""); setDialog({ post: detail, action }); }} />
    : <p className="hint">{detailFailure === 404 ? "This post is no longer in this view." :
      detailFailure !== undefined ? "Could not load this post." : selected ? "Loading post…" : "No post selected"}</p>;
  const first = filters.cursors.length * pageSize;

  function renderList() {
    if (failure === 404) return <div className="zero">Studio is turned off on this server.<a href="/">Open the classic view</a></div>;
    if (failure === 403) return <div className="zero">This account is no longer available.
      <button onClick={() => filter({ account: "" })}>Show all accounts</button><a href="/?tab=settings">Manage accounts</a></div>;
    if (failure === 400) return <div className="zero">Search for whole words or a Threads ID.
      <button onClick={() => filter({ q: "" })}>Clear search</button></div>;
    if (isInitialized && !accountError && !accounts.length) return <div className="zero">No Threads account is connected.
      <a href="/?tab=settings">Connect an account</a></div>;
    if (!page) return failure === undefined && <p role="status">Loading posts…</p>;
    if (!page.total) return <div className="zero">
      <CheckCheck />{filters.folder === "ATTENTION" && !filters.type && !filters.q ? "Nothing needs attention" : "No matching posts"}
      <button onClick={() => filter({ ...initial, account: filters.account, folder: "ALL" })}>Show all posts</button>
    </div>;
    return <>
      <div className="results">
        {page.items.map(post => {
          const { text, tone } = status(post);
          return <button className="item" key={post._id} aria-pressed={post._id === selected} onClick={() => pick(post._id)}>
            <span className="line"><Author name={name(post.threadsAccountId)} /><time>{when(post.scheduledAt ?? post.createdAt)}</time></span>
            <span className="excerpt">{post.content}</span>
            <span className="line"><span className={"tag " + tone}>{text}</span>
              {post.commentStatus === "FAILED" && post.threadsPostId && <small>Post published</small>}
              <ChevronRight /></span>
          </button>;
        })}
      </div>
      <footer>{page.items.length ? `${first + 1}–${first + page.items.length} of ${page.total}` : "No more posts"}
        <button aria-label="Previous page" disabled={!filters.cursors.length}
          onClick={() => filter({ cursors: filters.cursors.slice(0, -1) })}><ChevronLeft /></button>
        <button aria-label="Next page" disabled={!page.nextCursor}
          onClick={() => page.nextCursor && filter({ cursors: [...filters.cursors, page.nextCursor] })}><ChevronRight /></button>
      </footer>
    </>;
  }

  const outage = failure === 0 || failure === 429 || (failure !== undefined && failure >= 500);
  return <div className="desk" onFocusCapture={event => { focused.current = event.target; }}>
    <header>
      <button className="compact" aria-label="Open folders" onClick={() => setPanel("folders")}><Menu /></button>
      <strong className="logo"><AtSign />Threads Studio</strong>{isMock && <span className="mock">Mock</span>}
      <LiveIndicator />
      <label className="accounts"><Users /><select aria-label="Account" value={filters.account}
        onChange={event => filter({ account: event.target.value })}>
        <option value="">All accounts</option>
        {accounts.map(a => <option key={a.id} value={a.id}>{name(a.id)}{a.status !== "ACTIVE" ? " (expired)" : ""}</option>)}
        {filters.account && !accounts.some(a => a.id === filters.account) && <option value={filters.account}>Unavailable account</option>}
      </select></label>
      <button className="primary" disabled={!active.some(a => a.id === account)} onClick={draft}><Plus />New post</button>
    </header>
    <div className="columns">
      <aside>{nav}</aside>
      <main>
        <h1>{folders[filters.folder][0]}</h1>
        <div className="tools">
          <label><Search /><input type="search" aria-label="Search posts" placeholder="Search words or a Threads ID" maxLength={120}
            value={filters.q} onChange={e => filter({ q: e.target.value })} /></label>
          <select aria-label="Post type" value={filters.type} onChange={e => filter({ type: e.target.value })}>
            <option value="">All types</option>
            {["Text", "Carousel", "Image", "Video"].map(t => <option key={t} value={t.toUpperCase()}>{t}</option>)}
          </select>
        </div>
        {filters.day && <button onClick={() => filter({ day: undefined })}>{format(filters.day, "PPP")}<X /></button>}
        {queueAvailable === false && live && <p className="explain" role="status">
          The queue is unavailable. Accepted posts stay saved and wait for it.</p>}
        {(outage || accountError) && <p role="alert">Unable to refresh. <button
          onClick={() => { if (accountError) void fetchAccounts(); refresh(); }}>Try again</button></p>}
        {renderList()}
      </main>
      <section className="inspector"><h2>Post details</h2>{inspector}</section>
    </div>
    {panel && <Modal title={panel === "calendar" ? "Calendar" : panel === "folders" ? "Workspace" : "Post details"}
      description="Threads Studio" onClose={() => setPanel(null)}>
      {panel === "calendar"
        ? <DeskCalendar account={filters.account} day={filters.day} accountName={name}
          choose={date => go("SCHEDULED", date ?? undefined)} open={id => { go("SCHEDULED"); pick(id); }} />
        : <div className="desk">{panel === "folders" ? nav : inspector}</div>}
    </Modal>}
    {dialog && renderDialog(dialog)}
    {notice && <p className="toast" role="status">{notice}</p>}
  </div>;
}
