import { useEffect, useId, useRef, useState } from "react";
import { PostType, type Post } from "@/types";
import { contentApi, getApiErrorMessage } from "@/lib/api";
import { validateLink } from "@/lib/linkValidation";
import type { StoredCredential } from "@/hooks/useCredentials";
import { TagInput } from "./TagInput";
import { Button } from "./ui/button";
import { Modal } from "./ui/dialog";

// Someone else changed the draft. The operator chooses before the next save.
export interface EditConflict {
  message: string;
  latest?: string;
  choices: { label: string; choose: () => void }[];
}

interface EditPostModalProps {
  post: Post;
  onClose: () => void;
  onSave: (updatedPost: Partial<Post>) => Promise<void>;
  credentials?: StoredCredential[];
  conflict?: EditConflict;
}

const fieldClass = "mt-1 block w-full rounded-md border bg-background p-2 text-sm";

// REQ-POST-001, REQ-UX-004, REQ-DRAFT-001, REQ-DESK-004
export function EditPostModal({ post, onClose, onSave, credentials = [], conflict }: EditPostModalProps) {
  const id = useId();
  const initialTopics = post.topic?.split(",").map((tag) => tag.trim()) ?? [];
  const initialMedia = (post.imageUrls ?? []).filter((url) => url !== post.videoUrl).join("\n");
  const [content, setContent] = useState(post.content);
  const [topicTags, setTopicTags] = useState(initialTopics);
  const [comment, setComment] = useState(post.comment ?? "");
  const [media, setMedia] = useState(initialMedia);
  const [video, setVideo] = useState(post.videoUrl ?? "");
  const [account, setAccount] = useState(post.threadsAccountId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [brief, setBrief] = useState("");
  const [language, setLanguage] = useState(() => navigator.language.toLowerCase().startsWith("vi") ? "vi" : "en");
  const [suggestion, setSuggestion] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const generationRequest = useRef<AbortController | null>(null);
  const isNew = post._id.startsWith("new-");
  const isDraft = post.status === "DRAFT";
  const links = [...new Set(media.split("\n").map((url) => url.trim()).filter(Boolean))];
  const accountName = credentials.find((item) => item.id === account)?.accountName;
  const dirty = content !== post.content || comment !== (post.comment ?? "") ||
    media !== initialMedia || video !== (post.videoUrl ?? "") || account !== (post.threadsAccountId ?? "") ||
    topicTags.join(",") !== initialTopics.join(",");

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  useEffect(() => () => generationRequest.current?.abort(), []);

  function close() {
    if (!saving && (!dirty || window.confirm("Discard unsaved changes to this draft?"))) onClose();
  }

  async function generate() {
    if (generationRequest.current || brief.trim().length < 10) return;
    const controller = new AbortController();
    generationRequest.current = controller;
    setGenerating(true);
    setGenerationError("");
    setSuggestion("");
    try {
      const result = await contentApi.generateSuggestion(brief.trim(), language, controller.signal);
      if (!controller.signal.aborted) setSuggestion(result.text);
    } catch (error) {
      if (!controller.signal.aborted) {
        setGenerationError(getApiErrorMessage(error, "Could not generate a suggestion."));
      }
    } finally {
      generationRequest.current = null;
      if (!controller.signal.aborted) setGenerating(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (conflict) return;
    const text = content.trim();
    if (!text) {
      setError("Enter post content.");
      document.getElementById(`${id}-content`)?.focus();
      return;
    }
    if (isDraft && !credentials.some((item) => item.id === account && item.status === "ACTIVE")) {
      setError("Choose an active Threads account.");
      document.getElementById(`${id}-account`)?.focus();
      return;
    }
    const invalidLink = links.find((url) => !validateLink(url).valid);
    if (invalidLink || (video.trim() && !validateLink(video.trim()).valid)) {
      setError("Use a valid HTTP or HTTPS URL for each media item.");
      document.getElementById(`${id}-${invalidLink ? "images" : "video"}`)?.focus();
      return;
    }

    setSaving(true);
    setError("");
    const postType = video.trim() ? PostType.VIDEO
      : links.length > 1 ? PostType.CAROUSEL
      : links.length === 1 ? PostType.IMAGE
      : PostType.TEXT;
    try {
      await onSave({
        content: text,
        topic: topicTags.join(", "),
        comment: comment.trim(),
        imageUrls: links,
        videoUrl: video.trim(),
        postType,
        ...(isDraft && { threadsAccountId: account }),
      });
    } catch (err) {
      setError(getApiErrorMessage(err, "Could not save the post."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={isNew ? "New Post" : "Edit Post"}
      description="Write your Threads post and review how its content and first comment will appear."
      onClose={close}
      className="max-w-4xl"
      busy={saving}
    >
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="space-y-3">
            <label className="block text-sm font-medium">
              Post content
              <textarea id={`${id}-content`} name="content" rows={5} value={content}
                maxLength={500} aria-describedby={`${id}-content-count`}
                className={fieldClass} onChange={(event) => setContent(event.target.value)} />
              <span id={`${id}-content-count`} className="block text-right text-xs text-muted-foreground">{content.length}/500 characters</span>
            </label>
            {isDraft && <details className="space-y-3 rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">Generate a suggestion</summary>
              <label className="block text-sm font-medium">
                Brief
                <textarea name="brief" rows={3} maxLength={2000} value={brief} className={fieldClass}
                  aria-describedby={`${id}-brief-help`} onChange={(event) => setBrief(event.target.value)} />
                <span id={`${id}-brief-help`} className="block text-xs font-normal text-muted-foreground">
                  Describe your post in 10 to 2,000 characters. The brief is sent to your content provider.
                </span>
              </label>
              <label className="block text-sm font-medium">
                Suggestion language
                <select name="language" value={language} className={fieldClass}
                  onChange={(event) => setLanguage(event.target.value)}>
                  <option value="vi">Vietnamese</option>
                  <option value="en">English</option>
                </select>
              </label>
              <Button type="button" variant="outline" size="sm" onClick={generate}
                disabled={generating || saving || brief.trim().length < 10}>
                Generate Suggestion
              </Button>
              <div role="status" className="text-sm" aria-atomic="true">
                {generating && <p>Generating a suggestion…</p>}
                {suggestion && <p className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3">{suggestion}</p>}
              </div>
              {generationError && <p role="alert" className="text-sm text-red-800">{generationError}</p>}
              {suggestion && <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => {
                setContent(suggestion);
                setSuggestion("");
                document.getElementById(`${id}-content`)?.focus();
              }}>Use Suggestion</Button>}
            </details>}
            <label className="block text-sm font-medium">
              First comment
              <textarea name="comment" rows={2} maxLength={300} value={comment}
                className={fieldClass} onChange={(event) => setComment(event.target.value)} />
              <span className="block text-xs font-normal text-muted-foreground">
                This comment is public. It posts after the main post.
              </span>
            </label>
            {isDraft && (
              <label className="block text-sm font-medium">
                Threads account
                <select id={`${id}-account`} name="account" value={account} className={fieldClass}
                  onChange={(event) => setAccount(event.target.value)}>
                  <option value="">Choose an account</option>
                  {credentials.map(({ id, accountName, status }) => (
                    <option key={id} value={id} disabled={status !== "ACTIVE"}>
                      {accountName}{status === "ACTIVE" ? "" : ` (${status.toLowerCase()})`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div>
              <label className="text-sm font-medium" htmlFor={`${id}-topics`}>Topics</label>
              <TagInput inputId={`${id}-topics`} tags={topicTags} onTagsChange={setTopicTags} maxTags={5} />
            </div>
            <details className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">Media links{links.length || video ? ` (${links.length + Number(Boolean(video))})` : ""}</summary>
              <label className="mt-3 block text-sm font-medium">Image URLs
                <textarea id={`${id}-images`} name="imageUrls" rows={3} value={media}
                  className={fieldClass} onChange={(event) => setMedia(event.target.value)} />
                <span className="block text-xs font-normal text-muted-foreground">One URL per line.</span>
              </label>
              <label className="mt-2 block text-sm font-medium">Video URL
                <input id={`${id}-video`} name="videoUrl" type="url" value={video}
                  className={fieldClass} onChange={(event) => setVideo(event.target.value)} />
              </label>
            </details>
          </div>
          <section aria-label="Post preview" className="space-y-3 self-start rounded-lg border bg-muted/30 p-4 text-sm">
            <h3 className="font-medium">Preview</h3>
            <p className="text-muted-foreground">{accountName ?? "Choose a Threads account"}</p>
            <p className="whitespace-pre-wrap break-words">{content.trim() || "Your post will appear here."}</p>
            {(links.length > 0 || video.trim()) && (
              <p className="text-muted-foreground">{links.length} image links{video.trim() ? " · 1 video" : ""}</p>
            )}
            {comment.trim() && <div className="border-t pt-2">
              <p className="text-xs font-medium text-muted-foreground">First comment</p>
              <p className="whitespace-pre-wrap break-words">{comment}</p>
            </div>}
          </section>
        </div>
        {conflict && !saving && <div role="alert" className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p>{conflict.message}</p>
          {conflict.latest !== undefined && <p className="whitespace-pre-wrap break-words border-l-2 border-amber-400 pl-3">{conflict.latest}</p>}
          <div className="flex flex-wrap gap-2">
            {conflict.choices.map(({ label, choose }) =>
              <Button key={label} type="button" size="sm" variant="outline" onClick={() => { setError(""); choose(); }}>{label}</Button>)}
          </div>
        </div>}
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button type="button" variant="outline" onClick={close} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving || !!conflict}>{saving ? "Saving…" : isNew ? "Save Draft" : "Save Changes"}</Button>
        </div>
      </form>
    </Modal>
  );
}
