import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { SchedulePattern, type ScheduleConfig } from "../models/Post.js";

// REQ-PUB-001, REQ-UX-001
export function nextScheduledOccurrence(config: ScheduleConfig, after: Date): Date | undefined {
  if (config.pattern === SchedulePattern.ONCE) {
    return config.scheduledAt > after ? config.scheduledAt : undefined;
  }

  const timeZone = config.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = config.time ?? formatInTimeZone(config.scheduledAt, timeZone, "HH:mm");
  const first = Math.max(after.getTime() + 1, config.scheduledAt.getTime());
  const day = new Date(`${formatInTimeZone(first, timeZone, "yyyy-MM-dd")}T00:00:00Z`);
  const end = config.endDate?.getTime() ?? Infinity;

  for (let offset = 0; offset < 370; offset++, day.setUTCDate(day.getUTCDate() + 1)) {
    if (config.pattern === SchedulePattern.WEEKLY && !(config.daysOfWeek?.length
      ? config.daysOfWeek : [1]).includes(day.getUTCDay())) continue;
    if (config.pattern === SchedulePattern.MONTHLY && day.getUTCDate() !== (config.dayOfMonth ?? 1)) continue;
    const wallTime = `${day.toISOString().slice(0, 10)}T${time}`;
    const candidate = fromZonedTime(wallTime, timeZone);
    if (candidate.getTime() > end) return undefined;
    if (candidate.getTime() >= first && formatInTimeZone(candidate, timeZone, "yyyy-MM-dd'T'HH:mm") === wallTime) {
      return candidate;
    }
  }
  return undefined;
}
