// Auth reuse — Phase 4, Prompt 4.4.
//
// The extension reuses the web session via the Supabase client: the same
// VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY the web app uses. When no
// keys are configured (the current state — no Supabase project exists),
// the client is null and the extension runs in demo mode: drafts are
// stored locally only and nothing is synced. Never invent keys here.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

function looksLikePlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const v = value.trim();
  return (
    v.length === 0 ||
    v.includes("your-") ||
    v.includes("example") ||
    v.includes("placeholder")
  );
}

const env = (
  import.meta as unknown as { env?: Record<string, string | undefined> }
).env;
const url = env?.VITE_SUPABASE_URL;
const anonKey = env?.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured: boolean =
  !looksLikePlaceholder(url) &&
  !looksLikePlaceholder(anonKey) &&
  (url ?? "").startsWith("https://");

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anonKey as string)
  : null;

/** "demo" until the user adds their own Supabase keys; "live" after that. */
export const appMode = isSupabaseConfigured ? ("live" as const) : ("demo" as const);
