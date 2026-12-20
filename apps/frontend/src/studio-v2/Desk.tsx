import { useEffect, useState } from "react";
import { format } from "date-fns";
import {
  AtSign, CalendarDays, CheckCheck, ChevronLeft, ChevronRight, CircleAlert, FilePenLine,
  Layers, Menu, Plus, RefreshCw, Search, Send, Users, X, ArrowUpRight,
} from "lucide-react";
import { Modal } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EditPostModal } from "@/components/EditPostModal";
import { SchedulerModal } from "@/components/SchedulerModal";
import { useAccountContext } from "@/hooks/useAccountContext";
import { usePostList } from "@/hooks/usePostList";
import { api, getApiErrorMessage, postsApi } from "@/lib/api";
import { Planner } from "../studio/Planner";
import { when } from "../studio/when";
import { Detail, Author } from "./Detail";
import { labels, status, type Action } from "./presentation";
import { useDesk, type Filters } from "./useDesk";
import type { Entry, Folder } from "./contract";

const folders = {
  ALL: ["All posts", Layers], ATTENTION: ["Needs attention", CircleAlert], PUBLISHING: ["In progress", Send],
  DRAFT: ["Drafts", FilePenLine], SCHEDULED: ["Scheduled", CalendarDays], PUBLISHED: ["Published", CheckCheck],
} as const;
const initial: Filters = { folder: "ATTENTION", q: "", type: "", offset: 0, account: "" };

export function Desk() {
  const { accounts, error: accountError, fetchAccounts } = useAccountContext();
  const { createPost, updatePost } = usePostList();
  const [filters, setFilters] = useState(initial);
  const { page, counts, reload, error } = useDesk(filters);
  const [selected, select] = useState("");
  const [panel, setPanel] = useState<"folders" | "calendar" | "detail" | null>(null);
  const [dialog, setDialog] = useState<{ post: Entry; action: Action }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const focused = page?.items.find(p => p._id === selected) ?? (selected ? undefined : page?.items[0]);
  const active = accounts.filter(a => a.status === "ACTIVE");
  const name = (id?: string) => accounts.find(a => a.id === id)?.accountName.replace("[Mock] ", "") ?? "Unassigned";
  const account = filters.account || active[0]?.id;

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3600);
    return () => clearTimeout(timer);
  }, [notice]);

  function filter(change: Partial<Filters>) {
    setFilters(current => ({ ...current, offset: 0, focus: undefined, ...change }));
    select(""); setPanel(null);
  }
  function go(folder: Folder, day?: Date, focus?: string) {
    filter({ folder, day, focus, q: "", type: "" });
    if (focus) pick(focus);
  }
  function pick(id: string) {
    select(id);
    setPanel(window.matchMedia("(max-width: 980px)").matches ? "detail" : null);
  }
  function open(post: Entry, action: Action) {
    setPanel(null); setFailure(""); setDialog({ post, action });
  }
  function close() { setDialog(undefined); }
  function draft() {
    open({ _id: "new-desk", content: "", imageUrls: [], status: "DRAFT", postType: "TEXT",
      threadsAccountId: account, createdAt: new Date(), updatedAt: new Date(), running: false, review: false }, "edit");
  }
  function renderDialog({ post, action }: NonNullable<typeof dialog>) {
    const id = post._id;
    if (action === "edit") return <EditPostModal post={post} credentials={active} onClose={close}
      onSave={async data => {
        const saved = id === "new-desk" ? await createPost(data) : await updatePost(id, data);
        close(); filter({ ...initial, folder: "DRAFT", focus: saved._id, account: filters.account ? data.threadsAccountId ?? "" : "" });
        pick(saved._id); setNotice("Draft saved");
      }} />;
    if (action === "schedule") return <SchedulerModal onClose={close}
      fixedTargets={[{ accountName: name(post.threadsAccountId), count: 1 }]}
      onSchedule={async config => {
        await postsApi.schedulePost(id, config);
        close(); go("SCHEDULED", undefined, id); setNotice("Scheduled for " + when(config.scheduledAt));
      }} />;
    async function confirm() {
      setBusy(true);
      try {
        if (action === "cancel") {
          await postsApi.cancelSchedule(id);
          go("DRAFT", undefined, id); setNotice("Schedule cancelled. Returned to drafts.");
        } else {
          await api.post(`/desk/${id}/${action}`, { updatedAt: post.updatedAt });
          go("ALL", undefined, id); setNotice(action === "reply" ? "Reply queued" : "Post queued");
        }
        close();
      } catch (err: unknown) {
        setFailure(getApiErrorMessage(err, "Could not confirm the result. Check the post before retrying."));
        reload();
      } finally { setBusy(false); }
    }
    return <Modal title={labels[action]} description={name(post.threadsAccountId) + " · Mock workspace"} busy={busy} onClose={close}>
      <p className="whitespace-pre-wrap break-words">{action === "reply" ? post.comment : post.content}</p>
      {action === "reply" && <p className="mt-3 text-sm">Only the reply to {post.threadsPostId} will be sent.</p>}
      {failure && <p className="mt-3 text-red-800" role="alert">{failure}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <Button disabled={busy} variant="outline" onClick={close}>Go back</Button>
        <Button disabled={busy || !!failure} onClick={confirm}>{labels[action]}</Button>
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
    <a href="/studio">Studio v1<ArrowUpRight /></a>
    <a href="/?tab=control">Control center<ArrowUpRight /></a>
  </nav>;
  const detail = focused && <Detail post={focused} name={name(focused.threadsAccountId)} act={action => open(focused, action)} />;
  return <div className="desk">
    <header>
      <button className="compact" aria-label="Open folders" onClick={() => setPanel("folders")}><Menu /></button>
      <strong className="logo"><AtSign />Threads Studio</strong><span className="mock">Mock</span>
      <label className="accounts"><Users /><select aria-label="Account" value={filters.account}
        onChange={event => filter({ account: event.target.value })}>
        <option value="">All accounts</option>
        {accounts.map(a => <option key={a.id} value={a.id}>{name(a.id)}{a.status !== "ACTIVE" ? " (expired)" : ""}</option>)}
      </select></label>
      <button title="Refresh" aria-label="Refresh posts" onClick={() => { reload(); setNotice("Refreshing posts…"); }}><RefreshCw /></button>
      <button className="primary" disabled={!active.some(a => a.id === account)} onClick={draft}><Plus />New post</button>
    </header>
    <div className="columns">
      <aside>{nav}</aside>
      <main>
        <h1>{folders[filters.folder][0]}</h1>
        <div className="tools">
          <label><Search /><input type="search" aria-label="Search posts" placeholder="Search posts, replies or IDs"
            value={filters.q} onChange={e => filter({ q: e.target.value })} /></label>
          <select aria-label="Post type" value={filters.type} onChange={e => filter({ type: e.target.value })}>
            <option value="">All types</option>
            {["Text", "Carousel", "Image", "Video"].map(t => <option key={t} value={t.toUpperCase()}>{t}</option>)}
          </select>
        </div>
        {filters.day && <button onClick={() => filter({ day: undefined })}>{format(filters.day, "PPP")}<X /></button>}
        {error || accountError ? <p role="alert">Unable to refresh. <button onClick={accountError ? fetchAccounts : reload}>Try again</button></p> :
          !page ? <p role="status">Loading posts…</p> :
          !page.total ? <div className="zero">
            <CheckCheck />{filters.folder === "ATTENTION" && !filters.type && !filters.q ? "Nothing needs attention" : "No matching posts"}
            <button onClick={() => filter({ ...initial, folder: "ALL" })}>Show all posts</button>
          </div> : <>
            <div className="results">
              {page.items.map(post => <button className="item" key={post._id} aria-pressed={post === focused} onClick={() => pick(post._id)}>
                <span className="line"><Author name={name(post.threadsAccountId)} /><time>{when(post.scheduledAt ?? post.createdAt)}</time></span>
                <span className="excerpt">{post.content}</span>
                <span className="line"><span className={"tag " + (post.review ? "review" : post.commentStatus === "FAILED" ? "reply-error" : post.status)}>{status(post)}</span>
                  {post.commentStatus === "FAILED" && post.threadsPostId && <small>Post published</small>}
                  <ChevronRight /></span>
              </button>)}
            </div>
            <footer>{page.offset + 1}–{page.offset + page.items.length} of {page.total}
              <button aria-label="Previous page" disabled={!page.offset} onClick={() => filter({ offset: page.offset - page.limit })}><ChevronLeft /></button>
              <button aria-label="Next page" disabled={page.offset + page.limit >= page.total} onClick={() => filter({ offset: page.offset + page.limit })}><ChevronRight /></button>
            </footer>
          </>}
      </main>
      <section className="inspector"><h2>Post details</h2>{!error && (detail ?? <p className="hint">{page?.total ? "Select a post to view its delivery." : "No post selected"}</p>)}</section>
    </div>
    {panel && <Modal title={panel === "calendar" ? "Calendar" : panel === "folders" ? "Workspace" : "Post details"}
      description="Threads Studio · Mock" onClose={() => setPanel(null)}>
      {panel === "calendar" ? <div className="studio-popup">
        <Planner posts={page?.upcoming ?? []} accountName={name} day={filters.day ?? null} choose={date => go("SCHEDULED", date ?? undefined)}
          open={p => { go("SCHEDULED", undefined, p._id); }} />
      </div> : <div className="desk">{panel === "folders" ? nav : detail}</div>}
    </Modal>}
    {dialog && renderDialog(dialog)}
    {notice && <p className="toast" role="status">{notice}</p>}
  </div>;
}
