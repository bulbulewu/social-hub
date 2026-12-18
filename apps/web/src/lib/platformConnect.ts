// Web-side connect helpers for the 11 Phase 10 platforms + X +
// TikTok + Blogger + LinkedIn (Telegram, Bluesky, Tumblr, Pinterest,
// Mastodon, VK, Vimeo, Google Business, Threads, WooCommerce, X,
// TikTok, Blogger, LinkedIn). Mirrors lib/youtubeConnect.ts.
//
// Two connect shapes exist, exactly like the adapters:
// - OAuth platforms (tumblr, pinterest, vk, vimeo, google_business,
//   threads, x, tiktok, blogger, linkedin): the client ID is PUBLIC — it appears
//   in the authorize URL — so it ships as a VITE_ env var. The client
//   SECRET never leaves the scheduler Worker; the authorization
//   code is exchanged there and the token is stored server-side only.
//   Blogger reuses the shared Google OAuth client (VITE_YOUTUBE_
//   CLIENT_ID) — no separate Blogger client id exists.
// - Token platforms (telegram, bluesky, mastodon, woocommerce, and
//   vimeo via a personal access token): the user types the credential
//   in Settings; it is POSTed straight to the Worker over HTTPS and
//   is NEVER stored in the browser (no localStorage, no .env).
//
// X and TikTok are OAuth with PKCE: the web app generates the
// code_verifier at authorize time (generatePkcePair, below), stores
// it in sessionStorage until the callback, and the callback page
// hands it to the Worker with the code (field `codeVerifier`). X
// requires PKCE even for confidential clients; TikTok's Login Kit
// requires it for the web app. The verifier never leaves the
// browser except in that one POST to our own Worker.
//
// Reddit is deliberately absent: Reddit stopped accepting new public
// Data API requests on 31 Oct 2026, so no new app can get a key and
// no connect flow is built for it.
import {
  BloggerSocialProvider,
  GoogleBusinessProvider,
  LinkedInProvider,
  PinterestProvider,
  ThreadsProvider,
  TikTokProvider,
  TumblrProvider,
  VimeoProvider,
  VkProvider,
  XProvider,
} from "@social-hub/providers";
import type { PlatformId } from "@social-hub/providers";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";

/** Production web app origin — must match the redirect URIs
 *  registered on each platform's OAuth app (same pattern as
 *  YOUTUBE_CALLBACK_URL in lib/youtubeConnect.ts). */
export const WEB_APP_URL = "https://social-hub-murex-psi.vercel.app";

/** Platforms with an OAuth authorize flow (authorize URL + callback). */
export const OAUTH_PLATFORMS = [
  "tumblr",
  "pinterest",
  "vk",
  "vimeo",
  "google_business",
  "threads",
  "x",
  "tiktok",
  "blogger",
  "linkedin",
] as const;
export type OAuthPlatformId = (typeof OAUTH_PLATFORMS)[number];

/** Platforms with a typed-credential verify flow (no OAuth). Vimeo
 *  appears in both lists: OAuth is one path, a personal access token
 *  is the other. */
export const TOKEN_PLATFORMS = [
  "telegram",
  "bluesky",
  "mastodon",
  "woocommerce",
  "vimeo",
] as const;
export type TokenPlatformId = (typeof TOKEN_PLATFORMS)[number];

/** All platforms this module covers (Reddit excluded — see above). */
export const CONNECT_PLATFORMS: PlatformId[] = [
  "telegram",
  "bluesky",
  "tumblr",
  "pinterest",
  "mastodon",
  "vk",
  "vimeo",
  "google_business",
  "threads",
  "woocommerce",
  "x",
  "tiktok",
  "blogger",
  "linkedin",
];

/** Public client-id env var per OAuth platform (VITE_ = public, safe
 *  to ship; the matching Worker secret keeps the plain name, e.g.
 *  TUMBLR_CLIENT_SECRET — never a VITE_ var). Blogger reuses the
 *  shared Google OAuth client (VITE_YOUTUBE_CLIENT_ID) — no separate
 *  Blogger client id exists. */
export const OAUTH_CLIENT_ID_ENV: Record<OAuthPlatformId, string> = {
  tumblr: "VITE_TUMBLR_CLIENT_ID",
  pinterest: "VITE_PINTEREST_CLIENT_ID",
  vk: "VITE_VK_CLIENT_ID",
  vimeo: "VITE_VIMEO_CLIENT_ID",
  google_business: "VITE_GOOGLE_BUSINESS_CLIENT_ID",
  threads: "VITE_THREADS_CLIENT_ID",
  x: "VITE_X_CLIENT_ID",
  tiktok: "VITE_TIKTOK_CLIENT_KEY",
  blogger: "VITE_YOUTUBE_CLIENT_ID",
  linkedin: "VITE_LINKEDIN_CLIENT_ID",
};

/** Redirect URI the platform sends the user back to after consent. */
export function platformCallbackUrl(platform: OAuthPlatformId): string {
  return `${WEB_APP_URL}/auth/${platform}/callback`;
}

/** Path the platform redirects back to (App.tsx routes on this). */
export function platformCallbackPath(platform: OAuthPlatformId): string {
  return `/auth/${platform}/callback`;
}

/** The user's own OAuth client id for the platform, or undefined
 *  when not configured. `env` is injectable so tests can pass a fake
 *  env without touching import.meta.env. */
export function platformClientId(
  platform: OAuthPlatformId,
  env: Record<string, string | undefined> = import.meta.env as Record<
    string,
    string | undefined
  >,
): string | undefined {
  const id = env[OAUTH_CLIENT_ID_ENV[platform]]?.trim();
  return id || undefined;
}

type OAuthProvider = {
  beginOAuth: (redirectUri: string, state?: string, codeChallenge?: string) => string | null;
};

function oauthProviderFor(
  platform: OAuthPlatformId,
  clientId: string,
): OAuthProvider {
  switch (platform) {
    case "tumblr":
      return new TumblrProvider({ credentials: { clientId }, demoMode: false });
    case "pinterest":
      return new PinterestProvider({ credentials: { clientId }, demoMode: false });
    case "vk":
      return new VkProvider({ credentials: { clientId }, demoMode: false });
    case "vimeo":
      return new VimeoProvider({ credentials: { clientId }, demoMode: false });
    case "google_business":
      return new GoogleBusinessProvider({ credentials: { clientId }, demoMode: false });
    case "threads":
      return new ThreadsProvider({ credentials: { clientId }, demoMode: false });
    case "x":
      return new XProvider({ credentials: { clientId }, demoMode: false });
    case "tiktok":
      return new TikTokProvider({ credentials: { clientId }, demoMode: false });
    case "linkedin":
      return new LinkedInProvider({ credentials: { clientId }, demoMode: false });
    case "blogger":
      // Blogger reuses the shared Google OAuth client — the client id
      // here is the YouTube client id (VITE_YOUTUBE_CLIENT_ID).
      return new BloggerSocialProvider({ credentials: { clientId }, demoMode: false });
  }
}

/** Authorize URL for the given workspace (the workspace id travels
 *  as ?state=, like the YouTube flow), or null when the client id is
 *  not configured (the UI then shows the setup steps). X and TikTok
 *  return null here — they need a real PKCE challenge, so Settings
 *  must use platformAuthorizeUrlAsync for them (see below). */
export function platformAuthorizeUrl(
  platform: OAuthPlatformId,
  workspaceId: string,
  env: Record<string, string | undefined> = import.meta.env as Record<
    string,
    string | undefined
  >,
): string | null {
  const clientId = platformClientId(platform, env);
  if (!clientId) return null;
  if (platform === "x" || platform === "tiktok") return null;
  return oauthProviderFor(platform, clientId).beginOAuth(
    platformCallbackUrl(platform),
    workspaceId,
  );
}

/** PKCE pair (RFC 7636): a 64-character verifier from the
 *  [A-Za-z0-9-._~] alphabet, and its base64url(SHA-256) S256
 *  challenge. X requires PKCE even for confidential clients;
 *  TikTok's Login Kit requires it for the web app. */
export interface PkcePair {
  verifier: string;
  challenge: string;
}

const PKCE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

export async function generatePkcePair(): Promise<PkcePair> {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.getRandomValues || !cryptoObj.subtle) {
    throw new Error("PKCE needs WebCrypto (crypto.getRandomValues + subtle) — unavailable here");
  }
  const random = new Uint8Array(64);
  cryptoObj.getRandomValues(random);
  const verifier = Array.from(random, (b) => PKCE_ALPHABET[b % PKCE_ALPHABET.length]).join("");
  const digest = await cryptoObj.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

/** Platforms that need the PKCE async authorize path (X, TikTok). */
export const PKCE_PLATFORMS = ["x", "tiktok"] as const;
export type PkcePlatformId = (typeof PKCE_PLATFORMS)[number];

/** sessionStorage key for a pending PKCE verifier, per platform
 *  and workspace. The verifier is single-use: the callback page
 *  takes it out (takePkceCodeVerifier) and it never reaches
 *  localStorage. */
export function pkceVerifierKey(platform: PkcePlatformId, workspaceId: string): string {
  return `social-hub:${platform}:pkce-verifier:${workspaceId}`;
}

/** sessionStorage key for the pending X PKCE verifier, per
 *  workspace. */
export function xPkceVerifierKey(workspaceId: string): string {
  return pkceVerifierKey("x", workspaceId);
}

/** sessionStorage key for the pending TikTok PKCE verifier, per
 *  workspace. */
export function tiktokPkceVerifierKey(workspaceId: string): string {
  return pkceVerifierKey("tiktok", workspaceId);
}

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Read + delete the stored PKCE verifier for a platform +
 *  workspace. Returns undefined when there is none (e.g. the
 *  connect flow was restarted) — the Worker then refuses the
 *  exchange with a clear "restart the connect flow" error instead
 *  of a cryptic platform error. */
export function takePkceCodeVerifier(
  platform: PkcePlatformId,
  workspaceId: string,
): string | undefined {
  const store = sessionStore();
  if (!store) return undefined;
  const key = pkceVerifierKey(platform, workspaceId);
  const verifier = store.getItem(key) ?? undefined;
  if (verifier) store.removeItem(key);
  return verifier;
}

/** Read + delete the stored X PKCE verifier for a workspace. */
export function takeXCodeVerifier(workspaceId: string): string | undefined {
  return takePkceCodeVerifier("x", workspaceId);
}

/** Read + delete the stored TikTok PKCE verifier for a workspace. */
export function takeTikTokCodeVerifier(workspaceId: string): string | undefined {
  return takePkceCodeVerifier("tiktok", workspaceId);
}

/** Async authorize URL: the PKCE path for X and TikTok (generate
 *  the pair, store the verifier, build the URL with the real
 *  challenge); every other platform delegates to the sync builder.
 *  Returns null when the client id is not configured. */
export async function platformAuthorizeUrlAsync(
  platform: OAuthPlatformId,
  workspaceId: string,
  env: Record<string, string | undefined> = import.meta.env as Record<
    string,
    string | undefined
  >,
): Promise<string | null> {
  const clientId = platformClientId(platform, env);
  if (!clientId) return null;
  if (platform !== "x" && platform !== "tiktok") {
    return platformAuthorizeUrl(platform, workspaceId, env);
  }
  const { verifier, challenge } = await generatePkcePair();
  sessionStore()?.setItem(pkceVerifierKey(platform, workspaceId), verifier);
  return oauthProviderFor(platform, clientId).beginOAuth(
    platformCallbackUrl(platform),
    workspaceId,
    challenge,
  );
}

export interface PlatformExchangeResult {
  ok: boolean;
  /** Account display name from the Worker (accountName or displayName). */
  displayName?: string;
  externalAccountId?: string;
  workspaceName?: string | null;
  error?: string;
  /** Stable machine-readable reason from the Worker. */
  errorCode?: string;
}

/** POST an OAuth authorization code to the scheduler Worker (with
 *  the signed-in user's Supabase JWT). The Worker verifies the
 *  session and the workspace, exchanges the code, and stores the
 *  token — the token itself is never returned here. For X and
 *  TikTok, pass the PKCE `codeVerifier` taken from sessionStorage
 *  by the callback page — without it the platform refuses the
 *  exchange. */
export async function exchangePlatformCode(
  platform: OAuthPlatformId,
  input: { code: string; workspaceId: string; accessToken: string; codeVerifier?: string },
): Promise<PlatformExchangeResult> {
  const res = await postToWorker(
    `/oauth/${platform}/callback`,
    input.accessToken,
    {
      code: input.code,
      workspaceId: input.workspaceId,
      ...(input.codeVerifier ? { codeVerifier: input.codeVerifier } : {}),
    },
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return { ok: true, displayName: res.displayName };
}

/** Credential fields per token platform, sent to the Worker only.
 *  Field names match the canonical Worker secret names (see
 *  docs/PROGRESS.md "Live setup"): telegram botToken/chatId,
 *  bluesky handle/appPassword, mastodon instance/accessToken,
 *  woocommerce storeUrl/consumerKey/consumerSecret (+optional
 *  productId), vimeo personalAccessToken. */
export interface TokenCredentialsMap {
  telegram: { botToken: string; chatId: string };
  bluesky: { handle: string; appPassword: string };
  mastodon: { instance: string; accessToken: string };
  woocommerce: {
    storeUrl: string;
    consumerKey: string;
    consumerSecret: string;
    productId?: string;
  };
  vimeo: { personalAccessToken: string };
}

export interface PlatformVerifyResult {
  ok: boolean;
  /** Account display name from the Worker (displayName or accountName). */
  displayName?: string;
  /** Platform-side account id from the identity check. */
  externalAccountId?: string;
  workspaceName?: string | null;
  error?: string;
  /** Stable machine-readable reason from the Worker. */
  errorCode?: string;
}

/** POST typed credentials to the scheduler Worker (with the
 *  signed-in user's Supabase JWT). The Worker verifies the
 *  credentials against the platform and stores them server-side —
 *  nothing is stored in the browser. */
export async function verifyPlatformCredentials<P extends TokenPlatformId>(
  platform: P,
  input: {
    workspaceId: string;
    accessToken: string;
    credentials: TokenCredentialsMap[P];
    /** Identity-check step: verify + return identity, save nothing. */
    preview?: boolean;
    /** External id the user confirmed from the preview. */
    confirmedExternalAccountId?: string;
  },
): Promise<PlatformVerifyResult> {
  const res = await postToWorker(
    `/oauth/${platform}/verify`,
    input.accessToken,
    {
      workspaceId: input.workspaceId,
      credentials: input.credentials,
      ...(input.preview ? { preview: true } : {}),
      ...(input.confirmedExternalAccountId
        ? { confirmedExternalAccountId: input.confirmedExternalAccountId }
        : {}),
    },
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return {
    ok: true,
    displayName: res.displayName,
    externalAccountId: res.externalAccountId,
    workspaceName: res.workspaceName,
  };
}

async function postToWorker(
  path: string,
  accessToken: string,
  body: Record<string, unknown>,
): Promise<PlatformExchangeResult> {
  let res: Response;
  try {
    res = await fetch(`${SCHEDULER_WORKER_URL}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const parsed = (await res.json().catch(() => ({}))) as {
    accountName?: string;
    displayName?: string;
    externalAccountId?: string;
    workspaceName?: string | null;
    error?: string;
    code?: string;
  };
  if (!res.ok)
    return {
      ok: false,
      error: parsed.error ?? `http-${res.status}`,
      errorCode: parsed.code,
    };
  return {
    ok: true,
    displayName: parsed.displayName ?? parsed.accountName,
    externalAccountId: parsed.externalAccountId,
    workspaceName: parsed.workspaceName,
  };
}
