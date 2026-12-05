// AI hook — Phase 5. Loads the user's own Gemini key (encrypted,
// localStorage only) and hands components a GeminiClient. With no key
// the client is in demo mode: AI features show demo-labelled text and
// the rest of the app keeps working.
import { useCallback, useEffect, useState } from "react";
import { browserKeyStore, GeminiClient, GeminiError } from "@social-hub/ai";
import { geminiUsageRecorder, setUsageWorkspaceId, usageStorage } from "./usage";
import { useAuth } from "./auth";

// Phase 11 usage counting: every successful live Gemini call the
// client makes is recorded once, locally (see lib/usage.ts). Demo
// answers and failed calls never report. The recorder reads the
// current workspace id at call time (set by useAi below), so calls
// are counted per workspace — switching workspaces never mixes the
// counts.
const recordGeminiCall = geminiUsageRecorder(usageStorage());

const store = browserKeyStore();

export interface AiState {
  client: GeminiClient;
  hasKey: boolean;
  loading: boolean;
  saveKey: (key: string) => Promise<void>;
  clearKey: () => Promise<void>;
  testConnection: () => Promise<{ ok: boolean; error?: GeminiError }>;
}

export function useAi(): AiState {
  const { currentWorkspace } = useAuth();
  const [client, setClient] = useState<GeminiClient>(() => new GeminiClient({ onAiCall: recordGeminiCall }));
  const [hasKey, setHasKey] = useState(false);
  const [loading, setLoading] = useState(true);

  // Keep AI usage recording pointed at the current workspace.
  useEffect(() => {
    setUsageWorkspaceId(currentWorkspace?.id ?? null);
  }, [currentWorkspace]);

  useEffect(() => {
    let alive = true;
    void store.getKey().then((key) => {
      if (!alive) return;
      setClient(new GeminiClient({ apiKey: key, onAiCall: recordGeminiCall }));
      setHasKey(key !== null);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const saveKey = useCallback(async (key: string) => {
    await store.saveKey(key);
    const saved = await store.getKey();
    setClient(new GeminiClient({ apiKey: saved, onAiCall: recordGeminiCall }));
    setHasKey(saved !== null);
  }, []);

  const clearKey = useCallback(async () => {
    store.clearKey();
    setClient(new GeminiClient({ onAiCall: recordGeminiCall }));
    setHasKey(false);
  }, []);

  const testConnection = useCallback(async () => {
    const res = await client.testConnection();
    return { ok: res.ok, error: res.error };
  }, [client]);

  return { client, hasKey, loading, saveKey, clearKey, testConnection };
}

/** Map a GeminiError to a user-facing (already translated) message. */
export function aiErrorMessage(
  e: unknown,
  strings: { quotaError: string; quotaDaily: string; authError: string; serverError: string; networkError: string; genericError: string },
): string {
  if (e instanceof GeminiError) {
    if (e.kind === "quota") return e.dailyQuota ? strings.quotaDaily : strings.quotaError;
    if (e.kind === "auth") return strings.authError;
    if (e.kind === "server") return strings.serverError;
    if (e.kind === "network") return strings.networkError;
  }
  return strings.genericError;
}
