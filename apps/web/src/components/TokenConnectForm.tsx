// Credential-entry form for the token platforms (Telegram, Bluesky,
// Mastodon, WooCommerce, and Vimeo via a personal access token).
// Mirrors the YouTube connect card in Settings: the typed credential
// is POSTed straight to the scheduler Worker over HTTPS with the
// signed-in user's Supabase JWT, and is NEVER stored in the browser —
// it lives only in React state while the form is open and is cleared
// on success. No localStorage, no .env value, no token in any log.
import { useState } from "react";
import { PLATFORM_NAMES } from "@social-hub/providers";
import { fillConfirmation } from "../lib/metaStatus";
import { useSettings } from "../lib/settings";
import { supabase } from "../lib/supabase";
import {
  verifyPlatformCredentials,
  type TokenCredentialsMap,
  type TokenPlatformId,
} from "../lib/platformConnect";

interface FieldDef {
  key: string;
  label: string;
  type: "text" | "password";
  optional?: boolean;
  autoComplete?: string;
}

/** Per-platform fields, in the order the user fills them. Labels
 *  come from i18n (providers.tokenConnect.*) — never hardcoded. */
function fieldsFor(
  platform: TokenPlatformId,
  t: {
    telegramBotToken: string;
    telegramChatId: string;
    blueskyHandle: string;
    blueskyAppPassword: string;
    mastodonInstance: string;
    mastodonAccessToken: string;
    woocommerceStoreUrl: string;
    woocommerceConsumerKey: string;
    woocommerceConsumerSecret: string;
    woocommerceProductId: string;
    vimeoPersonalAccessToken: string;
  },
): FieldDef[] {
  switch (platform) {
    case "telegram":
      return [
        { key: "botToken", label: t.telegramBotToken, type: "password", autoComplete: "off" },
        { key: "chatId", label: t.telegramChatId, type: "text", autoComplete: "off" },
      ];
    case "bluesky":
      return [
        { key: "handle", label: t.blueskyHandle, type: "text", autoComplete: "username" },
        { key: "appPassword", label: t.blueskyAppPassword, type: "password", autoComplete: "off" },
      ];
    case "mastodon":
      return [
        { key: "instance", label: t.mastodonInstance, type: "text", autoComplete: "off" },
        { key: "accessToken", label: t.mastodonAccessToken, type: "password", autoComplete: "off" },
      ];
    case "woocommerce":
      return [
        { key: "storeUrl", label: t.woocommerceStoreUrl, type: "text", autoComplete: "url" },
        { key: "consumerKey", label: t.woocommerceConsumerKey, type: "text", autoComplete: "off" },
        { key: "consumerSecret", label: t.woocommerceConsumerSecret, type: "password", autoComplete: "off" },
        { key: "productId", label: t.woocommerceProductId, type: "text", optional: true, autoComplete: "off" },
      ];
    case "vimeo":
      return [
        { key: "personalAccessToken", label: t.vimeoPersonalAccessToken, type: "password", autoComplete: "off" },
      ];
  }
}

export function TokenConnectForm({
  platform,
  workspaceId,
  workspaceName,
  onConnected,
}: {
  platform: TokenPlatformId;
  workspaceId: string | null;
  workspaceName: string | null;
  onConnected: (displayName: string, externalAccountId?: string | null) => void;
}) {
  const { strings } = useSettings();
  const t = strings.providers.tokenConnect;
  const fields = fieldsFor(platform, t);
  const [values, setValues] = useState<Record<string, string>>({});
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  // Identity awaiting user confirmation — nothing is saved until
  // Confirm; Cancel discards it (v0.4.0 Phase 1).
  const [pending, setPending] = useState<{
    displayName: string;
    externalAccountId: string;
    workspaceName: string | null;
  } | null>(null);

  const setValue = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const missingRequired = fields.some(
    (f) => !f.optional && !values[f.key]?.trim(),
  );
  const disabled = !workspaceId || !supabase || verifying;

  const readCredentials = () =>
    Object.fromEntries(
      Object.entries(values)
        .map(([k, v]) => [k, v.trim()])
        .filter(([, v]) => v !== ""),
    ) as TokenCredentialsMap[typeof platform];

  const withToken = async (
    fn: (accessToken: string) => Promise<void>,
  ): Promise<void> => {
    if (!workspaceId || !supabase) return;
    setVerifying(true);
    setError("");
    setMessage("");
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) {
      setVerifying(false);
      setError(t.needsSignin);
      return;
    }
    await fn(accessToken);
    setVerifying(false);
  };

  // Step 1: identity check only — the Worker saves nothing.
  const checkIdentity = () =>
    withToken(async (accessToken) => {
      const res = await verifyPlatformCredentials(platform, {
        workspaceId: workspaceId!,
        accessToken,
        credentials: readCredentials(),
        preview: true,
      });
      if (res.ok && res.displayName && res.externalAccountId) {
        setPending({
          displayName: res.displayName,
          externalAccountId: res.externalAccountId,
          workspaceName: res.workspaceName ?? workspaceName,
        });
      } else {
        setError(res.error ?? t.failed);
      }
    });

  // Step 2: user confirmed the identity — now save.
  const confirmConnect = () =>
    withToken(async (accessToken) => {
      if (!pending) return;
      const res = await verifyPlatformCredentials(platform, {
        workspaceId: workspaceId!,
        accessToken,
        credentials: readCredentials(),
        confirmedExternalAccountId: pending.externalAccountId,
      });
      if (res.ok) {
        setValues({});
        setPending(null);
        setMessage(t.verified);
        onConnected(res.displayName ?? pending.displayName, res.externalAccountId);
      } else {
        setError(res.error ?? t.failed);
      }
    });

  return (
    <div className="mt-2 space-y-2">
      {fields.map((f) => (
        <div key={f.key}>
          <label
            htmlFor={`token-${platform}-${f.key}`}
            className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            {f.label}
          </label>
          <input
            id={`token-${platform}-${f.key}`}
            type={f.type}
            value={values[f.key] ?? ""}
            onChange={(e) => setValue(f.key, e.target.value)}
            autoComplete={f.autoComplete ?? "off"}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
      ))}
      {pending && (
        <div
          role="alertdialog"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950"
        >
          <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
            {fillConfirmation(strings.providers.connectConfirm, {
              platform: PLATFORM_NAMES[platform],
              name: pending.displayName,
              id: pending.externalAccountId,
              workspace: pending.workspaceName ?? workspaceName ?? "",
            })}
          </p>
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
            {t.identityNote}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void confirmConnect()}
              disabled={verifying}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.providers.confirm}
            </button>
            <button
              type="button"
              onClick={() => setPending(null)}
              disabled={verifying}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium dark:border-slate-600"
            >
              {strings.providers.cancel}
            </button>
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={() => void checkIdentity()}
        disabled={disabled || missingRequired || pending !== null}
        title={
          !workspaceId
            ? strings.providers.youtubeNeedsWorkspace
            : !supabase
              ? t.needsSignin
              : undefined
        }
        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
      >
        {verifying ? t.checkingIdentity : t.checkIdentity}
      </button>
      {message && (
        <p role="status" className="text-xs font-medium text-green-700 dark:text-green-300">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <p className="text-xs text-slate-500 dark:text-slate-400">{t.storedNote}</p>
    </div>
  );
}
