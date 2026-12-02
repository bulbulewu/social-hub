// Credential-entry form for the token platforms (Telegram, Bluesky,
// Mastodon, WooCommerce, and Vimeo via a personal access token).
// Mirrors the YouTube connect card in Settings: the typed credential
// is POSTed straight to the scheduler Worker over HTTPS with the
// signed-in user's Supabase JWT, and is NEVER stored in the browser —
// it lives only in React state while the form is open and is cleared
// on success. No localStorage, no .env value, no token in any log.
import { useState } from "react";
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
  onConnected,
}: {
  platform: TokenPlatformId;
  workspaceId: string | null;
  onConnected: (displayName: string) => void;
}) {
  const { strings } = useSettings();
  const t = strings.providers.tokenConnect;
  const fields = fieldsFor(platform, t);
  const [values, setValues] = useState<Record<string, string>>({});
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const setValue = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  const missingRequired = fields.some(
    (f) => !f.optional && !values[f.key]?.trim(),
  );
  const disabled = !workspaceId || !supabase || verifying;

  const verify = async () => {
    if (!workspaceId || !supabase || missingRequired) return;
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
    const credentials = Object.fromEntries(
      Object.entries(values)
        .map(([k, v]) => [k, v.trim()])
        .filter(([, v]) => v !== ""),
    ) as TokenCredentialsMap[typeof platform];
    const res = await verifyPlatformCredentials(platform, {
      workspaceId,
      accessToken,
      credentials,
    });
    setVerifying(false);
    if (res.ok) {
      // Clear the typed credential from memory at once — it must
      // never linger in the form after a successful verify.
      setValues({});
      setMessage(t.verified);
      onConnected(res.displayName ?? "");
    } else {
      setError(res.error ?? t.failed);
    }
  };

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
      <button
        type="button"
        onClick={() => void verify()}
        disabled={disabled || missingRequired}
        title={
          !workspaceId
            ? strings.providers.youtubeNeedsWorkspace
            : !supabase
              ? t.needsSignin
              : undefined
        }
        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
      >
        {verifying ? t.verifying : t.verify}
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
