import { SchedulePattern, type ScheduleConfig } from "../models/Post.js";

// REQ-UX-001
export function parseSchedule(body: Record<string, unknown>): ScheduleConfig {
  const { pattern, scheduledAt, daysOfWeek, dayOfMonth, endDate, time, timeZone } = body;
  if (!Object.values(SchedulePattern).includes(pattern as SchedulePattern)) {
    throw new Error("Choose a valid schedule pattern");
  }
  const date = typeof scheduledAt === "string" ? new Date(scheduledAt) : new Date(NaN);
  if (!Number.isFinite(date.getTime()) || date <= new Date()) {
    throw new Error("Scheduled time must be in the future");
  }
  const schedule: ScheduleConfig = { pattern: pattern as SchedulePattern, scheduledAt: date };

  if (time !== undefined) {
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new Error("Choose a valid time");
    }
    schedule.time = time;
  }
  if (timeZone !== undefined) {
    if (typeof timeZone !== "string") throw new Error("Choose a valid timezone");
    try {
      schedule.timeZone = new Intl.DateTimeFormat(undefined, { timeZone }).resolvedOptions().timeZone;
    } catch {
      throw new Error("Choose a valid timezone");
    }
  }
  if (schedule.pattern === SchedulePattern.WEEKLY && daysOfWeek !== undefined) {
    if (!Array.isArray(daysOfWeek) || !daysOfWeek.length ||
        !daysOfWeek.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
      throw new Error("Choose at least one valid day of the week");
    }
    schedule.daysOfWeek = Array.from(new Set(daysOfWeek));
  }
  if (schedule.pattern === SchedulePattern.MONTHLY && dayOfMonth !== undefined) {
    if (typeof dayOfMonth !== "number" || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
      throw new Error("Choose a day of the month from 1 to 31");
    }
    schedule.dayOfMonth = dayOfMonth;
  }
  if (schedule.pattern === SchedulePattern.DATE_RANGE) {
    const end = typeof endDate === "string" ? new Date(endDate) : new Date(NaN);
    if (!Number.isFinite(end.getTime()) || end < date) throw new Error("Choose an end date after the start time");
    schedule.endDate = end;
  }
  return schedule;
}
