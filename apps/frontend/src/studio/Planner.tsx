import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameDay, isSameMonth, isToday, startOfMonth, startOfWeek } from "date-fns";
import { ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import { when } from "./when";

export interface Upcoming {
  _id: string;
  content: string;
  scheduledAt?: string | Date;
  threadsAccountId?: string;
}
interface Props<T extends Upcoming> {
  month: Date;
  setMonth: (month: Date) => void;
  count: (date: Date) => number;
  upcoming: T[];
  accountName: (id?: string) => string;
  day: Date | null;
  choose: (day: Date | null) => void;
  open: (post: T) => void;
}

export function Planner<T extends Upcoming>({ month, setMonth, count, upcoming, accountName, day, choose, open }: Props<T>) {
  const dates = eachDayOfInterval({
    start: startOfWeek(month), end: endOfWeek(endOfMonth(month)),
  });
  return <section className="planner" aria-label="Publishing calendar">
    <div className="month">
      <h2>{format(month, "MMMM yyyy")}</h2>
      <button aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft /></button>
      <button aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight /></button>
    </div>
    <div className="dates">
      {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(label => <span key={label}>{label}</span>)}
      {dates.map(date => {
        const scheduled = count(date);
        const selected = !!day && isSameDay(date, day);
        return <button key={+date} aria-label={format(date, "MMMM d, yyyy") + ", " + scheduled + " scheduled"}
          aria-pressed={selected} aria-current={isToday(date) ? "date" : undefined}
          className={isSameMonth(date, month) ? "" : "outside"}
          onClick={() => choose(selected ? null : date)}>
          {date.getDate()}{scheduled > 0 && <i />}
        </button>;
      })}
    </div>
    <div className="legend"><i /> Scheduled
      <button onClick={() => { setMonth(startOfMonth(new Date())); choose(new Date()); }}>Today</button>
    </div>
    <h2 className="up-next">Up next</h2>
    {!upcoming.length && <p>No posts scheduled. Pick a draft to schedule it.</p>}
    {upcoming.map(post =>
      <button key={post._id} className="upcoming" onClick={() => open(post)}>
        <strong><Clock3 />{when(post.scheduledAt!)}</strong>
        <span>{post.content}</span>
        <small>{accountName(post.threadsAccountId)}</small>
      </button>)}
    <small>{Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
  </section>;
}
