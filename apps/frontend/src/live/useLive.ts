import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { WorkspaceStream, type Reader } from "./WorkspaceStream";

export const LiveContext = createContext<WorkspaceStream | undefined>(undefined);

function useStream() {
  const stream = useContext(LiveContext);
  if (!stream) throw new Error("Live data needs a LiveProvider");
  return stream;
}

export function useLiveState() {
  const stream = useStream();
  return { ...useSyncExternalStore(stream.subscribe, stream.getState), refresh: stream.refresh };
}

// Call this before useLiveResource. Null keeps the stream closed until the account is known.
export function useLiveScope(accountId: string | undefined | null) {
  const stream = useStream();
  useEffect(() => { stream.setScope(accountId); }, [stream, accountId]);
}

// Reads once, then again after each relevant change. A new `load` function starts a new read.
export function useLiveResource(resources: Reader["resources"], load: Reader["load"], options: Pick<Reader, "postId" | "loaded"> = {}) {
  const stream = useStream();
  const { postId, loaded } = options;
  useEffect(() => stream.register({ resources, load, postId, loaded }), [stream, resources, load, postId, loaded]);
}
