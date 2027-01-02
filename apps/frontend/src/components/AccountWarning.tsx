import { AlertCircle } from "lucide-react";
import { format } from "date-fns";
import type { ThreadsAccount } from "@/context/AccountContext";
import { useAccountContext } from "@/hooks";

// REQ-TOK-002
function problem({ status, lastError, expiresAt }: ThreadsAccount) {
  if (status === "EXPIRED") return "The token expired, so its posts fail. Paste a new token.";
  if (!lastError) return "";
  return `The token could not be renewed (${lastError}). ${expiresAt
    ? `Posting works until ${format(new Date(expiresAt), "d MMM yyyy, HH:mm")}. ` : ""}The worker tries again within a day. Paste a new token if this continues.`;
}

export function AccountWarning({ onOpenAccounts }: { onOpenAccounts?: () => void }) {
  const { accounts } = useAccountContext();
  const affected = accounts.flatMap((account) => {
    const text = problem(account);
    return text ? [{ id: account.id, name: account.accountName, text }] : [];
  });
  if (!affected.length) return null;
  return <section aria-label="Account problems" className="mb-5 flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
    <div className="min-w-0 space-y-1">
      {affected.map(({ id, name, text }) => <p key={id} className="break-words"><strong>{name}:</strong> {text}</p>)}
      {onOpenAccounts && <button onClick={onOpenAccounts} className="font-medium underline">Open Accounts</button>}
    </div>
  </section>;
}
