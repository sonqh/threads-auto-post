import type { mongo } from "mongoose";

// REQ-WAKE-004
export async function requireEventSource(db: Pick<mongo.Db, "command">) {
  const hello = await db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") {
    throw new Error("MongoDB must run as a replica set, because delivery depends on change streams. Start mongod with --replSet and run rs.initiate().");
  }
  if (!hello.isWritablePrimary) throw new Error("MongoDB has no writable primary yet. Check the replica set.");
}
