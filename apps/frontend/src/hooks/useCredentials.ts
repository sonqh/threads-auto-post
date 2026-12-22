import type { ThreadsAccount } from "../context/AccountContext";
import { useAccountContext } from "./useAccountContext";

export type StoredCredential = ThreadsAccount;

// The account context owns the only copy of this list and keeps it current.
export const useCredentials = () => {
  const { accounts, loading, isInitialized, error, fetchAccounts } = useAccountContext();
  return {
    credentials: accounts,
    loading: loading || !isInitialized,
    error,
    fetchCredentials: fetchAccounts,
  };
};
