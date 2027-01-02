import { useEffect, useMemo, useState } from "react";
import { format, isSameDay, startOfMonth } from "date-fns";
import {
  Activity, ArrowUpRight, AtSign, CalendarDays, ChevronRight, CircleAlert,
  CodeXml, Coffee, FileText, Image, Images, Layers, ListFilter, Menu, MessageCircle,
  Pencil, Plus, Search, Send, Users, Video, X,
} from "lucide-react";
import { useAccountContext } from "@/hooks/useAccountContext";
import { usePostList } from "@/hooks/usePostList";
import { postsApi } from "@/lib/api";
import { useLiveResource, useLiveScope } from "@/live/useLive";
import type { Post } from "@/types";
import { Modal } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EditPostModal } from "@/components/EditPostModal";
import { SchedulerModal } from "@/components/SchedulerModal";
import { Planner } from "./Planner";
import { when } from "./when";

const tabs = { ALL: "All posts", DRAFT: "Drafts", SCHEDULED: "Scheduled", PUBLISHED: "Published" };
const resources = ["list"] as const;
type Tab = keyof typeof tabs | "ATTENTION" | "PUBLISHING";
const types = { TEXT: FileText, CAROUSEL: Images, IMAGE: Image, VIDEO: Video };
const actions = {
  publish: "Publish now", cancel: "Cancel schedule", retry: "Retry post",
  comment: "Retry comment", details: "Post details", edit: "Edit draft", schedule: "Schedule",
};
type Action = keyof typeof actions;
const needsHelp = (p: Post) => p.status === "FAILED" || p.commentStatus === "FAILED";

const isLocalImage = (url: string) => ["/vite.svg", "/src/assets/react.svg"]
  .some(path => url === location.origin + path);

function Avatar({ index }: { index: number }) {
  const Icon = [CodeXml, Coffee, Image][index] ?? Users;
  return <span className={"avatar account-" + index}><Icon /></span>;
}

export function Studio() {
  const { accounts, error: accountError } = useAccountContext();
  const { posts, loading, error, createPost, updatePost, fetchPosts } = usePostList();
  const [account, setAccount] = useState("");
  const [tab, setTab] = useState<Tab>("ALL");
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [day, setDay] = useState<Date | null>(null);
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [panel, setPanel] = useState<"menu" | "calendar" | null>(null);
  const [dialog, setDialog] = useState<{ post: Post; action: Action } | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  useLiveScope(undefined);
  useLiveResource(resources, useMemo(() => {
    let loaded = false;
    return async () => {
      const ok = await fetchPosts(undefined, 0, 1000, undefined, loaded);
      loaded ||= ok;
      return ok;
    };
  }, [fetchPosts]));
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const active = accounts.filter(a => a.status === "ACTIVE");
  const name = (id?: string) => accounts.find(a => a.id === id)?.accountName.replace("[Mock] ", "") ?? "Unassigned";
  const scoped = posts.filter(p => !account || p.threadsAccountId === account);
  const count = (key: Tab) => scoped.filter(p => matches(p, key)).length;
  function matches(p: Post, key: Tab) {
    return key === "ALL" || (key === "ATTENTION" ? needsHelp(p) : p.status === key);
  }
  const shown = scoped.filter(p => matches(p, tab) && (!type || p.postType === type)
    && (!day || (p.scheduledAt && isSameDay(new Date(p.scheduledAt), day)))
    && [p.content, p.topic, p.comment].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  if (tab === "SCHEDULED") shown.sort((a, b) => +new Date(a.scheduledAt!) - +new Date(b.scheduledAt!));

  function navigate(key: Tab, date: Date | null = null) {
    setTab(key); setDay(date); setPanel(null); setQuery(""); setType("");
  }
  function open(post: Post, action: Action = "details") {
    setPanel(null); setFailure(""); setDialog({ post, action });
  }
  function finish(message: string) {
    setDialog(null); setNotice(message);
    void fetchPosts(undefined, 0, 1000, undefined, true);
  }
  function newPost() {
    open({
      _id: "new-studio", status: "DRAFT", content: "", postType: "TEXT", imageUrls: [],
      threadsAccountId: active.find(a => a.id === account)?.id ?? active[0]?.id,
      createdAt: new Date(), updatedAt: new Date(),
    }, "edit");
  }

  const navigation = <nav aria-label="Workspace">
    <button aria-pressed={tab !== "ATTENTION" && tab !== "PUBLISHING"} onClick={() => navigate("ALL")}><Layers />Posts</button>
    <button aria-pressed={tab === "PUBLISHING"} onClick={() => navigate("PUBLISHING")}><Send />Publishing <span>{count("PUBLISHING")}</span></button>
    <button aria-pressed={tab === "ATTENTION"} onClick={() => navigate("ATTENTION")}>
      <CircleAlert />Needs attention <b>{count("ATTENTION")}</b>
    </button>
    <a href="/?tab=control"><Activity />Control center<ArrowUpRight /></a>
    <h2>Accounts</h2>
    <button aria-pressed={!account} onClick={() => { setAccount(""); navigate("ALL"); }}><Users />All accounts</button>
    {accounts.map((a, i) =>
      <button key={a.id} aria-pressed={account === a.id} onClick={() => { setAccount(a.id); navigate("ALL"); }}>
        <Avatar index={i} />{name(a.id)}{a.status !== "ACTIVE" && <small>Expired</small>}
      </button>)}
    <a href="/?tab=settings">Manage accounts<ArrowUpRight /></a>
    <a className="classic" href="/">Classic view <ArrowUpRight /></a>
  </nav>;
  const upcoming = scoped.filter(p => p.status === "SCHEDULED" && p.scheduledAt)
    .sort((a, b) => +new Date(a.scheduledAt!) - +new Date(b.scheduledAt!));
  const calendar = <Planner month={month} setMonth={setMonth} upcoming={upcoming.slice(0, 4)}
    count={date => upcoming.filter(p => isSameDay(date, new Date(p.scheduledAt!))).length} accountName={name} day={day} choose={date => navigate("SCHEDULED", date)} open={open} />;

  function renderDialog({ post, action }: NonNullable<typeof dialog>) {
    const id = post._id;
    if (action === "edit") return <EditPostModal post={post} credentials={active} onClose={() => setDialog(null)}
      onSave={async data => {
        if (id === "new-studio") await createPost(data);
        else await updatePost(id, data);
        if (account) setAccount(data.threadsAccountId ?? "");
        navigate("DRAFT"); finish("Draft saved");
      }} />;
    if (action === "schedule") return <SchedulerModal onClose={() => setDialog(null)}
      fixedTargets={[{ accountName: name(post.threadsAccountId), count: 1 }]}
      onSchedule={async config => {
        await postsApi.schedulePost(id, config);
        navigate("SCHEDULED"); finish("Scheduled for " + when(config.scheduledAt));
      }} />;
    async function confirm() {
      setBusy(true);
      try {
        if (action === "comment") await postsApi.retryComment(id);
        if (action === "retry") await postsApi.retryPost(id);
        if (action === "cancel") await postsApi.cancelSchedule(id);
        if (action === "publish") await postsApi.publishPost(id, post.threadsAccountId);
        finish(action === "cancel" ? "Moved to drafts" : action === "comment" ? "Comment posted" : "Post published");
      } catch { setFailure("Could not update this post. Try again."); }
      finally { setBusy(false); }
    }
    return <Modal title={actions[action]} description={name(post.threadsAccountId) + " · Mock workspace"}
      onClose={() => setDialog(null)} busy={busy}>
      <p className="whitespace-pre-wrap break-words">{post.content}</p>
      {post.imageUrls.map(url => isLocalImage(url)
        ? <img key={url} className="mt-4 mr-4 inline-block size-24" src={url} alt="Post attachment" />
        : <p key={url} className="break-all">{url}</p>)}
      {post.videoUrl && <p className="break-all">{post.videoUrl}</p>}
      {post.comment && <p className="mt-4 border-l-2 pl-4 text-sm">Reply · {post.comment}</p>}
      {post.scheduledAt && <p className="mt-4">{when(post.scheduledAt)}</p>}
      {post.publishingNeedsReview && <p className="mt-4">Check the account on Threads before trying again. The post may already be live.</p>}
      {action === "comment" && <p className="mt-4">Only the reply will be retried. The post is already live.</p>}
      {failure && <p role="alert">{failure}</p>}
      <div className="mt-6 flex justify-end gap-2">
        {action === "details" ? <>
          {post.status === "SCHEDULED" && <Button variant="outline" onClick={() => open(post, "cancel")}>Cancel schedule</Button>}
          <Button onClick={() => setDialog(null)}>Done</Button>
        </> : <>
          <Button disabled={busy} variant="outline" onClick={() => setDialog(null)}>Go back</Button>
          <Button disabled={busy} onClick={confirm}>{actions[action]}</Button>
        </>}
      </div>
    </Modal>;
  }

  return <div className="studio">
    <aside className="sidebar">
      <div className="brand"><AtSign />Threads Studio</div>
      {navigation}
      <div className="workspace"><i />Mock workspace</div>
    </aside>
    <main>
      <header className={tab === "ATTENTION" ? "attention" : undefined}>
        <button className="mobile" aria-label="Workspace menu" onClick={() => setPanel("menu")}><Menu /></button>
        <h1>{tab === "ATTENTION" ? "Needs attention" : tab === "PUBLISHING" ? "Publishing" : "Posts"}</h1>
        <button className="compact" aria-label="Calendar" onClick={() => setPanel("calendar")}><CalendarDays /></button>
        <button className="create" aria-label="New post" onClick={newPost} disabled={!active.length || (!!account && !active.some(a => a.id === account))}><Plus /><span>New post</span></button>
      </header>
      <div className="filters">
        {Object.entries(tabs).map(([key, label]) =>
          <button key={key} aria-pressed={tab === key} onClick={() => navigate(key as Tab)}>
            {label} <span>{count(key as Tab)}</span>
          </button>)}
      </div>
      <div className="tools">
        <label><Search /><input type="search" aria-label="Search posts" placeholder="Search posts, topics or replies" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <label><ListFilter /><select aria-label="Post type" value={type} onChange={e => setType(e.target.value)}>
          <option value="">All types</option>
          {Object.keys(types).map(t => <option key={t} value={t}>{t[0] + t.slice(1).toLowerCase()}</option>)}
        </select></label>
      </div>
      <div className="applied">
        {account && <button onClick={() => setAccount("")}>{name(account)}<X /></button>}
        {day && <button onClick={() => setDay(null)}>{format(day, "MMM d, yyyy")}<X /></button>}
        {tab !== "ATTENTION" && count("ATTENTION") > 0 &&
          <button className="mobile" onClick={() => navigate("ATTENTION")}><CircleAlert />Needs attention ({count("ATTENTION")})</button>}
      </div>
      {loading ? <p role="status">Loading posts…</p> : error || accountError ?
        <p role="alert">Could not load the workspace. <a href="/studio">Reload</a></p> :
        !shown.length ? <div className="empty">No matching posts
          <button onClick={() => { navigate("ALL"); setAccount(""); }}>Clear all filters</button></div> :
        shown.map(post => {
          const Type = types[post.postType as keyof typeof types] ?? FileText;
          const draft = post.status === "DRAFT";
          const commentFailed = post.commentStatus === "FAILED";
          const review = post.publishingNeedsReview || post.commentNeedsReview;
          const status = review ? "Verify on Threads" : commentFailed ? "Reply failed" :
            post.status[0] + post.status.slice(1).toLowerCase();
          const author = accounts.findIndex(a => a.id === post.threadsAccountId);
          return <article key={post._id}>
            <Avatar index={author} />
            <div className="entry">
              <div className="byline">
                <strong>{name(post.threadsAccountId)}</strong>
                <time>{when(post.createdAt)}</time>
                <span className={needsHelp(post) ? "FAILED" : post.status}><i />{status}</span>
              </div>
              <button className="copy" onClick={() => open(post, draft ? "edit" : "details")}>{post.content}</button>
              {needsHelp(post) && <p className="issue">{post.commentError ?? post.error}</p>}
              <footer>
                <span><Type />{post.postType[0] + post.postType.slice(1).toLowerCase()}</span>
                {post.comment && <button onClick={() => open(post)}><MessageCircle />1 reply</button>}
                {post.imageUrls.length > 0 && <button className="media" aria-label="View attachments" onClick={() => open(post)}>
                  {post.imageUrls.filter(isLocalImage).slice(0, 3).map(url => <img key={url} src={url} alt="" />)}
                  {post.imageUrls.length} {post.imageUrls.length === 1 ? "image" : "images"}
                </button>}
                {post.topic && <span className="topic">{post.topic}</span>}
                <div className="commands">
                  {draft && <>
                    <button aria-label="Edit draft" title="Edit draft" onClick={() => open(post, "edit")}><Pencil /></button>
                    <button aria-label="Publish now" title="Publish now" onClick={() => open(post, "publish")}><Send /></button>
                    <button className="schedule" onClick={() => open(post, "schedule")}><CalendarDays />Schedule</button>
                  </>}
                  {post.status === "SCHEDULED" && post.scheduledAt &&
                    <button className="scheduled" onClick={() => open(post)}><CalendarDays />{when(post.scheduledAt)}</button>}
                  {needsHelp(post) && <button className="resolve" onClick={() => open(post, review ? "details" : commentFailed ? "comment" : "retry")}>
                    {review ? "Review" : commentFailed ? "Retry comment" : "Retry post"}<ChevronRight />
                  </button>}
                </div>
              </footer>
            </div>
          </article>;
        })}
    </main>
    <aside className="rail">{calendar}</aside>
    {panel && <Modal title={panel === "menu" ? "Threads Studio" : "Calendar"} description="Mock workspace" onClose={() => setPanel(null)}>
      <div className="studio-popup">{panel === "menu" ? navigation : calendar}</div>
    </Modal>}
    {dialog && renderDialog(dialog)}
    {notice && <div role="status" className="notice">{notice}</div>}
  </div>;
}
