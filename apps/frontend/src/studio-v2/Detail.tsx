import { CheckCircle2, CircleAlert, CircleDashed, Clock3, CodeXml, Coffee, MessageCircle, Pencil, CalendarDays, Send } from "lucide-react";
import { when } from "../studio/when";
import type { Entry } from "./contract";

import { labels, status, type Action } from "./presentation";

export function Author({ name }: { name: string }) {
  const coffee = name.includes("Cà phê");
  return <strong className="author"><span className={coffee ? "coffee" : ""}>
    {coffee ? <Coffee /> : <CodeXml />}</span>{name}</strong>;
}

export function Detail({ post, name, act }: { post: Entry; name: string; act: (action: Action) => void }) {
  const live = !!post.threadsPostId;
  const replyError = post.commentStatus === "FAILED";
  const failed = post.status === "FAILED";
  const draft = post.status === "DRAFT";
  const scheduled = post.status === "SCHEDULED" && !post.running;
  const Issue = failed || post.review ? CircleAlert : live ? CheckCircle2 : Clock3;
  const Reply = replyError ? CircleAlert : post.commentStatus === "POSTED" ? CheckCircle2 : CircleDashed;
  return <div className="detail">
    <div className="thread">
      <Author name={name} />
      <p>{post.content}</p>
      {post.imageUrls.map(url => ["/vite.svg", "/src/assets/react.svg"].some(path => url === location.origin + path)
        ? <img key={url} alt="Post attachment" src={url} /> : <p key={url}>{url}</p>)}
      {post.videoUrl && <p>{post.videoUrl}</p>}
      {post.comment && <div className="reply"><MessageCircle />{post.comment}</div>}
    </div>
    <h3>Delivery</h3>
    <div className="track">
      <div><CheckCircle2 /><div><b>Draft saved</b><small>{when(post.createdAt)}</small></div></div>
      <div className={failed ? "problem" : live ? "" : "waiting"}>
        <Issue /><div>
          <b>{scheduled ? "Scheduled for " + when(post.scheduledAt!) : failed ? status(post) :
            live ? "Published on Threads" : draft ? "Not scheduled" : post.publishingProgress?.currentStep ?? "Queued"}</b>
          {live && <small>Threads ID · {post.threadsPostId}</small>}
          {scheduled && <small>{post.scheduleConfig?.pattern === "ONCE" ? "One time" : post.scheduleConfig?.pattern} · {post.scheduleConfig?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}</small>}
          {post.error && <small>{post.error}</small>}
        </div>
      </div>
      {post.comment && <div className={replyError ? "problem" : post.commentStatus === "POSTED" ? "" : "waiting"}>
        <Reply /><div><b>{replyError ? "Reply failed" : post.commentStatus === "POSTED" ? "Reply sent" :
          post.commentStatus === "POSTING" ? "Sending reply" : "Reply after publication"}</b>
          {post.commentError && <small>{post.commentError}</small>}</div>
      </div>}
    </div>
    {post.review && <p className="explain">Check {name} on Threads before taking any action. The {post.commentNeedsReview ? "reply" : "post"} may already be live.</p>}
    {post.command === "reply" && <p className="explain">The original post is live. Only the failed reply will be sent again.</p>}
    {post.running && <p className="explain" role="status">Waiting for confirmation. No need to send again.</p>}
    <div className="actions">
      {draft && <button onClick={() => act("edit")}><Pencil />Edit draft</button>}
      {scheduled && <button onClick={() => act("cancel")}>Cancel schedule</button>}
      {post.command && <button className={draft ? "" : "primary"} onClick={() => act(post.command!)}>
        <Send />{labels[post.command]}</button>}
      {draft && post.command && <button className="primary" onClick={() => act("schedule")}><CalendarDays />Schedule</button>}
    </div>
  </div>;
}
