import { format } from "date-fns";
import { useId, useState, type FormEvent } from "react";
import type { ScheduleConfig } from "@/types";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";

interface ScheduleAccount {
  id: string;
  accountName: string;
}

interface SchedulerModalProps {
  onClose: () => void;
  onSchedule: (config: ScheduleConfig, accountIds: string[]) => Promise<void>;
  accounts?: ScheduleAccount[];
  initialAccountId?: string;
  fixedTargets?: { accountName: string; count: number }[];
}

const patterns = [
  { value: "ONCE", label: "One time" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "DATE_RANGE", label: "Daily in a date range" },
] as const;
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fieldClass = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm";

export function SchedulerModal({
  onClose,
  onSchedule,
  accounts = [],
  initialAccountId,
  fixedTargets,
}: SchedulerModalProps) {
  const id = useId();
  const [pattern, setPattern] = useState<ScheduleConfig["pattern"]>("ONCE");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("09:00");
  const [days, setDays] = useState([1]);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [endDate, setEndDate] = useState("");
  const [accountIds, setAccountIds] = useState(initialAccountId ? [initialAccountId] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const targets = fixedTargets ?? accounts
    .filter((account) => accountIds.includes(account.id))
    .map(({ accountName }) => ({ accountName, count: 1 }));

  // REQ-UX-001
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const scheduledAt = new Date(`${date}T${time}`);
    if (!date || !time || Number.isNaN(scheduledAt.getTime()) ||
        format(scheduledAt, "yyyy-MM-dd'T'HH:mm") !== `${date}T${time}`) {
      setError("Choose a valid local date and time.");
      return;
    }
    if (scheduledAt <= new Date()) {
      setError("Choose a time in the future.");
      return;
    }
    if ((!fixedTargets && !accountIds.length) || !targets.length) {
      setError("Select at least one Threads account.");
      return;
    }
    if (pattern === "WEEKLY" && !days.length) {
      setError("Select at least one day of the week.");
      return;
    }
    if (pattern === "DATE_RANGE" && (!endDate || endDate < date)) {
      setError("Choose an end date on or after the start date.");
      return;
    }

    setBusy(true);
    try {
      await onSchedule({
        pattern,
        scheduledAt: scheduledAt.toISOString(),
        time,
        timeZone,
        ...(pattern === "WEEKLY" && { daysOfWeek: days }),
        ...(pattern === "MONTHLY" && { dayOfMonth }),
        ...(pattern === "DATE_RANGE" && { endDate: new Date(`${endDate}T23:59:59.999`).toISOString() }),
      }, accountIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the schedule. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Schedule Posts"
      description="Review the Threads accounts and posting time before you save the schedule."
      onClose={onClose}
      busy={busy}
    >
      <form className="space-y-4" onSubmit={submit}>
        {!fixedTargets && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Threads accounts</legend>
            {accounts.map(({ id, accountName }) => (
              <label key={id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={accountIds.includes(id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setAccountIds((previous) => checked ? [...previous, id] : previous.filter((item) => item !== id));
                  }}
                />
                {accountName}
              </label>
            ))}
          </fieldset>
        )}

        <label className="block text-sm font-medium" htmlFor={`${id}-pattern`}>
          Schedule type
          <select id={`${id}-pattern`} value={pattern} className={fieldClass}
            onChange={(event) => setPattern(event.target.value as ScheduleConfig["pattern"])}>
            {patterns.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">
            {pattern === "ONCE" ? "Date" : "Start date"}
            <input type="date" name="date" className={fieldClass} value={date}
              min={format(new Date(), "yyyy-MM-dd")} onChange={(event) => setDate(event.target.value)} required />
          </label>
          <label className="text-sm font-medium">
            Time
            <input type="time" name="time" className={fieldClass} value={time}
              onChange={(event) => setTime(event.target.value)} required />
          </label>
        </div>

        {pattern === "WEEKLY" && (
          <fieldset>
            <legend className="text-sm font-medium">Repeat on</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {weekdays.map((day, index) => (
                <button type="button" key={day} aria-pressed={days.includes(index)}
                  className="rounded-md border px-2.5 py-1.5 text-sm aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  onClick={() => setDays((previous) => previous.includes(index)
                    ? previous.filter((item) => item !== index)
                    : [...previous, index])}>
                  {day}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {pattern === "MONTHLY" && (
          <label className="block text-sm font-medium">
            Day of month
            <input type="number" name="dayOfMonth" min={1} max={31} className={fieldClass}
              value={dayOfMonth} onChange={(event) => setDayOfMonth(Number(event.target.value))} required />
          </label>
        )}

        {pattern === "DATE_RANGE" && (
          <label className="block text-sm font-medium">
            End date
            <input type="date" name="endDate" className={fieldClass} value={endDate} min={date}
              onChange={(event) => setEndDate(event.target.value)} required />
          </label>
        )}

        <div className="rounded-lg border bg-muted/50 p-3 text-sm">
          <p className="font-medium">Schedule summary</p>
          <p>{date || "Choose a date"} · {time} · {timeZone}</p>
          {targets.length > 0 && (
            <ul className="mt-1 space-y-1">
              {targets.map(({ accountName, count }) => (
                <li key={accountName}>{accountName} · {count} {count === 1 ? "post" : "posts"}</li>
              ))}
            </ul>
          )}
        </div>

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? "Scheduling…" : "Confirm Schedule"}</Button>
        </div>
      </form>
    </Modal>
  );
}
