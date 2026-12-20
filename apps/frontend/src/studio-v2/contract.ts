import type { Post } from "../types.ts";

export type Folder = "ALL" | "ATTENTION" | "PUBLISHING" | "DRAFT" | "SCHEDULED" | "PUBLISHED";
export type Command = "publish" | "retry" | "reply";
export type Entry = Post & {
  publishedAt?: string;
  command?: Command;
  running: boolean;
  review: boolean;
};
export interface DeskPage {
  items: Entry[];
  counts: Record<Folder, number>;
  total: number;
  offset: number;
  limit: number;
  upcoming: Entry[];
  pending: boolean;
}
