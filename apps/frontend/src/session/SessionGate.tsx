import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getApiErrorMessage } from "@/lib/api";
import { announce, isSignedIn, sessionEnded, sessionRestored, signIn } from "./session";

// REQ-ACC-002. The page stays mounted below the dialog, so unsaved text survives a new sign-in.
export function SessionGate({ children }: { children: ReactNode }) {
  const [started, setStarted] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let current = true;
    const ended = () => setAsking(true);
    window.addEventListener(sessionEnded, ended);
    void isSignedIn().then((signedIn) => {
      if (!current) return;
      if (signedIn) setStarted(true);
      else setAsking(true);
    });
    return () => { current = false; window.removeEventListener(sessionEnded, ended); };
  }, []);

  return <>
    {started && children}
    {asking && <SignInDialog again={started} onSignedIn={() => {
      setAsking(false);
      setStarted(true);
      announce(sessionRestored);
    }} />}
  </>;
}

function SignInDialog({ again, onSignedIn }: { again: boolean; onSignedIn: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // An editor below also listens for outside clicks, focus and Escape. Those must not close it.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const keep = (event: Event) => event.stopPropagation();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const events = ["pointerdown", "focusin"];
    for (const name of events) element.addEventListener(name, keep);
    window.addEventListener("keydown", escape, true);
    element.showModal();
    return () => {
      for (const name of events) element.removeEventListener(name, keep);
      window.removeEventListener("keydown", escape, true);
      element.close();
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(password);
      onSignedIn();
    } catch (failure: unknown) {
      setError(getApiErrorMessage(failure, "Could not sign in."));
      setBusy(false);
    }
  };

  // An open editor hides the app root from assistive technology, so the dialog sits beside it.
  return createPortal(<dialog ref={dialog} aria-labelledby="sign-in-title" onCancel={(event) => event.preventDefault()}
    className="pointer-events-auto m-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg border bg-background p-6 text-foreground shadow-lg backdrop:bg-black/60">
    <form onSubmit={submit} className="space-y-4">
      <div>
        <h1 id="sign-in-title" className="text-lg font-semibold">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          {again ? "Your session ended. Sign in to continue where you left off." : "Enter the operator password to open Threads Post Scheduler."}
        </p>
      </div>
      <div className="space-y-2">
        <label htmlFor="operator-password" className="text-sm font-medium">Password</label>
        <Input id="operator-password" type="password" autoComplete="current-password" autoFocus required
          value={password} onChange={(event) => setPassword(event.target.value)}
          aria-invalid={Boolean(error)} aria-describedby={error ? "sign-in-error" : undefined} />
        {error && <p id="sign-in-error" role="alert" className="text-sm text-red-700">{error}</p>}
      </div>
      <Button type="submit" disabled={busy} className="w-full">{busy ? "Signing in…" : "Sign in"}</Button>
    </form>
  </dialog>, document.body);
}
