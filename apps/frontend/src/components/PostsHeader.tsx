import { Calendar } from "lucide-react";
import { Button } from "./ui/button";

interface PostsHeaderProps {
  selectedCount: number;
  onClear: () => void;
  onBulkDelete: () => void;
  onBulkSchedule?: () => void;
  onBulkScheduleRandom?: () => void;
  onBulkCancel?: () => void;
}

// REQ-UX-002
export function PostsHeader({
  selectedCount,
  onClear,
  onBulkDelete,
  onBulkSchedule,
  onBulkScheduleRandom,
  onBulkCancel,
}: PostsHeaderProps) {
  if (!selectedCount) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 p-3">
      <span className="text-sm font-medium">{selectedCount} selected</span>
      <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
      <div className="flex flex-wrap gap-2 sm:ml-auto">
        {onBulkScheduleRandom && (
          <Button size="sm" onClick={onBulkScheduleRandom}>
            <Calendar aria-hidden="true" className="mr-1.5 size-4" />
            Distribute Schedule
          </Button>
        )}
        {onBulkSchedule && <Button size="sm" variant="outline" onClick={onBulkSchedule}>Schedule Together</Button>}
        {onBulkCancel && <Button size="sm" variant="outline" onClick={onBulkCancel}>Cancel Schedules</Button>}
        <Button size="sm" variant="destructive" onClick={onBulkDelete}>Delete</Button>
      </div>
    </div>
  );
}
