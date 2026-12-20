import type { mongo } from "mongoose";

// REQ-WAKE-004
export async function requireEventSource(db: Pick<mongo.Db, "command">) {
  const hello = await db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error("Studio requires a MongoDB replica set or sharded cluster for change streams");
  }
  if (!hello.isWritablePrimary) throw new Error("Studio requires a writable primary");
}
