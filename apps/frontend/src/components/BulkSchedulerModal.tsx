import { format } from "date-fns";
import { useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";

interface BulkSchedulerModalProps {
  onClose: () => void;
  onSchedule: (
    startTime: string,
    endTime: string,
    options: { randomizeOrder: boolean; accountIds?: string[] },
  ) => Promise<void>;
  posts: { id: string; content: string; accountId?: string }[];
  accounts: { id: string; accountName: string }[];
}

const fieldClass = "mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm";

// REQ-UX-001
export function BulkSchedulerModal({ onClose, onSchedule, posts, accounts }: BulkSchedulerModalProps) {
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("20:00");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("22:00");
  const [randomizeOrder, setRandomizeOrder] = useState(true);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const accountNames = new Map(accounts.map((account) => [account.id, account.accountName]));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const targets = posts.map((post, index) => ({
    ...post,
    accountName: accountNames.get(accountIds.length ? accountIds[index % accountIds.length] : post.accountId ?? ""),
  }));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const start = new Date(`${startDate}T${startTime}`);
    const end = new Date(`${endDate}T${endTime}`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ||
        format(start, "yyyy-MM-dd'T'HH:mm") !== `${startDate}T${startTime}` ||
        format(end, "yyyy-MM-dd'T'HH:mm") !== `${endDate}T${endTime}` ||
        start <= new Date() || end.getTime() - start.getTime() < posts.length * 5 * 60_000) {
      setError(`Choose a future window of at least ${posts.length * 5} minutes.`);
      return;
    }
    if (targets.some((target) => !target.accountName) || accountIds.length > posts.length) {
      setError("Each post needs an active target. Select no more accounts than posts.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSchedule(start.toISOString(), end.toISOString(), {
        randomizeOrder,
        ...(accountIds.length > 0 && { accountIds }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not schedule these posts.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Distribute Schedule"
      description="Choose a time window and review the target account for each post."
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} className="space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Assign to different accounts</legend>
          <p className="text-sm text-muted-foreground">Leave all boxes clear to keep each post’s current account.</p>
          {accounts.map(({ id, accountName }) => (
            <label key={id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
              <input type="checkbox" checked={accountIds.includes(id)} onChange={(event) => {
                const checked = event.target.checked;
                setAccountIds((previous) => checked ? [...previous, id] : previous.filter((entry) => entry !== id));
              }} />
              {accountName}
            </label>
          ))}
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm font-medium">Start date
            <input type="date" name="startDate" required value={startDate} className={fieldClass}
              min={format(new Date(), "yyyy-MM-dd")} onChange={(event) => setStartDate(event.target.value)} />
          </label>
          <label className="text-sm font-medium">Start time
            <input type="time" name="startTime" required value={startTime} className={fieldClass}
              onChange={(event) => setStartTime(event.target.value)} />
          </label>
          <label className="text-sm font-medium">End date
            <input type="date" name="endDate" required value={endDate} className={fieldClass}
              min={startDate} onChange={(event) => setEndDate(event.target.value)} />
          </label>
          <label className="text-sm font-medium">End time
            <input type="time" name="endTime" required value={endTime} className={fieldClass}
              onChange={(event) => setEndTime(event.target.value)} />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={randomizeOrder} onChange={(event) => setRandomizeOrder(event.target.checked)} />
          Randomize posting order
        </label>
        <div className="rounded-lg border bg-muted/50 p-3 text-sm">
          <p className="font-medium">{posts.length} {posts.length === 1 ? "post" : "posts"}</p>
          <p>{startDate && endDate ? `${startDate} ${startTime} to ${endDate} ${endTime}` : "Choose a time window"} · {timeZone}</p>
          <ul className="mt-2 max-h-44 space-y-1 overflow-y-auto">
            {targets.map((target) => (
              <li key={target.id} className="flex justify-between gap-2">
                <span className="min-w-0 truncate">{target.content}</span>
                <span className="text-right font-medium">{target.accountName ?? "Select an account"}</span>
              </li>
            ))}
          </ul>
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
