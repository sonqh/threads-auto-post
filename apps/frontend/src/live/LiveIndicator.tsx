import { RefreshCw } from "lucide-react";
import { format } from "date-fns";
import { useLiveState } from "./useLive";

// REQ-PUSH-005
export function LiveIndicator() {
  const { status, lastSync, refresh } = useLiveState();
  const last = lastSync ? ` Last update ${format(lastSync, "HH:mm:ss")}.` : "";
  const text = {
    connecting: "Connecting…", live: "Live", stale: `Reconnecting.${last}`,
    unavailable: `Live updates are off.${last}`, forbidden: "This account is unavailable.",
  }[status];
  return <div className="flex items-center gap-2 text-xs text-muted-foreground">
    <span aria-hidden="true" className={`size-2 rounded-full ${status === "live" ? "bg-green-600" : "bg-amber-500"}`} />
    <span role="status" title={last.trim() || undefined}>{text}</span>
    <button aria-label="Refresh data" onClick={refresh} className="rounded p-1 hover:bg-muted">
      <RefreshCw aria-hidden="true" className="size-3.5" />
    </button>
  </div>;
}
