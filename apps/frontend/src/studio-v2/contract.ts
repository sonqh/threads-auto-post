import type { Post } from "../types.ts";

import type { Folder } from "../../../../shared/desk";
export type { Folder };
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
