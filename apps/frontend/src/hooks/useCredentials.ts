import { useState, useEffect, useCallback } from "react";
import { api } from "../lib/api";

export interface StoredCredential {
  id: string;
  accountName: string;
  threadsUserId: string;
  threadsUserName?: string;
  isDefault: boolean;
  status: string;
  createdAt: string;
}

export const useCredentials = () => {
  const [credentials, setCredentials] = useState<StoredCredential[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCredentials = useCallback(() => {
    return api
      .get("/credentials")
      .then(({ data }) => setCredentials(data))
      .catch((err: unknown) => {
        const message =
          err instanceof Error ? err.message : "Failed to fetch credentials";
        setError(message);
        console.error("Error fetching credentials:", err);
      })
      .finally(() => setLoading(false));
  }, []);

  const fetchCredentials = useCallback(() => {
    setLoading(true);
    setError(null);
    return loadCredentials();
  }, [loadCredentials]);

  useEffect(() => {
    loadCredentials();
  }, [loadCredentials]);

  return {
    credentials,
    loading,
    error,
    fetchCredentials,
  };
};
