// Facebook / Instagram per-workspace connection card (v0.4.0
// Phase 1). Each workspace connects its OWN Page/account:
// type credentials -> identity check (saves nothing) -> confirm
// "Connect Facebook Page: <name> (<id>) to workspace <workspace>?"
// -> saved encrypted server-side. Cancel saves nothing. Connect
// never sends a test post; the test post is a separate button
// with its own confirmation naming destination + workspace.
// Disconnect removes only this workspace's connection.
import { useState } from "react";
import { PLATFORM_NAMES } from "@social-hub/providers";
import { useSettings } from "../lib/settings";
import {
  fillConfirmation,
  metaEffectiveLive,
  missingMetaSecrets,
  type MetaCredentialsInput,
  type MetaIdentity,
  type MetaPlatform,
  type MetaSecretKey,
  type MetaStatus,
} from "../lib/metaStatus";

export interface MetaTestResult {
  ok: boolean;
  externalId?: string;
  url?: string;
  error?: string;
}

const SECRET_LABEL_KEY: Record<MetaSecretKey, string> = {
  appId: "secretAppId",
  appSecret: "secretAppSecret",
  encryptionKey: "secretEncryptionKey",
  pageId: "secretPageId",
  pageToken: "secretPageToken",
  igUserId: "secretIgUserId",
  igToken: "secretIgToken",
  pageTokenValid: "secretPageToken",
  igTokenValid: "secretIgToken",
};

type Pending =
  | { kind: "connect"; identity: MetaIdentity; credentials: MetaCredentialsInput }
  | { kind: "claim"; identity: MetaIdentity }
  | { kind: "disconnect"; name: string; id: string }
  | { kind: "test-post"; name: string; id: string };

export function MetaPlatformCard({
  platform,
  metaStatus,
  workspaceName,
  busyAction,
  testResult,
  notice,
  onPreview,
  onConnect,
  onClaimPreview,
  onClaim,
  onDisconnect,
  onToggleLive,
  onTestPost,
  onExpectedName,
}: {
  platform: MetaPlatform;
  metaStatus: MetaStatus | null;
  workspaceName: string | null;
  busyAction: string | null;
  testResult: MetaTestResult | null;
  notice: string;
  onPreview: (credentials: MetaCredentialsInput) => Promise<MetaIdentity | null>;
  onConnect: (
    credentials: MetaCredentialsInput,
    identity: MetaIdentity,
  ) => Promise<boolean>;
  onClaimPreview: () => Promise<MetaIdentity | null>;
  onClaim: (identity: MetaIdentity) => Promise<boolean>;
  onDisconnect: () => Promise<boolean>;
  onToggleLive: (next: boolean) => void;
  onTestPost: () => void;
  onExpectedName: (expected: string | null) => void;
}) {
  const { strings } = useSettings();
  const meta = strings.providers.meta as unknown as Record<string, string>;
  const status = metaStatus?.[platform];
  const live = metaEffectiveLive(platform, metaStatus);
  const busy = busyAction !== null;
  const missing = missingMetaSecrets(platform, metaStatus);
  const migrationRequired = metaStatus?.migrationRequired ?? false;
  const formDisabled = busy || missing.length > 0 || migrationRequired;

  const [accountId, setAccountId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [linkedPageId, setLinkedPageId] = useState("");
  const [pageAccessToken, setPageAccessToken] = useState("");
  const [expectedName, setExpectedName] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);

  const credentials = (): MetaCredentialsInput => ({
    accountId: accountId.trim(),
    accessToken: accessToken.trim(),
    ...(platform === "instagram"
      ? {
          linkedPageId: linkedPageId.trim(),
          ...(pageAccessToken.trim()
            ? { pageAccessToken: pageAccessToken.trim() }
            : {}),
        }
      : {}),
  });
  const formComplete =
    accountId.trim() &&
    accessToken.trim() &&
    (platform === "facebook" || linkedPageId.trim());

  const checkIdentity = async () => {
    const creds = credentials();
    const identity = await onPreview(creds);
    if (identity) setPending({ kind: "connect", identity, credentials: creds });
  };
  const startClaim = async () => {
    const identity = await onClaimPreview();
    if (identity) setPending({ kind: "claim", identity });
  };
  const confirmPending = async () => {
    if (!pending) return;
    if (pending.kind === "connect") {
      if (await onConnect(pending.credentials, pending.identity)) {
        setAccessToken("");
        setPageAccessToken("");
        setPending(null);
      }
    } else if (pending.kind === "claim") {
      if (await onClaim(pending.identity)) setPending(null);
    } else if (pending.kind === "disconnect") {
      if (await onDisconnect()) setPending(null);
    } else if (pending.kind === "test-post") {
      setPending(null);
      onTestPost();
    }
  };

  const connectTemplate =
    platform === "facebook" ? meta.connectConfirmFacebook : meta.connectConfirmInstagram;
  const pendingText = (): string => {
    if (!pending) return "";
    if (pending.kind === "connect" || pending.kind === "claim") {
      return fillConfirmation(connectTemplate!, {
        name: pending.identity.displayName,
        id: pending.identity.externalAccountId,
        workspace: pending.identity.workspaceName ?? workspaceName ?? "",
      });
    }
    if (pending.kind === "disconnect") {
      return fillConfirmation(strings.providers.disconnectConfirm, {
        name: pending.name,
        id: pending.id,
        workspace: workspaceName ?? "",
      });
    }
    return fillConfirmation(meta.testPostConfirm!, {
      name: pending.name,
      id: pending.id,
      workspace: workspaceName ?? "",
    });
  };

  const inputClass =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
    type: "text" | "password" = "text",
  ) => (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-200">
        {label}
      </label>
      <input
        type={type}
        value={value}
        onChange={(e) => set(e.target.value)}
        autoComplete="off"
        disabled={formDisabled}
        className={inputClass}
      />
    </div>
  );

  return (
    <div className="mt-2 space-y-3">
      {status?.connected && status.displayName && status.externalAccountId ? (
        <p className="text-sm font-medium text-green-700 dark:text-green-300">
          {fillConfirmation(strings.providers.connectedIdentity, {
            platform: PLATFORM_NAMES[platform],
            name: status.displayName,
            id: status.externalAccountId,
          })}
        </p>
      ) : (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {meta.notConnected}
        </p>
      )}

      {status?.legacyConnected && !status.connected && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950"
        >
          <p className="text-sm text-red-800 dark:text-red-200">
            {fillConfirmation(meta.legacyWarning!, {
              name: status.legacyDisplayName ?? "",
              id: status.legacyExternalAccountId ?? "",
            })}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setPending({
                kind: "disconnect",
                name: status.legacyDisplayName ?? PLATFORM_NAMES[platform],
                id: status.legacyExternalAccountId ?? "",
              })
            }
            className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {strings.providers.disconnect}
          </button>
        </div>
      )}

      {status?.claimAvailable && !status.connected && (
        <div className="rounded-lg border border-blue-300 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950">
          <p className="text-sm font-medium text-blue-900 dark:text-blue-100">
            {meta.claimTitle}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void startClaim()}
            className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {meta.claimButton}
          </button>
        </div>
      )}

      {migrationRequired && (
        <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
          {meta.migrationRequired}
        </p>
      )}
      {missing.length > 0 && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {meta.missingSetup!.replace(
            "{missing}",
            missing.map((key) => meta[SECRET_LABEL_KEY[key]]).join(", "),
          )}
        </p>
      )}

      <div className="space-y-2">
        {platform === "facebook" ? (
          <>
            {field(meta.pageIdField!, accountId, setAccountId)}
            {field(meta.pageTokenField!, accessToken, setAccessToken, "password")}
          </>
        ) : (
          <>
            {field(meta.igUserIdField!, accountId, setAccountId)}
            {field(meta.igTokenField!, accessToken, setAccessToken, "password")}
            {field(meta.linkedPageIdField!, linkedPageId, setLinkedPageId)}
            {field(meta.linkedPageTokenField!, pageAccessToken, setPageAccessToken, "password")}
          </>
        )}
        <button
          type="button"
          disabled={formDisabled || !formComplete || pending !== null}
          onClick={() => void checkIdentity()}
          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
        >
          {busyAction === "preview" ? meta.checkingIdentity : meta.checkIdentity}
        </button>
        <p className="text-xs text-slate-500 dark:text-slate-400">{meta.storedNote}</p>
      </div>

      {pending && (
        <div
          role="alertdialog"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950"
        >
          <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
            {pendingText()}
          </p>
          {(pending.kind === "connect" || pending.kind === "claim") && (
            <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">
              {meta.identityNote}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void confirmPending()}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.providers.confirm}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium dark:border-slate-600"
            >
              {strings.providers.cancel}
            </button>
          </div>
        </div>
      )}

      {status?.connected && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={live}
                disabled={busy || (!live && !status.verified && !status.liveVerified)}
                onChange={(e) => onToggleLive(e.target.checked)}
              />
              {live ? meta.liveLabel : meta.demoLabel}
            </label>
            <span
              className={
                live
                  ? "text-xs font-medium text-green-700 dark:text-green-300"
                  : "text-xs text-slate-500 dark:text-slate-400"
              }
            >
              {live ? meta.liveOn : meta.liveOff}
            </span>
          </div>
          {!status.verified && (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
              {platform === "facebook" ? meta.tokenExpiredPage : meta.tokenExpiredIg}
            </p>
          )}
          {status.nameMismatch && (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
              {fillConfirmation(meta.nameMismatchWarning!, {
                name: status.displayName ?? "",
                expected: status.expectedDisplayName ?? "",
              })}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-48 flex-1">
              {field(
                meta.expectedNameLabel!,
                expectedName,
                setExpectedName,
              )}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => onExpectedName(expectedName.trim() || null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium dark:border-slate-600"
            >
              {meta.expectedNameSave}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || pending !== null}
              onClick={() =>
                setPending({
                  kind: "test-post",
                  name: status.displayName ?? PLATFORM_NAMES[platform],
                  id: status.externalAccountId ?? "",
                })
              }
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {busyAction === "test-post" ? meta.testPostSending : meta.testPost}
            </button>
            <button
              type="button"
              disabled={busy || pending !== null}
              onClick={() =>
                setPending({
                  kind: "disconnect",
                  name: status.displayName ?? PLATFORM_NAMES[platform],
                  id: status.externalAccountId ?? "",
                })
              }
              className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
            >
              {busyAction === "disconnect"
                ? strings.providers.disconnecting
                : strings.providers.disconnect}
            </button>
          </div>
        </>
      )}

      {!status?.connected && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {meta.testPostNeedsConnect}
        </p>
      )}

      {testResult?.ok && (
        <p role="status" className="text-xs text-green-700 dark:text-green-300">
          {meta.testPostSuccess!.replace("{externalId}", testResult.externalId ?? "")}{" "}
          {testResult.url && (
            <a
              href={testResult.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              {strings.composer.viewLive}
            </a>
          )}
        </p>
      )}
      {testResult && !testResult.ok && testResult.error && (
        <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
          {testResult.error}
        </p>
      )}
      {notice && (
        <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
          {notice}
        </p>
      )}
    </div>
  );
}
