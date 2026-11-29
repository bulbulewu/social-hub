// Analytics rows for the web app — Phase 5.
// Demo mode (no Supabase project, no live platform metrics yet): the
// deterministic demo rows from @social-hub/ai, clearly labelled demo
// in the UI. When live metrics exist (Phase 9), this is where they
// replace the demo rows.
import { demoAnalyticsRows, type AnalyticsRow } from "@social-hub/ai";

export function getAnalyticsRows(): AnalyticsRow[] {
  return demoAnalyticsRows();
}
