// Supabase client — with an honest demo fallback.
//
// HONESTY: there is NO Supabase project and NO credentials yet. Never invent
// a URL or key here. The client is created ONLY when the user supplies their
// own VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY in .env (see .env.example).
// Otherwise `supabase` is null, `isSupabaseConfigured` is false, and the app
// runs a local demo session (localStorage) with a visible demo banner.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

function looksLikePlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const v = value.trim();
  if (v.length === 0) return true;
  // Common placeholder shapes — never treat these as real credentials.
  return (
    v.includes("your-") ||
    v.includes("example") ||
    v.includes("placeholder") ||
    v === "YOUR_SUPABASE_URL" ||
    v === "YOUR_SUPABASE_ANON_KEY"
  );
}

export const isSupabaseConfigured: boolean =
  !looksLikePlaceholder(url) &&
  !looksLikePlaceholder(anonKey) &&
  (url ?? "").startsWith("https://");

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anonKey as string)
  : null;

/** "demo" until the user adds their own Supabase keys; "live" after that. */
export type AppMode = "demo" | "live";
export const appMode: AppMode = isSupabaseConfigured ? "live" : "demo";
