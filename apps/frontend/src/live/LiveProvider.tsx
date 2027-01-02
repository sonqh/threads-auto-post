import { useEffect, useState, type ReactNode } from "react";
import { LiveContext } from "./useLive";
import { WorkspaceStream } from "./WorkspaceStream";

export function LiveProvider({ children }: { children: ReactNode }) {
  const [stream] = useState(() => new WorkspaceStream());
  useEffect(() => {
    stream.start();
    return () => stream.stop();
  }, [stream]);
  return <LiveContext.Provider value={stream}>{children}</LiveContext.Provider>;
}
