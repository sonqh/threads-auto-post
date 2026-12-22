import { format } from "date-fns";
import {
  Download,
  ArrowUp,
  ArrowDown,
  Plus,
  FileUp,
} from "lucide-react";
import { useEffect, useState, useCallback, useMemo } from "react";
import {
  usePostList,
  useThreadsPublish,
  useCredentials,
  useAccountContext,
} from "../hooks";
import { PostsHeader } from "./PostsHeader";
import { PostsTable } from "./PostsTable";
import { EditPostModal } from "./EditPostModal";
import { SchedulerModal } from "./SchedulerModal";
import { BulkSchedulerModal } from "./BulkSchedulerModal";
import { Pagination } from "./Pagination";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "./ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import {
  PostStatus,
  PostType,
  type Post,
  type PostStatusType,
  type ScheduleConfig,
} from "@/types";
import { ExcelImporter } from "./ExcelImporter";
import { getApiErrorMessage, postsApi } from "../lib/api";
import { useLiveResource, useLiveScope, useLiveState } from "../live/useLive";

const listResources = ["list"] as const;
const staleNotice = "Live updates stopped. Refresh the data before you publish or retry.";

const STATUS_FILTERS = [
  { value: "", label: "All Posts" },
  { value: PostStatus.DRAFT, label: "Drafts" },
  { value: PostStatus.SCHEDULED, label: "Scheduled" },
  { value: PostStatus.PUBLISHING, label: "Publishing" },
  { value: "NEEDS_ATTENTION", label: "Needs Attention" },
  { value: PostStatus.PUBLISHED, label: "Published" },
] as const;
type StatusFilter = PostStatusType | "" | "NEEDS_ATTENTION";

// REQ-UX-003
export function PostsList({ onConnectAccount }: { onConnectAccount: () => void }) {
  const { selectedAccountId, setSelectedAccount, isInitialized } = useAccountContext();
  const { status: liveStatus } = useLiveState();
  const {
    posts,
    loading,
    error: postsError,
    total,
    page,
    setPage,
    limit,
    setLimit,
    fetchPosts,
    deletePost,
    bulkDelete,
    updatePost,
    createPost,
  } = usePostList();
  const { publish, schedulePost, cancelSchedule, publishing } =
    useThreadsPublish();
  const { credentials, loading: loadingAccounts, error: accountsError, fetchCredentials } = useCredentials();
  // Modal State
  const [showImporter, setShowImporter] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingPost, setEditingPost] = useState<Post | null>(null);
  const [editVersion, setEditVersion] = useState(0);
  const [scheduleTarget, setScheduleTarget] = useState<Post | null>(null);
  const [showBulkSchedulerModal, setShowBulkSchedulerModal] = useState(false);
  const [showSameTimeModal, setShowSameTimeModal] = useState(false);
  const [deleteTargets, setDeleteTargets] = useState<Post[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const activeAccounts = useMemo(() => credentials.filter((account) => account.status === "ACTIVE"), [credentials]);
  const targetForPost = useCallback((post: Post) => post.threadsAccountId
    ? activeAccounts.find((account) => account.id === post.threadsAccountId)
    : activeAccounts.find((account) => account.isDefault), [activeAccounts]);
  const [selectedPosts, setSelectedPosts] = useState<Set<string>>(new Set());
  const [pageSize, setPageSize] = useState(limit);
  const [sortBy, setSortBy] = useState<
    "createdAt" | "scheduledAt" | "publishedAt"
  >("createdAt");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [postTypeFilter, setPostTypeFilter] = useState<string | "">(() => {
    // Read postType from URL on mount
    const params = new URLSearchParams(window.location.search);
    return params.get("postType") || "";
  });

  // UI State
  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>(
    () => {
      // Read status from URL on mount
      const params = new URLSearchParams(window.location.search);
      const statusParam = params.get("status");
      return statusParam &&
        (statusParam === "NEEDS_ATTENTION" || Object.values(PostStatus).includes(statusParam as PostStatusType))
        ? (statusParam as StatusFilter)
        : "";
    },
  );

  const handleAccountChange = (accountId: string) => {
    if (accountId !== selectedAccountId) {
      setScheduleTarget(null);
      setSelectedPosts(new Set());
      setPage(0);
    }
    setSelectedAccount(accountId);
  };

  // Calculate pagination
  const totalPages = Math.ceil(total / pageSize);

  // Load posts when filters, pagination, or selected account change, and after each live change.
  useLiveScope(isInitialized ? selectedAccountId || undefined : null);
  const loadPosts = useMemo(() => {
    let loaded = false;
    return async () => {
      if (!isInitialized) return true;
      const ok = await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined, loaded);
      loaded ||= ok;
      return ok;
    };
  }, [isInitialized, selectedStatus, page, selectedAccountId, fetchPosts]);
  useLiveResource(listResources, loadPosts);

  // Keep the status filter in the URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (selectedStatus) {
      params.set("status", selectedStatus);
    } else {
      params.delete("status");
    }
    const newUrl = `${window.location.pathname}${
      params.toString() ? "?" + params.toString() : ""
    }`;
    window.history.replaceState({}, "", newUrl);
  }, [selectedStatus]);

  // Handlers - Selection
  const handleSelectPost = useCallback((id: string) => {
    setSelectedPosts((prev) => {
      const newSelected = new Set(prev);
      if (newSelected.has(id)) {
        newSelected.delete(id);
      } else {
        newSelected.add(id);
      }
      return newSelected;
    });
  }, []);

  // Handler for sorting
  const handleSort = useCallback(
    (field: "createdAt" | "scheduledAt" | "publishedAt") => {
      if (sortBy === field) {
        // Toggle direction if same field
        setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        // New field, default to descending (newest first)
        setSortBy(field);
        setSortDirection("desc");
      }
    },
    [sortBy],
  );

  // Sort posts in memory
  const sortedPosts = useMemo(() => {
    let filtered = [...posts];

    // Filter by postType if selected
    if (postTypeFilter) {
      filtered = filtered.filter((p) => p.postType === postTypeFilter);
    }

    return filtered.sort((a, b) => {
      let aVal: string | Date | undefined;
      let bVal: string | Date | undefined;

      if (sortBy === "createdAt") {
        aVal = a.createdAt;
        bVal = b.createdAt;
      } else if (sortBy === "scheduledAt") {
        aVal = a.scheduledAt;
        bVal = b.scheduledAt;
      } else if (sortBy === "publishedAt") {
        // Use updatedAt as a proxy for published time
        aVal = a.status === "PUBLISHED" ? a.updatedAt : undefined;
        bVal = b.status === "PUBLISHED" ? b.updatedAt : undefined;
      }

      // Handle undefined values - put them at the end
      if (!aVal && !bVal) return 0;
      if (!aVal) return 1;
      if (!bVal) return -1;

      const aTime =
        aVal instanceof Date ? aVal.getTime() : new Date(aVal).getTime();
      const bTime =
        bVal instanceof Date ? bVal.getTime() : new Date(bVal).getTime();
      const comparison = aTime - bTime;
      return sortDirection === "asc" ? comparison : -comparison;
    });
  }, [posts, sortBy, sortDirection, postTypeFilter]);

  const selectedVisiblePosts = useMemo(
    () => sortedPosts.filter((post) => selectedPosts.has(post._id)),
    [selectedPosts, sortedPosts],
  );
  const selectedVisibleIds = useMemo(
    () => new Set(selectedVisiblePosts.map((post) => post._id)),
    [selectedVisiblePosts],
  );
  const selectedDrafts = selectedVisiblePosts.length > 0 && selectedVisiblePosts.every((post) => post.status === "DRAFT");
  const selectedScheduled = selectedVisiblePosts.length > 0 && selectedVisiblePosts.every((post) => post.status === "SCHEDULED");
  const sameTimeTargets = new Map<string, { accountName: string; count: number }>();
  for (const post of selectedVisiblePosts) {
    const account = targetForPost(post);
    if (account) {
      const count = (sameTimeTargets.get(account.id)?.count ?? 0) + 1;
      sameTimeTargets.set(account.id, { accountName: account.accountName, count });
    }
  }

  // REQ-UX-002
  function handleSelectAll(selected: boolean) {
    setSelectedPosts(new Set(selected ? sortedPosts.map((post) => post._id) : []));
  }

  function openDeleteConfirmation(targets: Post[]) {
    setDeleteError("");
    setDeleteTargets(targets);
  }

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError("");
    try {
      if (deleteTargets.length === 1) {
        await deletePost(deleteTargets[0]._id);
      } else {
        await bulkDelete(deleteTargets.map((post) => post._id));
      }
      setActionNotice(`Deleted ${deleteTargets.length} ${deleteTargets.length === 1 ? "post" : "posts"}.`);
      setDeleteTargets([]);
      setSelectedPosts(new Set());
      await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined);
    } catch (error: unknown) {
      setDeleteError(getApiErrorMessage(error, "Could not delete the selected posts."));
    } finally {
      setDeleting(false);
    }
  }

  async function scheduleAtSameTime(config: ScheduleConfig) {
    const results = await Promise.allSettled(selectedVisiblePosts.map(async (post) => {
      const account = targetForPost(post);
      if (!account) throw new Error("Choose an active account for each post.");
      return schedulePost(post._id, config, [account.id]);
    }));
    const failed = results.flatMap((result, index) => result.status === "rejected"
      ? [selectedVisiblePosts[index]._id]
      : []);
    const succeeded = results.length - failed.length;
    setShowSameTimeModal(false);
    setSelectedPosts(new Set(failed));
    setActionNotice(`${succeeded} scheduled. ${failed.length} failed.${failed.length ? " Unsuccessful posts remain selected." : ""}`);
    await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined);
  }

  const handleBulkCancel = useCallback(
    async (ids: string[]) => {
      try {
        const result = await postsApi.bulkCancel(ids);
        alert(`Successfully cancelled ${result.cancelled} scheduled post(s)`);
        setSelectedPosts(new Set());
        await fetchPosts(
          selectedStatus || undefined,
          page,
          undefined,
          selectedAccountId || undefined,
        );
      } catch (error) {
        console.error("Failed to cancel schedules:", error);
        alert("Failed to cancel schedules. Please try again.");
      }
    },
    [fetchPosts, selectedStatus, page, selectedAccountId],
  );

  async function handleBulkScheduleWithRandomDistribution(
    startTime: string,
    endTime: string,
    options: { randomizeOrder: boolean; accountIds?: string[] },
  ) {
    try {
      const result = await postsApi.bulkSchedule(Array.from(selectedVisibleIds), startTime, endTime, options);
      setActionNotice(`Scheduled ${result.count} ${result.count === 1 ? "post" : "posts"}.`);
      setSelectedPosts(new Set());
      setShowBulkSchedulerModal(false);
      await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined);
    } catch (error: unknown) {
      throw new Error(getApiErrorMessage(error, "Could not schedule the selected posts."), { cause: error });
    }
  }

  function handleDeletePost(id: string) {
    const post = sortedPosts.find((candidate) => candidate._id === id);
    if (post) openDeleteConfirmation([post]);
  }

  const handlePublish = useCallback(
    async (postId: string) => {
      const post = posts.find((p) => p._id === postId);
      if (!post) return;
      // The rows can be old while the connection is down, so do not send anything because of them.
      if (liveStatus === "stale") return setActionNotice(staleNotice);

      const target = targetForPost(post);
      if (!target) {
        setActionNotice("Assign an active Threads account to the draft before publishing.");
        return;
      }

      if (!confirm(`Publish “${post.content.slice(0, 80)}” to ${target.accountName} now?`)) return;

      try {
        await publish(postId, post, target.id);

        setActionNotice(`Queued for ${target.accountName}. Follow progress in Posts.`);
        await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined, true);
      } catch (error) {
        setActionNotice(getApiErrorMessage(error, "Could not queue the post."));
      }
    },
    [posts, publish, fetchPosts, selectedStatus, page, selectedAccountId, targetForPost, liveStatus],
  );

  async function retryPublication(postId: string) {
    if (liveStatus === "stale") return setActionNotice(staleNotice);
    try {
      await postsApi.retryPost(postId);
      setActionNotice("Publishing retry requested.");
      await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined, true);
    } catch (error: unknown) {
      setActionNotice(getApiErrorMessage(error, "Could not retry the post."));
    }
  }

  async function retryComment(postId: string) {
    if (liveStatus === "stale") return setActionNotice(staleNotice);
    try {
      await postsApi.retryComment(postId);
      setActionNotice("Comment retry queued.");
      await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined, true);
    } catch (error: unknown) {
      setActionNotice(getApiErrorMessage(error, "Could not retry the comment."));
    }
  }

  const handleFixStuck = useCallback(
    async (postId: string) => {
      try {
        await postsApi.fixStuckPost(postId);
        // Refresh the posts list
        await fetchPosts(
          selectedStatus || undefined,
          page,
          undefined,
          selectedAccountId || undefined,
        );
        alert("Post fixed! Status updated.");
      } catch (error) {
        console.error("Failed to fix stuck post:", error);
        alert("Failed to fix stuck post. Please try again.");
      }
    },
    [fetchPosts, selectedStatus, page, selectedAccountId],
  );

  const handlePostRecovered = useCallback(
    (_post: Post) => {
      // Refetch the list after recovery - the post parameter tells us which post was recovered
      fetchPosts(
        selectedStatus || undefined,
        page,
        undefined,
        selectedAccountId || undefined,
      );
    },
    [fetchPosts, selectedStatus, page, selectedAccountId],
  );

  function handleSchedule(postId: string) {
    setScheduleTarget(posts.find((post) => post._id === postId) ?? null);
  }

  // REQ-UX-001
  async function handleSchedulerSubmit(config: ScheduleConfig, accountIds: string[]) {
    if (!scheduleTarget) return;

    try {
      if (accountIds.length === 1) {
        await schedulePost(scheduleTarget._id, config, accountIds);
      } else {
        await postsApi.scheduleToMultipleAccounts(scheduleTarget._id, config, accountIds);
      }
      setScheduleTarget(null);
      setActionNotice(accountIds.length === 1 ? "Post scheduled." : `Scheduled to ${accountIds.length} accounts.`);
      await fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined);
    } catch (error: unknown) {
      throw new Error(getApiErrorMessage(error, "Could not schedule the post."), { cause: error });
    }
  }

  const handleCancel = useCallback(
    async (postId: string) => {
      try {
        await cancelSchedule(postId);
        await fetchPosts(
          selectedStatus || undefined,
          page,
          undefined,
          selectedAccountId || undefined,
        );
      } catch (error) {
        console.error("Failed to cancel schedule:", error);
        alert("Failed to cancel schedule. Please try again.");
      }
    },
    [cancelSchedule, fetchPosts, selectedStatus, page, selectedAccountId],
  );

  // Handlers - Edit Modal
  const handleEditPost = useCallback((post: Post) => {
    setEditingPost(post);
    setShowEditModal(true);
  }, []);

  // Handlers - Post Management
  // REQ-POST-001
  const handleNewPost = useCallback(() => {
    const now = new Date();
    setEditingPost({
      _id: "new-draft",
      createdAt: now,
      updatedAt: now,
      content: "",
      status: PostStatus.DRAFT,
      postType: PostType.TEXT,
      imageUrls: [],
      threadsAccountId: activeAccounts.find((account) => account.id === selectedAccountId)?.id ??
        activeAccounts.find((account) => account.isDefault)?.id,
    });
    setShowEditModal(true);
  }, [activeAccounts, selectedAccountId]);

  const latestEdited = posts.find((post) => post._id === editingPost?._id);
  const editConflict = editingPost && latestEdited && latestEdited.updatedAt !== editingPost.updatedAt ? {
    message: "This post changed after you opened it. Your text is still here. The saved version is:",
    latest: latestEdited.content,
    choices: [
      { label: "Keep my text", choose: () => setEditingPost(latestEdited) },
      { label: "Use the saved version", choose: () => { setEditingPost(latestEdited); setEditVersion((version) => version + 1); } },
    ],
  } : undefined;

  const handleSavePost = useCallback(
    async (updatedPost: Partial<Post>) => {
      if (!editingPost) return;

      if (editingPost._id.startsWith("new-")) {
        await createPost(updatedPost);
      } else {
        // Existing post - update
        await updatePost(editingPost._id, updatedPost);
      }

      setShowEditModal(false);
      setEditingPost(null);
      await fetchPosts(
        selectedStatus || undefined,
        page,
        undefined,
        selectedAccountId || undefined,
      );
    },
    [
      editingPost,
      createPost,
      updatePost,
      fetchPosts,
      selectedStatus,
      page,
      selectedAccountId,
    ],
  );

  const handleCloseEditModal = useCallback(() => {
    setShowEditModal(false);
    setEditingPost(null);
  }, []);

  // Handlers - Pagination
  const handlePageChange = useCallback(
    (newPage: number) => {
      setSelectedPosts(new Set());
      setPage(newPage);
    },
    [setPage],
  );

  const handlePageSizeChange = useCallback(
    (newSize: number) => {
      setSelectedPosts(new Set());
      setPageSize(newSize);
      setLimit(newSize);
      setPage(0);
    },
    [setLimit, setPage],
  );

  // Export functionality
  const exportToCSV = useCallback(() => {
    const csv = [
      ["Content", "Type", "Status", "Topic", "Links", "Comment", "Scheduled"],
      ...posts.map((p) => [
        p.content,
        p.postType,
        p.status,
        p.topic || "",
        p.imageUrls?.length || 0,
        p.comment || "",
        p.scheduledAt
          ? format(new Date(p.scheduledAt), "yyyy-MM-dd HH:mm")
          : "",
      ]),
    ]
      .map((row) =>
        row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","),
      )
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `posts-${format(new Date(), "yyyy-MM-dd-HHmmss")}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  }, [posts]);

  // Handler for duplicating post to other accounts
  const handleDuplicateToAccount = useCallback(
    async (postId: string, targetAccountId: string) => {
      try {
        const result = await postsApi.duplicatePost(postId, [targetAccountId]);
        alert(
          `Successfully duplicated post to ${result.duplicatedPosts.length} account(s)`,
        );
        await fetchPosts(
          selectedStatus || undefined,
          page,
          undefined,
          selectedAccountId || undefined,
        );
      } catch (error) {
        console.error("Failed to duplicate post:", error);
        alert("Failed to duplicate post. Please try again.");
      }
    },
    [fetchPosts, selectedStatus, page, selectedAccountId],
  );

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Posts</h1>
            <CardDescription>{total} {total === 1 ? "post" : "posts"}</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={handleNewPost} disabled={activeAccounts.length === 0}>
              <Plus aria-hidden="true" className="mr-1.5 size-4" />
              New Post
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowImporter(true)}>
              <FileUp aria-hidden="true" className="mr-1.5 size-4" />
              Import Excel
            </Button>
            <Button size="sm" variant="outline" onClick={exportToCSV} disabled={!posts.length}>
              <Download aria-hidden="true" className="mr-1.5 size-4" />
              Export
            </Button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2" aria-label="Filter by post status">
          {STATUS_FILTERS.map(({ value, label }) => (
            <Button key={value} aria-pressed={selectedStatus === value}
              variant={selectedStatus === value ? "default" : "outline"} size="sm"
              onClick={() => { setSelectedPosts(new Set()); setPage(0); setSelectedStatus(value); }}>
              {label}
            </Button>
          ))}
        </div>

        {/* Account & Type Filters */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Account Selector Dropdown */}
          <div className="space-y-2">
            <label className="text-sm font-medium">Select Account</label>
            <Select
              value={selectedAccountId || "all-accounts"}
              onValueChange={(id) =>
                handleAccountChange(id === "all-accounts" ? "" : id)
              }
            >
              <SelectTrigger aria-label="Filter by Threads account">
                <SelectValue placeholder="Select an account..." />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all-accounts">All Accounts</SelectItem>
                {credentials.map((cred) => (
                  <SelectItem key={cred.id} value={cred.id}>
                    {cred.accountName || cred.threadsUserId}{" "}
                    {cred.isDefault ? "(Default)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Post Type Dropdown */}
          <div className="space-y-2">
            <label className="text-sm font-medium">Post Type</label>
            <Select
              value={postTypeFilter || "all-types"}
              onValueChange={(type) => {
                setSelectedPosts(new Set());
                setPostTypeFilter(type === "all-types" ? "" : type);
              }}
            >
              <SelectTrigger aria-label="Filter by post type">
                <SelectValue placeholder="All Types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all-types">All Types</SelectItem>
                {Object.values(PostType).map((type) => (
                  <SelectItem key={type} value={type}>
                    {type}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {actionNotice && <p role="status" className="rounded-md border bg-muted/50 p-3 text-sm">{actionNotice}</p>}
        {loadingAccounts ? (
          <p role="status" className="py-10 text-center text-sm text-muted-foreground">Loading Threads accounts…</p>
        ) : accountsError ? (
          <div role="alert" className="rounded-lg border border-red-200 p-4">
            <p className="font-medium">Could not load Threads accounts</p>
            <p className="mb-2 text-sm">{accountsError}</p>
            <Button variant="outline" onClick={() => void fetchCredentials()}>Try Again</Button>
          </div>
        ) : credentials.length === 0 ? (
          <div className="space-y-3 py-10 text-center">
            <h2 className="font-medium">Connect your first Threads account</h2>
            <p className="text-sm text-muted-foreground">Connect an account to start scheduling posts.</p>
            <Button onClick={onConnectAccount}>Connect Threads Account</Button>
          </div>
        ) : loading ? (
          <p role="status" className="py-10 text-center text-sm text-muted-foreground">Loading posts…</p>
        ) : postsError ? (
          <div role="alert" className="rounded-lg border border-red-200 p-4">
            <p className="font-medium">Could not load posts</p>
            <p className="mb-2 text-sm">{postsError}</p>
            <Button variant="outline" onClick={() => void fetchPosts(selectedStatus || undefined, page, undefined, selectedAccountId || undefined)}>
              Try Again
            </Button>
          </div>
        ) : posts.length === 0 ? (
          <div className="space-y-2 py-10 text-center">
            <p className="font-medium">No posts found</p>
            <p className="text-sm text-muted-foreground">{selectedStatus ? "Try a different filter." : "Create a draft or import a workbook."}</p>
          </div>
        ) : (
          <>
            {/* Selection Header */}
            <PostsHeader
              selectedCount={selectedVisiblePosts.length}
              onClear={() => setSelectedPosts(new Set())}
              onBulkDelete={() => openDeleteConfirmation(selectedVisiblePosts)}
              onBulkSchedule={selectedDrafts && [...sameTimeTargets.values()].reduce((sum, target) => sum + target.count, 0) === selectedVisiblePosts.length
                ? () => setShowSameTimeModal(true)
                : undefined}
              onBulkScheduleRandom={selectedDrafts ? () => setShowBulkSchedulerModal(true) : undefined}
              onBulkCancel={selectedScheduled
                ? () => { if (confirm(`Cancel schedules for ${selectedVisiblePosts.length} selected posts?`)) void handleBulkCancel(Array.from(selectedVisibleIds)); }
                : undefined}
            />

            {/* Sorting Controls */}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Sort by:</span>
              <Button
                variant={sortBy === "createdAt" ? "default" : "outline"}
                size="sm"
                onClick={() => handleSort("createdAt")}
              >
                Created
                {sortBy === "createdAt" &&
                  (sortDirection === "asc" ? (
                    <ArrowUp className="ml-1 h-3 w-3" />
                  ) : (
                    <ArrowDown className="ml-1 h-3 w-3" />
                  ))}
              </Button>
              <Button
                variant={sortBy === "scheduledAt" ? "default" : "outline"}
                size="sm"
                onClick={() => handleSort("scheduledAt")}
              >
                Scheduled
                {sortBy === "scheduledAt" &&
                  (sortDirection === "asc" ? (
                    <ArrowUp className="ml-1 h-3 w-3" />
                  ) : (
                    <ArrowDown className="ml-1 h-3 w-3" />
                  ))}
              </Button>
              <Button
                variant={sortBy === "publishedAt" ? "default" : "outline"}
                size="sm"
                onClick={() => handleSort("publishedAt")}
              >
                Published
                {sortBy === "publishedAt" &&
                  (sortDirection === "asc" ? (
                    <ArrowUp className="ml-1 h-3 w-3" />
                  ) : (
                    <ArrowDown className="ml-1 h-3 w-3" />
                  ))}
              </Button>
            </div>

            {/* Posts Table */}
            <PostsTable
              posts={sortedPosts}
              selectedIds={selectedVisibleIds}
              onSelectAll={handleSelectAll}
              onSelectPost={handleSelectPost}
              onEditPost={handleEditPost}
              onPublish={handlePublish}
              onRetryPublish={retryPublication}
              onRetryComment={retryComment}
              onSchedule={handleSchedule}
              onCancel={handleCancel}
              onDelete={handleDeletePost}
              onFixStuck={handleFixStuck}
              onPostRecovered={handlePostRecovered}
              onDuplicateToAccount={handleDuplicateToAccount}
              publishingIds={
                new Set(Object.keys(publishing).filter((id) => publishing[id]))
              }
              credentials={credentials}
            />

            {/* Pagination */}
            <Pagination
              currentPage={page}
              totalPages={totalPages}
              totalItems={total}
              pageSize={pageSize}
              onPageChange={handlePageChange}
              onPageSizeChange={handlePageSizeChange}
            />
          </>
        )}

        {showImporter && (
          <ExcelImporter onClose={() => setShowImporter(false)}
            onImportComplete={async () => {
              handleAccountChange("");
              setPage(0);
              setSelectedStatus(PostStatus.DRAFT);
              await fetchPosts(PostStatus.DRAFT);
            }} />
        )}

        {/* Edit Post Modal */}
        {showEditModal && editingPost && (
          <EditPostModal
            key={editVersion}
            conflict={editConflict}
            post={editingPost}
            onClose={handleCloseEditModal}
            onSave={handleSavePost}
            credentials={credentials}
          />
        )}

        {scheduleTarget && (
          <SchedulerModal
            onClose={() => setScheduleTarget(null)}
            onSchedule={handleSchedulerSubmit}
            accounts={activeAccounts}
            initialAccountId={targetForPost(scheduleTarget)?.id}
          />
        )}
        {showSameTimeModal && (
          <SchedulerModal
            onClose={() => setShowSameTimeModal(false)}
            onSchedule={scheduleAtSameTime}
            fixedTargets={[...sameTimeTargets.values()]}
          />
        )}
        {showBulkSchedulerModal && (
          <BulkSchedulerModal
            onClose={() => setShowBulkSchedulerModal(false)}
            onSchedule={handleBulkScheduleWithRandomDistribution}
            posts={selectedVisiblePosts.map((post) => ({
              id: post._id,
              content: post.content,
              accountId: post.threadsAccountId,
            }))}
            accounts={activeAccounts}
          />
        )}
        {deleteTargets.length > 0 && (
          <Modal title={`Delete ${deleteTargets.length} ${deleteTargets.length === 1 ? "post" : "posts"}?`}
            description="This removes the selected posts from Posts Manager."
            onClose={() => setDeleteTargets([])} busy={deleting}>
            <ul className="max-h-56 space-y-2 overflow-y-auto text-sm">
              {deleteTargets.map((post) => (
                <li key={post._id} className="rounded border p-2">
                  <p className="line-clamp-2">{post.content}</p>
                  <p className="text-muted-foreground">{credentials.find((account) => account.id === post.threadsAccountId)?.accountName ?? "Unassigned"}</p>
                </li>
              ))}
            </ul>
            {deleteError && <p role="alert" className="my-2 text-sm text-red-700">{deleteError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDeleteTargets([])} disabled={deleting}>Cancel</Button>
              <Button variant="destructive" onClick={confirmDelete} disabled={deleting}>{deleting ? "Deleting…" : "Delete Posts"}</Button>
            </div>
          </Modal>
        )}
      </CardContent>
    </Card>
  );
}
