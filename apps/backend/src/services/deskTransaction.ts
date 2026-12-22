import { AsyncLocalStorage } from "node:async_hooks";
import mongoose from "mongoose";
import { log } from "../config/logger.js";

// REQ-DESK-002. Each transaction retry owns a fresh list of external effects.
mongoose.set("transactionAsyncLocalStorage", true);
type Effect = () => Promise<void>;
const pending = new AsyncLocalStorage<Effect[]>();

export async function afterDeskCommit(effect: Effect) {
  const effects = pending.getStore();
  if (effects) effects.push(effect);
  else await effect();
}

export async function deskTransaction<T>(work: () => Promise<T>): Promise<T> {
  const committed = await mongoose.connection.transaction(async () => {
    const effects: Effect[] = [];
    const result = await pending.run(effects, work);
    return { effects, result };
  }, { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
  for (const effect of committed.effects) {
    try { await effect(); }
    catch { log.warn("Desk action committed. Queue notification deferred to recovery."); }
  }
  return committed.result;
}
