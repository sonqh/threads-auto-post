import {
  Calendar,
  Edit2,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Zap,
  MoreVertical,
  Copy,
  UserCircle2,
} from "lucide-react";
import React, { useState, useEffect } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { TableCell, TableRow as TableRowComponent } from "./ui/table";
import { ProgressSpinner } from "./ProgressSpinner";
import { StuckPostRecoveryModal } from "./StuckPostRecoveryModal";
import type { Post, PostStatusType } from "@/types";
import type { StoredCredential } from "@/hooks/useCredentials";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "./ui/dropdown-menu";

interface PostRowProps {
  post: Post;
  selected: boolean;
  onSelect: (id: string) => void;
  onEdit: (post: Post) => void;
  onPublish: (postId: string) => void;
  onRetryPublish: (postId: string) => void;
  onRetryComment: (postId: string) => void;
  onSchedule: (postId: string) => void;
  onCancel: (postId: string) => void;
  onDelete: (postId: string) => void;
  onFixStuck?: (postId: string) => void;
  onPostRecovered?: (post: Post) => void;
  onDuplicateToAccount?: (postId: string, targetAccountId: string) => void;
  publishing?: boolean;
  credentials?: StoredCredential[];
}

// REQ-UX-003, REQ-UX-004
export const PostRow: React.FC<PostRowProps> = ({
  post,
  selected,
  onSelect,
  onEdit,
  onPublish,
  onRetryPublish,
  onRetryComment,
  onSchedule,
  onCancel,
  onDelete,
  onFixStuck,
  onPostRecovered,
  onDuplicateToAccount,
  publishing = false,
  credentials,
}) => {
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [publishingElapsed, setPublishingElapsed] = useState<number>();
  const isStuckPublishing = !post.publishingExecutionId && post.status === "PUBLISHING" && (publishingElapsed ?? 0) > 120;

  // Enhanced status badge with modern design
  const getStatusBadge = (status: PostStatusType): string => {
    const baseClasses =
      "px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5";

    switch (status) {
      case "DRAFT":
        return `${baseClasses} bg-gray-100 text-gray-700 border border-gray-200`;
      case "SCHEDULED":
        return `${baseClasses} bg-blue-50 text-blue-700 border border-blue-200`;
      case "PUBLISHING":
        return `${baseClasses} bg-yellow-50 text-yellow-700 border border-yellow-200 motion-safe:animate-pulse`;
      case "PUBLISHED":
        return `${baseClasses} bg-green-50 text-green-700 border border-green-200`;
      case "FAILED":
        return `${baseClasses} bg-red-50 text-red-700 border border-red-200`;
      default:
        return `${baseClasses} bg-gray-100 text-gray-700 border border-gray-200`;
    }
  };

  // Get status icon
  const getStatusIcon = (status: PostStatusType) => {
    switch (status) {
      case "DRAFT":
        return "📝";
      case "SCHEDULED":
        return "📅";
      case "PUBLISHING":
        return "🚀";
      case "PUBLISHED":
        return "✅";
      case "FAILED":
        return "❌";
      default:
        return "📄";
    }
  };

  // Get account name from account ID or default account
  const getAccountName = () => {
    if (!credentials || credentials.length === 0) {
      return "No Account";
    }

    // If post has a specific account ID, find and return it
    if (post.threadsAccountId) {
      const account = credentials.find((c) => c.id === post.threadsAccountId);
      return account?.accountName || "Unknown Account";
    }

    // If no account ID, find and return the default account
    const defaultAccount = credentials.find((c) => c.isDefault);
    if (defaultAccount) {
      return defaultAccount.accountName;
    }

    // Fallback to first account if no default found
    return "Unassigned";
  };

  const canPublish = post.status === "DRAFT";
  const canSchedule = post.status === "DRAFT";
  const canCancel = post.status === "SCHEDULED";

  // Check if post is stuck in PUBLISHING (more than 2 minutes)
  // Use useEffect to avoid calling impure Date.now() during render
  useEffect(() => {
    const checkStuckStatus = () => {
      if (post.status === "PUBLISHING" && post.publishingProgress?.startedAt) {
        const timeElapsed =
          Date.now() - new Date(post.publishingProgress.startedAt).getTime();
        setPublishingElapsed(Math.max(0, Math.floor(timeElapsed / 1000)));
      } else {
        setPublishingElapsed(undefined);
      }
    };

    if (post.status !== "PUBLISHING") return;
    checkStuckStatus();
    const interval = setInterval(checkStuckStatus, 10000);

    return () => clearInterval(interval);
  }, [post.status, post.publishingProgress?.startedAt]);

  const handleOpenRecoveryModal = () => {
    setShowRecoveryModal(true);
  };

  const handleRecovered = (recoveredPost: Post) => {
    setShowRecoveryModal(false);
    if (onPostRecovered) {
      onPostRecovered(recoveredPost);
    }
  };

  return (
    <>
      <TableRowComponent className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-lg border p-3 lg:table-row lg:rounded-none lg:border-x-0 lg:border-t-0 lg:p-0">
        <TableCell className="row-start-1 p-0 pt-0.5 lg:sticky lg:left-0 lg:z-10 lg:bg-white lg:p-4">
          <Checkbox
            aria-label={`Select post: ${post.content.slice(0, 50)}`}
            checked={selected}
            onCheckedChange={() => onSelect(post._id)}
          />
        </TableCell>

        <TableCell className="col-start-2 row-start-1 min-w-0 p-0 lg:p-4">
          <div>
            <p className="line-clamp-2 break-words text-sm font-medium lg:max-w-xs">
              {post.content.length > 100
                ? `${post.content.substring(0, 100)}...`
                : post.content}
            </p>
            {post.imageUrls && post.imageUrls.length > 0 && (
              <div className="text-xs text-gray-500 mt-1">
                {post.imageUrls.length} image
                {post.imageUrls.length > 1 ? "s" : ""}
              </div>
            )}
          </div>
        </TableCell>

        <TableCell className="col-start-2 p-0 lg:p-4">
          {/* Compact Status Badge */}
          <div className="flex items-center gap-2">
            <span className={getStatusBadge(post.status as PostStatusType)}>
              <span aria-hidden="true" className="text-sm">
                {getStatusIcon(post.status as PostStatusType)}
              </span>
              <span>{post.publishingNeedsReview ? "Verify on Threads" : post.status}</span>
            </span>

            {/* Compact Progress Indicator (Publishing only) */}
            {post.status === "PUBLISHING" && post.publishingProgress && (
              <div
                className="flex items-center gap-1.5"
                title={post.publishingProgress.currentStep || "Publishing..."}
              >
                <ProgressSpinner
                  isActive={true}
                  currentStep={post.publishingProgress.currentStep}
                  size="sm"
                />
                {publishingElapsed !== undefined && (
                  <span className="text-xs text-gray-400">
                    {publishingElapsed}
                    s
                  </span>
                )}
              </div>
            )}

            {/* Stuck Warning (compact) */}
            {isStuckPublishing && (
              <span className="text-xs bg-red-50 text-red-700 px-1.5 py-0.5 rounded border border-red-200 font-semibold">
                ⚠️
              </span>
            )}
          </div>
          {post.status === "FAILED" && post.error && (
            <p className="mt-1 break-words text-xs text-red-700">{post.error}</p>
          )}
          {post.threadsPostId && (
            <p className="mt-1 break-all text-xs text-muted-foreground">Threads ID: {post.threadsPostId}</p>
          )}
          {post.commentStatus === "FAILED" && (
            <div className="mt-1 break-words text-xs text-amber-800">
              <p>{post.commentNeedsReview ? "Comment needs review" : "Comment failed"}{post.commentError ? `: ${post.commentError}` : ""}</p>
              {!post.commentNeedsReview && post.latestPublishedExecutionId && (
                <Button size="sm" variant="outline" className="mt-1" onClick={() => onRetryComment(post._id)}>
                  Retry Comment
                </Button>
              )}
            </div>
          )}
        </TableCell>

        <TableCell className="hidden lg:table-cell">
          <span className="text-sm text-gray-600">{post.postType}</span>
        </TableCell>

        <TableCell className="col-start-2 p-0 lg:p-4">
          <span className="mr-1 text-xs text-muted-foreground lg:sr-only">Account</span>
          <span className="break-words text-sm font-medium text-blue-700 bg-blue-50 px-2 py-1 rounded">
            {getAccountName()}
          </span>
        </TableCell>

        <TableCell className="hidden lg:table-cell">
          {post.imageUrls && post.imageUrls.length > 0 ? (
            <span className="text-sm text-gray-700 font-medium">
              {post.imageUrls.length}{" "}
              {post.imageUrls.length === 1 ? "link" : "links"}
            </span>
          ) : (
            <span className="text-sm text-gray-400">-</span>
          )}
        </TableCell>

        <TableCell className="hidden lg:table-cell">
          {post.comment ? (
            <p
              className="text-xs text-gray-600 line-clamp-2 max-w-[150px]"
              title={post.comment}
            >
              {post.comment}
            </p>
          ) : (
            <span className="text-sm text-gray-400">-</span>
          )}
        </TableCell>

        <TableCell className="col-start-2 p-0 lg:p-4">
          <span className="mr-1 text-xs text-muted-foreground lg:sr-only">Scheduled</span>
          {post.scheduledAt ? (
            <span className="text-sm text-gray-600">
              {new Intl.DateTimeFormat(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: post.scheduleConfig?.timeZone,
              }).format(new Date(post.scheduledAt))}
              {post.scheduleConfig?.timeZone ? ` · ${post.scheduleConfig.timeZone}` : ""}
            </span>
          ) : (
            <span className="text-sm text-gray-400">-</span>
          )}
        </TableCell>

        <TableCell className="hidden lg:table-cell">
          <span className="text-sm text-gray-600">{post.topic || "-"}</span>
        </TableCell>

        <TableCell className="col-span-2 border-t p-0 pt-2 text-right lg:sticky lg:right-0 lg:z-10 lg:border-0 lg:bg-white lg:p-4">
          <div className="flex flex-wrap justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              aria-label="Edit post"
              disabled={post.status === "PUBLISHING" || (post.status === "SCHEDULED" && Boolean(post.publishingExecutionId))}
              onClick={() => onEdit(post)}
              className="size-10 p-0 lg:size-8"
            >
              <Edit2 className="h-4 w-4" />
            </Button>

            {/* Duplicate to Account Dropdown */}
            {onDuplicateToAccount && credentials && credentials.length > 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="size-10 p-0 lg:size-8"
                    aria-label="More post actions"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Copy className="h-4 w-4 mr-2" />
                      Duplicate to Account...
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {credentials
                        .filter((c) => c.id !== post.threadsAccountId)
                        .map((account) => (
                          <DropdownMenuItem
                            key={account.id}
                            onClick={() =>
                              onDuplicateToAccount(post._id, account.id)
                            }
                          >
                            <UserCircle2 className="h-4 w-4 mr-2" />
                            {account.accountName || account.threadsUserId}
                          </DropdownMenuItem>
                        ))}
                      {credentials.filter((c) => c.id !== post.threadsAccountId)
                        .length === 0 && (
                        <DropdownMenuItem disabled>
                          No other accounts available
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {isStuckPublishing && onFixStuck && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleOpenRecoveryModal}
                className="size-10 p-0 lg:size-8 text-yellow-600 hover:text-yellow-700"
                aria-label="Check and recover a stuck post"
              >
                <Zap className="h-4 w-4" />
              </Button>
            )}

            {post.status === "FAILED" && !post.publishingNeedsReview && (!post.threadsPostId || post.publishingExecutionId) && (
              <Button size="sm" variant="ghost" aria-label="Retry publishing" onClick={() => onRetryPublish(post._id)}>
                <RotateCcw aria-hidden="true" className="size-4" />
              </Button>
            )}

            {canPublish && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Publish now"
              onClick={() => onPublish(post._id)}
                disabled={publishing}
                className="size-10 p-0 lg:size-8"
              >
                <Play className="h-4 w-4" />
              </Button>
            )}

            {canSchedule && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Schedule post"
              onClick={() => onSchedule(post._id)}
                className="size-10 p-0 lg:size-8"
              >
                <Calendar className="h-4 w-4" />
              </Button>
            )}

            {canCancel && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Cancel schedule"
              onClick={() => onCancel(post._id)}
                className="size-10 p-0 lg:size-8"
              >
                <Square className="h-4 w-4" />
              </Button>
            )}

            <Button
              variant="ghost"
              size="sm"
              disabled={post.status === "PUBLISHING"}
              aria-label="Delete post"
              onClick={() => onDelete(post._id)}
              className="size-10 p-0 lg:size-8 text-red-600 hover:text-red-700"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </TableCell>
      </TableRowComponent>

      {/* Recovery Modal - rendered as portal */}
      {showRecoveryModal && (
        <StuckPostRecoveryModal
          post={post}
          onClose={() => setShowRecoveryModal(false)}
          onRecovered={handleRecovered}
        />
      )}
    </>
  );
};
