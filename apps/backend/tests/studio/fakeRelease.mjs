// Loaded before a real worker process in the cutover rehearsal. It replaces the Threads adapter
// in any release and blocks every external request.
import https from "node:https";
import { registerHooks, syncBuiltinESMExports } from "node:module";

https.request = https.get = () => { throw new Error("The rehearsal allows no external request"); };
syncBuiltinESMExports();

const fake = `
import mongoose from "mongoose";
export class ThreadsAdapter {
  splitComment(text) { return [text]; }
  async createPostContainer(snapshot) { return snapshot.content; }
  async createReplyContainer(postId, text) { return "reply " + text; }
  async waitForContainerStatus() { return "FINISHED"; }
  async checkContainerStatus() { return { status: "FINISHED" }; }
  async sendContainerOnce(container) {
    await mongoose.connection.collection("sends").insertOne({ container, release: process.env.RELEASE, at: new Date() });
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.SEND_MS) || 0));
    return "threads " + container;
  }
}`;
registerHooks({
  resolve(specifier, context, next) {
    // The query keeps the URL inside the backend, so that "mongoose" resolves to the same copy.
    return specifier.endsWith("/adapters/ThreadsAdapter.js")
      ? { url: new URL("./fakeAdapter.mjs", import.meta.url).href, format: "module", shortCircuit: true }
      : next(specifier, context);
  },
  load(url, context, next) {
    return url.endsWith("/fakeAdapter.mjs") ? { format: "module", source: fake, shortCircuit: true } : next(url, context);
  },
});
