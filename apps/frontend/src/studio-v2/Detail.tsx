import type { ReactNode } from "react";
import { CalendarDays, CheckCircle2, CircleAlert, CircleDashed, Clock3, CodeXml, Coffee, MessageCircle, Pencil, Send } from "lucide-react";
import { when } from "../studio/when";
import type { DeskAction, DeskDetail } from "../../../../shared/desk";
import { labels } from "./presentation";

export function Author({ name }: { name: string }) {
  const coffee = name.includes("Cà phê");
  return <strong className="author"><span className={coffee ? "coffee" : ""}>
    {coffee ? <Coffee /> : <CodeXml />}</span>{name}</strong>;
}

const icons = { "": CheckCircle2, waiting: Clock3, later: CircleDashed, problem: CircleAlert };
function Step({ tone, title, children }: { tone: keyof typeof icons; title: string; children?: ReactNode }) {
  const Icon = icons[tone];
  return <div className={tone === "later" ? "waiting" : tone}><Icon /><div><b>{title}</b>{children}</div></div>;
}

const patterns = { ONCE: "One time", WEEKLY: "Every week", MONTHLY: "Every month", DATE_RANGE: "Date range" };

interface Props {
  post: DeskDetail;
  name: string;
  queueAvailable?: boolean;
  // The data is current, so the operator can act on it.
  live: boolean;
  act: (action: DeskAction) => void;
}

// REQ-DESK-003
export function Detail({ post, name, queueAvailable, live, act }: Props) {
  const { current, latest, scheduleConfig: schedule, allowedActions: actions } = post;
  const sending = post.status === "PUBLISHING" || (post.status === "SCHEDULED" && !!current);
  const waiting = sending && current?.state !== "RUNNING";
  const delayed = waiting && queueAvailable === false;
  const replying = post.commentStatus === "PENDING" || post.commentStatus === "POSTING";
  const button = (action: DeskAction, icon: ReactNode, primary = false) => actions.includes(action) &&
    <button className={primary ? "primary" : ""} disabled={!live} onClick={() => act(action)}>{icon}{labels[action]}</button>;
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
      <Step tone="" title="Draft saved"><small>{when(post.createdAt)}</small></Step>
      {post.threadsPostId && <Step tone="" title="Published on Threads">
        <small>Threads ID · {post.threadsPostId}</small>
        {post.publishedAt && <small>{when(post.publishedAt)}</small>}
      </Step>}
      {post.threadsPostId && post.commentStatus !== "NONE" && (post.commentStatus === "FAILED"
        ? <Step tone="problem" title="Reply failed">
          {latest && <small>{latest.replyAttempts} {latest.replyAttempts === 1 ? "attempt" : "attempts"}</small>}
        </Step>
        : <Step tone={replying ? "waiting" : ""} title={post.commentStatus === "POSTED" ? "Reply sent" :
          post.commentStatus === "POSTING" ? "Sending reply" : "Reply queued"} />)}
      {sending && <Step tone="waiting" title={current?.state === "RUNNING" ? "Sending to Threads" :
        current?.queuedAt ? "Waiting for the worker" : "Accepted"}>
        {delayed ? <small>The queue is unavailable. This post is saved and will be sent when the queue returns.</small>
          : waiting && !current?.queuedAt && <small>Waiting for the queue</small>}
        {current?.occurrenceAt && <small>Planned for {when(current.occurrenceAt)}</small>}
      </Step>}
      {post.status === "SCHEDULED" && !sending && post.scheduledAt && <Step tone="waiting" title={"Scheduled for " + when(post.scheduledAt)}>
        {schedule && <small>{patterns[schedule.pattern]}{schedule.timeZone && " · " + schedule.timeZone}</small>}
      </Step>}
      {post.status === "FAILED" && <Step tone="problem" title={post.review ? "Result unknown" : "Post failed"} />}
      {post.status === "DRAFT" && <Step tone="later" title="Not scheduled" />}
      {post.comment && !post.threadsPostId && <Step tone="later" title="Reply after publication" />}
    </div>
    {post.review && <p className="explain">Check {name} on Threads before taking any action. The {post.commentNeedsReview ? "reply" : "post"} may already be live.</p>}
    {actions.includes("reply") && <p className="explain">The original post is live. Only the failed reply will be sent again.</p>}
    {post.running && <p className="explain" role="status">Waiting for confirmation. No need to send again.</p>}
    {!live && actions.length > 0 && <p className="explain">Actions return when the data is current.</p>}
    <div className="actions">
      {button("edit", <Pencil />)}
      {button("cancel", null)}
      {button("publish", <Send />)}
      {button("retry", <Send />, true)}
      {button("reply", <Send />, true)}
      {button("schedule", <CalendarDays />, true)}
    </div>
  </div>;
}
