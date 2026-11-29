import ExcelJS from "exceljs";
import { Post, PostType, PostStatus, type IPost } from "../models/Post.js";

interface ImportResult {
  success: boolean;
  imported: number;
  errors: number;
  posts: IPost[];
  errorDetails: Array<{ row: number; error: string }>;
}

interface ImportRow {
  row: number;
  content: string;
  postType?: PostType;
  imageUrls: string[];
  videoUrl?: string;
  topic?: string;
  comment?: string;
  excelId?: string;
  skipAI?: boolean;
  error?: string;
}

type Match = Pick<IPost, "_id" | "content" | "comment" | "topic" | "imageUrls" | "videoUrl">;
type DuplicateKind = "EXACT" | "CONTENT_ONLY";

const IMAGE_COLUMNS = Array.from({ length: 10 }, (_, i) => `link ảnh ${i + 1}`);
const REQUIRED_HEADERS = ["nội dung bài post", "loại bài viết"];

export class ExcelService {
  /**
   * Normalize header: lowercase, trim, single spaces
   */
  private normalizeHeader(h: string | null): string {
    return (h || "").toString().trim().toLowerCase().replace(/\s+/g, " ");
  }

  /**
   * Extract actual cell value from ExcelJS (handles formulas, hyperlinks, rich text)
   * ALWAYS returns string | null, never an object
   */
  private extractCellValue(cellValue: unknown): string | null {
    if (cellValue == null || cellValue === "") return null;

    // Handle string/number primitives first (most common case)
    if (typeof cellValue === "string") {
      return cellValue.trim() || null;
    }
    if (typeof cellValue === "number") {
      return String(cellValue).trim() || null;
    }
    if (typeof cellValue === "boolean") {
      return cellValue ? "true" : "false";
    }

    // Only process objects from here on
    if (typeof cellValue !== "object") {
      return null;
    }

    if (Array.isArray(cellValue)) return cellValue.map((item) => this.extractCellValue(item)).join("").trim() || null;
    const cell = cellValue as Record<string, unknown>;

    // Handle formula objects from ExcelJS
    if (cell.formula) {
      if (cell.result !== undefined && cell.result !== null) {
        return this.extractCellValue(cell.result);
      }
      return null;
    }

    // Handle rich text objects - recursively extract all text
    if (cell.richText && Array.isArray(cell.richText)) {
      const textParts: string[] = [];
      for (const item of cell.richText) {
        if (typeof item === "string") {
          textParts.push(item);
        } else if (typeof item === "object" && item !== null && "text" in item && item.text) {
          textParts.push(String(item.text));
        }
      }
      const combined = textParts.join("").trim();
      return combined || null;
    }

    // Handle objects with a text property that might itself be an object with richText
    // This must be checked BEFORE hyperlink handling
    if (cell.text) {
      if (typeof cell.text === "string") {
        return cell.text.trim() || null;
      } else if (typeof cell.text === "object" && "richText" in cell.text) {
        // Recursive call to handle nested richText structure
        return this.extractCellValue(cell.text);
      }
    }

    // Handle hyperlink objects (checked after text because text might contain richText)
    if (cell.hyperlink) {
      return String(cell.hyperlink).trim() || null;
    }

    // For any other unhandled object type, return null
    // This prevents [object Object] from appearing in the output
    return null;
  }

  /**
   * Map user-friendly post type names to PostType enum
   */
  private mapPostType(typeRaw: string): PostType | null {
    const normalized = String(typeRaw).toUpperCase().trim();

    if (Object.values(PostType).includes(normalized as PostType)) {
      return normalized as PostType;
    }

    const typeMap: Record<string, PostType> = {
      "MULTIPLE PHOTOS": PostType.CAROUSEL,
      "MULTI PHOTO": PostType.CAROUSEL,
      PHOTOS: PostType.IMAGE,
      PHOTO: PostType.IMAGE,
      "SINGLE PHOTO": PostType.IMAGE,
      "SINGLE IMAGE": PostType.IMAGE,
      MOVIES: PostType.VIDEO,
      MOVIE: PostType.VIDEO,
      REELS: PostType.VIDEO,
      REEL: PostType.VIDEO,
      STATUS: PostType.TEXT,
    };

    return typeMap[normalized] || null;
  }

  /**
   * Parse comma/semicolon/pipe/newline separated links
   */
  private parseMergeLinks(value: string | null): string[] {
    if (!value) return [];
    return value
      .split(/[,;\n\|]+/)
      .map((s) => s.trim())
      .filter((s) => s);
  }

  /**
   * Sanitize URLs (add https if missing)
   */
  private sanitizeUrl(url: string | null): string {
    if (!url) return "";
    const trimmed = url.trim();
    if (!trimmed) return "";
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
      return `https://${trimmed}`;
    }
    return trimmed;
  }

  /**
   * Validate post for Threads publishing
   */
  private validatePostForThreads(
    postType: string,
    content: string,
    imageUrls: string[]
  ): { valid: boolean; error?: string } {
    if (!content || content.trim().length === 0) {
      return { valid: false, error: "Content is required" };
    }

    if (postType === PostType.TEXT) {
      return { valid: true };
    }

    if (
      postType === PostType.IMAGE ||
      postType === PostType.CAROUSEL ||
      postType === PostType.VIDEO
    ) {
      if (!imageUrls || imageUrls.length === 0) {
        return {
          valid: false,
          error: `${postType} posts require at least one image/video URL`,
        };
      }
    }

    return { valid: true };
  }

  // REQ-UX-003
  private async readRows(fileBuffer: Buffer): Promise<ImportRow[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(new Uint8Array(fileBuffer).buffer);
    const worksheet = workbook.getWorksheet("Danh Sách Bài Post") ??
      workbook.getWorksheet("Danh Sách Bài Post Decor") ??
      workbook.getWorksheet("museinrose102 Bài Post Thời tra");
    if (!worksheet) throw new Error('Worksheet "Danh Sách Bài Post" was not found.');

    const headers: Record<number, string> = {};
    worksheet.getRow(1).eachCell((cell, column) => {
      headers[column] = this.normalizeHeader(this.extractCellValue(cell.value));
    });
    const missing = REQUIRED_HEADERS.filter((header) => !Object.values(headers).includes(header));
    if (missing.length) throw new Error(`Missing required columns: ${missing.join(", ")}`);

    const rows: ImportRow[] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;

      const values: Record<string, string | null> = {};
      row.eachCell((cell, column) => {
        if (headers[column]) values[headers[column]] = this.extractCellValue(cell.value);
      });

      const type = values["loại bài viết"] ?? "";
      const postType = this.mapPostType(type);
      const content = values["nội dung bài post"] ?? "";
      const videoUrl = this.sanitizeUrl(values["link video"] ?? null) || undefined;
      const imageUrls = [...new Set([
        ...IMAGE_COLUMNS.map((name) => this.sanitizeUrl(values[name] ?? null)),
        ...this.parseMergeLinks(values["gộp link"] ?? null).map((url) => this.sanitizeUrl(url)),
        videoUrl ?? "",
      ].filter(Boolean))];
      const validation = postType ? this.validatePostForThreads(postType, content, imageUrls) : undefined;
      rows.push({
        row: rowNumber,
        content,
        postType: postType ?? undefined,
        imageUrls,
        videoUrl,
        topic: values["chủ đề"] ?? undefined,
        comment: values.comment ?? undefined,
        excelId: values.id ?? undefined,
        skipAI: values["skip ai"]?.toLowerCase() === "true" || Number(values["skip ai"]) === 1,
        error: postType ? validation?.error : `Choose a valid post type. Found ${type || "an empty cell"}.`,
      });
    });
    return rows;
  }

  async importExcel(fileBuffer: Buffer, selectedRows?: readonly number[]): Promise<ImportResult> {
    const rows = await this.readRows(fileBuffer);
    const selection = selectedRows ? new Set(selectedRows) : undefined;
    const availableRows = new Set(rows.map(({ row }) => row));
    if (selection && [...selection].some((selected) => !availableRows.has(selected))) {
      throw new Error("Review the workbook again before importing.");
    }
    const candidates = rows.filter(({ row }) => !selection || selection.has(row));
    const posts: IPost[] = [];
    const errorDetails: ImportResult["errorDetails"] = [];
    for (let start = 0; start < candidates.length; start += 100) {
      const batch = candidates.slice(start, start + 100);
      const results = await Promise.allSettled(batch.map(({ error, row: _row, ...draft }) => {
        if (error) return Promise.reject(new Error(error));
        return Post.create({ ...draft, status: PostStatus.DRAFT });
      }));
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          posts.push(result.value);
        } else {
          const error: unknown = result.reason;
          errorDetails.push({
            row: batch[index].row,
            error: error instanceof Error ? error.message : "Row could not be saved",
          });
        }
      });
    }

    return { success: true, imported: posts.length, errors: errorDetails.length, posts, errorDetails };
  }

  async checkDuplicates(fileBuffer: Buffer) {
    const rows = await this.readRows(fileBuffer);
    const existingPosts = await Post.find().select("_id content comment topic imageUrls videoUrl").lean<Match[]>();
    const byContent = new Map<string, Match[]>();
    const normalize = (value: string | undefined) => (value ?? "").trim().toLowerCase();
    const signature = (post: Pick<ImportRow, "comment" | "topic" | "imageUrls" | "videoUrl">) =>
      JSON.stringify([normalize(post.comment), normalize(post.topic), [...new Set([
        ...(post.imageUrls ?? []),
        post.videoUrl ?? "",
      ].filter(Boolean))].sort()]);
    for (const post of existingPosts) {
      const key = normalize(post.content);
      const entries = byContent.get(key) ?? [];
      entries.push(post);
      byContent.set(key, entries);
    }

    const duplicateRows = new Map<number, DuplicateKind>();
    const seen = new Set<string>();
    const duplicates = rows.flatMap((row) => {
      if (row.error) return [];
      const key = normalize(row.content);
      const rowSignature = signature(row);
      const matches = byContent.get(key) ?? [];
      const exact = matches.filter((post) => signature(post) === rowSignature);
      const inlineKey = JSON.stringify([key, rowSignature]);
      const isRepeated = seen.has(inlineKey);
      seen.add(inlineKey);
      const duplicateType = exact.length || isRepeated ? "EXACT" : matches.length ? "CONTENT_ONLY" : undefined;
      if (!duplicateType) return [];
      duplicateRows.set(row.row, duplicateType);
      return [{
        rowIndex: row.row - 1,
        content: row.content,
        description: row.comment,
        topic: row.topic,
        imageUrls: row.imageUrls,
        duplicateType,
        matches: exact.length ? exact : matches,
      }];
    });

    return {
      success: true,
      duplicates,
      totalRows: rows.length,
      rows: rows.map(({ row, content, postType, error }) => ({
        row, content, postType, error, duplicateType: duplicateRows.get(row),
      })),
    };
  }
}
