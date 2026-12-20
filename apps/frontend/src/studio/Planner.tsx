import { useState } from "react";
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, isToday, startOfMonth, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import { when } from "./when";
import type { Post } from "@/types";

interface Props {
  posts: Post[];
  accountName: (id?: string) => string;
  day: Date | null;
  choose: (day: Date | null) => void;
  open: (post: Post) => void;
}

export function Planner({ posts, accountName, day, choose, open }: Props) {
  const [month, setMonth] = useState(() => startOfMonth(day ?? new Date()));
  const dates = eachDayOfInterval({
    start: startOfWeek(month), end: endOfWeek(endOfMonth(month)),
  });
  const upcoming = posts.flatMap(post => post.status === "SCHEDULED" && post.scheduledAt
    ? [{ post, date: new Date(post.scheduledAt) }] : [])
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  return <section className="planner" aria-label="Publishing calendar">
    <div className="month">
      <h2>{format(month, "MMMM yyyy")}</h2>
      <button aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft /></button>
      <button aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight /></button>
    </div>
    <div className="dates">
      {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(label => <span key={label}>{label}</span>)}
      {dates.map(date => {
        const count = upcoming.filter(item => isSameDay(date, item.date)).length;
        const selected = !!day && isSameDay(date, day);
        return <button key={+date} aria-label={format(date, "MMMM d, yyyy") + ", " + count + " scheduled"}
          aria-pressed={selected} aria-current={isToday(date) ? "date" : undefined}
          className={isSameMonth(date, month) ? "" : "outside"}
          onClick={() => choose(selected ? null : date)}>
          {date.getDate()}{count > 0 && <i />}
        </button>;
      })}
    </div>
    <div className="legend"><i /> Scheduled
      <button onClick={() => { setMonth(startOfMonth(new Date())); choose(new Date()); }}>Today</button>
    </div>
    <h2 className="up-next">Up next</h2>
    {!upcoming.length && <p>No posts scheduled. Pick a draft to schedule it.</p>}
    {upcoming.slice(0, 4).map(({ post, date }) =>
      <button key={post._id} className="upcoming" onClick={() => open(post)}>
        <strong><Clock3 />{when(date)}</strong>
        <span>{post.content}</span>
        <small>{accountName(post.threadsAccountId)}</small>
      </button>)}
    <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
  </section>;
}
