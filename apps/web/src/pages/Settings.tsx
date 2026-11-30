import { useEffect, useState } from "react";
import { GEMINI_KEY_URL } from "@social-hub/ai";
import { useAi } from "../lib/ai";
import {
  PLATFORM_IDS,
  PLATFORM_NAMES,
  PROVIDER_ACCESS,
  YouTubeQuotaTracker,
} from "@social-hub/providers";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { appMode, isSupabaseConfigured, supabase } from "../lib/supabase";
import { youtubeAuthorizeUrl, youtubeClientId } from "../lib/youtubeConnect";
import { Card } from "../components/ui";
import {
  generateMcpToken,
  hashMcpToken,
  loadMcpTokenHash,
  revokeMcpToken,
  saveMcpTokenHash,
} from "../lib/mcpToken";
import type { PageId } from "../lib/pages";

export function SettingsPage() {
  const { strings, lang, setLang, theme, toggleTheme } = useSettings();
  const { user, mode, members, inviteMember, currentWorkspace } = useAuth();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"owner" | "editor" | "approver" | "viewer">("editor");
  const [inviteMsg, setInviteMsg] = useState("");
  // Demo quota meter: no real uploads yet, so the tracker starts at 0.
  // Live, this reads the project's real YouTube quota use (Phase 3.2).
  const [youtubeQuota] = useState(() => new YouTubeQuotaTracker());

  // YouTube connect state (live mode only): the connected channel name
  // from social_accounts, if this workspace connected YouTube. The
  // refresh token itself is never readable here (migration 0006).
  const [ytChannel, setYtChannel] = useState<string | null>(null);
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !currentWorkspace) {
      setYtChannel(null);
      return;
    }
    let cancelled = false;
    void supabase
      .from("social_accounts")
      .select("display_name")
      .eq("workspace_id", currentWorkspace.id)
      .eq("provider", "youtube")
      .eq("status", "active")
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setYtChannel(data?.display_name ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentWorkspace]);

  const connectYouTube = () => {
    if (!currentWorkspace) return;
    const url = youtubeAuthorizeUrl(currentWorkspace.id);
    if (url) window.location.href = url;
  };

  const accessLabel = (level: string) =>
    level === "free"
      ? strings.providers.accessFree
      : level === "limited-free"
        ? strings.providers.accessLimitedFree
        : level === "paid"
          ? strings.providers.accessPaid
          : strings.providers.accessAudit;

  const sendInvite = () => {
    const err = inviteMember(email.trim(), role);
    if (err) {
      setInviteMsg(strings.workspace.inviteErrorEmail);
      return;
    }
    setInviteMsg(mode === "demo" ? strings.workspace.inviteSentDemo : strings.workspace.inviteSent);
    setEmail("");
  };

  const { hasKey, loading: aiLoading, saveKey, clearKey, testConnection } = useAi();
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiMsg, setGeminiMsg] = useState("");
  const [testingGemini, setTestingGemini] = useState(false);

  // MCP personal access token (Phase 9): only the hash is stored.
  const [mcpToken, setMcpToken] = useState("");
  const [mcpHash, setMcpHash] = useState<string | null>(() => loadMcpTokenHash());
  const [mcpMsg, setMcpMsg] = useState("");

  const generateMcp = async () => {
    try {
      const token = generateMcpToken();
      const hash = await hashMcpToken(token);
      saveMcpTokenHash(hash);
      setMcpHash(hash);
      setMcpToken(token);
      setMcpMsg("");
    } catch {
      setMcpMsg(strings.mcp.tokenShownOnce);
    }
  };

  const revokeMcp = () => {
    revokeMcpToken();
    setMcpHash(null);
    setMcpToken("");
    setMcpMsg(strings.mcp.revoked);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMcpMsg(strings.mcp.copied);
    } catch {
      setMcpMsg("");
    }
  };

  const saveGeminiKey = async () => {
    if (!geminiKey.trim()) return;
    await saveKey(geminiKey);
    setGeminiKey("");
    setGeminiMsg(strings.gemini.saved);
  };

  const testGemini = async () => {
    setTestingGemini(true);
    setGeminiMsg("");
    const res = await testConnection();
    setGeminiMsg(res.ok ? strings.gemini.testOk : strings.gemini.testFailed);
    setTestingGemini(false);
  };

  const removeGeminiKey = async () => {
    await clearKey();
    setGeminiMsg(strings.gemini.removed);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.settings.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.settings.subtitle}</p>
      </div>

      <Card title={strings.settings.sectionAccount}>
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {strings.auth.signedInAs} <strong>{user?.email ?? "—"}</strong>
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {strings.settings.supabaseStatus}:{" "}
          {isSupabaseConfigured ? strings.settings.supabaseLive : strings.settings.supabaseDemo}
        </p>
      </Card>

      <Card title={strings.settings.sectionWorkspace}>
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {strings.topbar.workspace}: <strong>{currentWorkspace?.name ?? "—"}</strong>
        </p>
        <h3 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
          {strings.workspace.members} ({members.length})
        </h3>
        {members.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{strings.workspace.noMembers}</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {members.map((m) => (
              <li key={m.id} className="flex justify-between gap-2 text-slate-700 dark:text-slate-200">
                <span>{m.email}</span>
                <span className="text-slate-500 dark:text-slate-400">
                  {strings.workspace.roles[m.role]} · {m.status === "invited" ? "✉️" : "✓"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800">
          <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">{strings.workspace.inviteTitle}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">{strings.workspace.inviteSubtitle}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={strings.workspace.inviteEmail}
              aria-label={strings.workspace.inviteEmail}
              className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
              aria-label={strings.workspace.inviteRole}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {(["owner", "editor", "approver", "viewer"] as const).map((r) => (
                <option key={r} value={r}>
                  {strings.workspace.roles[r]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={sendInvite}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {strings.workspace.inviteSend}
            </button>
          </div>
          {inviteMsg && (
            <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
              {inviteMsg}
            </p>
          )}
        </div>
      </Card>

      <Card title={strings.gemini.title} subtitle={strings.gemini.subtitle}>
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {aiLoading ? strings.common.loading : hasKey ? strings.gemini.keySet : strings.gemini.keyNotSet}
        </p>
        <a
          href={GEMINI_KEY_URL}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          {strings.gemini.getKey}
        </a>
        <p className="text-xs text-slate-500 dark:text-slate-400">{strings.gemini.getKeyNote}</p>
        <div className="mt-3">
          <label htmlFor="gemini-key" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.gemini.keyLabel}
          </label>
          <input
            id="gemini-key"
            type="password"
            value={geminiKey}
            onChange={(e) => setGeminiKey(e.target.value)}
            placeholder={strings.gemini.keyPlaceholder}
            autoComplete="off"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void saveGeminiKey()}
            disabled={!geminiKey.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {strings.gemini.save}
          </button>
          <button
            type="button"
            onClick={() => void testGemini()}
            disabled={!hasKey || testingGemini}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600 disabled:opacity-50"
          >
            {testingGemini ? strings.gemini.testing : strings.gemini.test}
          </button>
          {hasKey && (
            <button
              type="button"
              onClick={() => void removeGeminiKey()}
              className="rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:underline dark:text-red-400"
            >
              {strings.gemini.remove}
            </button>
          )}
        </div>
        {geminiMsg && (
          <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
            {geminiMsg}
          </p>
        )}
        <h4 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
          {strings.gemini.guideTitle}
        </h4>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-slate-600 dark:text-slate-300">
          {strings.gemini.guideSteps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{strings.gemini.storedNote}</p>
      </Card>

      <Card title={strings.mcp.title} subtitle={strings.mcp.subtitle}>
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {mcpHash ? strings.mcp.tokenSet : strings.mcp.tokenNotSet}
        </p>
        {mcpToken && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
            <p className="text-xs font-medium text-amber-800 dark:text-amber-200">{strings.mcp.tokenShownOnce}</p>
            <p className="mt-2 break-all font-mono text-sm text-slate-900 dark:text-slate-100">{mcpToken}</p>
            <button
              type="button"
              onClick={() => void copyText(mcpToken)}
              className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
            >
              {strings.mcp.copyToken}
            </button>
          </div>
        )}
        {mcpHash && (
          <div className="mt-3">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{strings.mcp.tokenHash}</p>
            <p className="mt-1 break-all font-mono text-xs text-slate-600 dark:text-slate-300">{mcpHash}</p>
            <button
              type="button"
              onClick={() => void copyText(mcpHash)}
              className="mt-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-600"
            >
              {strings.mcp.copyHash}
            </button>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void generateMcp()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.mcp.generate}
          </button>
          {mcpHash && (
            <button
              type="button"
              onClick={revokeMcp}
              className="rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:underline dark:text-red-400"
            >
              {strings.mcp.revoke}
            </button>
          )}
        </div>
        {mcpMsg && (
          <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
            {mcpMsg}
          </p>
        )}
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{strings.mcp.readmeNote}</p>
      </Card>

      <Card title={strings.settings.sectionKeys}>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{strings.settings.geminiKeyNote}</p>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Supabase: {appMode === "demo" ? strings.settings.supabaseDemo : strings.settings.supabaseLive}
        </p>
      </Card>

      <Card title={strings.providers.title} subtitle={strings.providers.subtitle}>
        <ul className="mt-3 space-y-4">
          {PLATFORM_IDS.map((id) => {
            const access = PROVIDER_ACCESS[id];
            const gated = access.requiresPaidOrAudit;
            return (
              <li key={id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {PLATFORM_NAMES[id]}
                  </span>
                  <span className="flex gap-2">
                    <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">
                      {strings.providers.demoMode}
                    </span>
                    <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                      {accessLabel(access.accessLevel)}
                    </span>
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {strings.providers.gateNote}: {access.gateNote}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {strings.providers.scopes}: {access.scopes.join(", ")}
                </p>
                <h4 className="mt-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                  {strings.providers.setupSteps}
                </h4>
                <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-slate-600 dark:text-slate-300">
                  {strings.providers.steps[id].map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
                {id === "youtube" ? (
                  <div className="mt-2 space-y-1">
                    {ytChannel && (
                      <p className="text-xs font-medium text-green-700 dark:text-green-300">
                        {strings.providers.youtubeConnected}: {ytChannel}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={connectYouTube}
                      disabled={!youtubeClientId() || !currentWorkspace}
                      title={
                        !youtubeClientId()
                          ? strings.providers.connectDisabled
                          : !currentWorkspace
                            ? strings.providers.youtubeNeedsWorkspace
                            : undefined
                      }
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
                    >
                      {ytChannel
                        ? strings.providers.reconnect
                        : `${strings.providers.connect} — YouTube`}
                    </button>
                    {!youtubeClientId() && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {strings.providers.connect} — {strings.providers.needsKey}
                      </p>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    title={strings.providers.connectDisabled}
                    className="mt-2 cursor-not-allowed rounded-lg bg-slate-200 px-3 py-1.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                  >
                    {strings.providers.connect} — {strings.providers.needsKey}
                  </button>
                )}
                {id === "youtube" && (
                  <div className="mt-3 rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      {strings.providers.youtubeQuota.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {strings.providers.youtubeQuota.uploadsUsed}: {youtubeQuota.uploadsToday} ·{" "}
                      {strings.providers.youtubeQuota.uploadsLeft}: {youtubeQuota.uploadsRemaining} ·{" "}
                      {strings.providers.youtubeQuota.unitsUsed}: {youtubeQuota.unitsUsedToday}/10,000
                    </p>
                    <div
                      className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
                      role="progressbar"
                      aria-valuenow={Math.round(youtubeQuota.unitsUsedFraction * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="h-full bg-blue-600"
                        style={{ width: `${Math.max(2, youtubeQuota.unitsUsedFraction * 100)}%` }}
                      />
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {strings.providers.youtubeQuota.note}
                    </p>
                    {!youtubeQuota.canUpload() && (
                      <p role="alert" className="mt-1 text-xs font-medium text-red-700 dark:text-red-300">
                        {strings.providers.youtubeQuota.blocked}
                      </p>
                    )}
                  </div>
                )}
                {gated && (
                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                    {strings.providers.connectDisabled}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title={strings.settings.sectionAppearance}>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={toggleTheme}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:text-slate-200"
          >
            {theme === "dark" ? strings.theme.light : strings.theme.dark}
          </button>
          <div className="flex overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700" role="group" aria-label={strings.language.label}>
            {(["bn", "en"] as const).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setLang(l)}
                aria-pressed={lang === l}
                className={`px-3 py-2 text-sm font-medium ${
                  lang === l ? "bg-blue-600 text-white" : "bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300"
                }`}
              >
                {l === "bn" ? strings.language.bangla : strings.language.english}
              </button>
            ))}
          </div>
        </div>
      </Card>
    </div>
  );
}

export type { PageId };
