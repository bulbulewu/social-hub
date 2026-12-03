// Current web app URL, for display only (Settings → Custom domain help).
//
// The URL comes from VITE_APP_URL when the deployment sets it, otherwise
// it falls back to the production Vercel URL. This is NOT a domain
// connector: the app performs no DNS change and no domain purchase — a
// custom domain is a Vercel deployment setting, see docs/CUSTOM_DOMAIN.md.
import { WEB_APP_URL } from "./platformConnect";

/** Default production URL (Vercel) — used when VITE_APP_URL is unset. */
export const DEFAULT_APP_URL = WEB_APP_URL;

/** Public link to the custom-domain guide in the repo. */
export const CUSTOM_DOMAIN_DOCS_URL =
  "https://github.com/bulbulewu/social-hub/blob/main/docs/CUSTOM_DOMAIN.md";

/** Resolve the app URL from a VITE_APP_URL value; blank values fall back. */
export function resolveAppUrl(viteAppUrl: string | undefined): string {
  const trimmed = viteAppUrl?.trim();
  return trimmed ? trimmed : DEFAULT_APP_URL;
}

/** Current app URL: VITE_APP_URL when set, otherwise the default. */
export function getAppUrl(
  env: Record<string, string | undefined> = import.meta.env as Record<
    string,
    string | undefined
  >,
): string {
  return resolveAppUrl(env.VITE_APP_URL);
}
