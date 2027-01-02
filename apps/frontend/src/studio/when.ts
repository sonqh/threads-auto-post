import { format, isToday, isTomorrow } from "date-fns";

export function when(value: string | Date) {
  const date = new Date(value);
  const day = isToday(date) ? "Today" : isTomorrow(date) ? "Tomorrow" : format(date, "MMM d");
  return day + ", " + format(date, "HH:mm");
}
