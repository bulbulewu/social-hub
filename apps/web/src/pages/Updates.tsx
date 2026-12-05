// Updates page + blocking Update screen — Phase 4, Prompt 4.1.
//
// Each release card shows: type (app / platform-change), affected
// platforms, "what changed" and "what you need to do" (Bangla/English),
// and a Download/Update button. 'required' releases show a blocking
// banner only for platform accounts the user has connected; below
// minSupported the whole app shows the Update screen instead (see
// UpdateScreen, rendered by App.tsx).
import { localised, localisedList, requiredReleasesFor, type ReleaseEntry } from "@social-hub/update-client";
import { PLATFORM_IDS, PLATFORM_NAMES } from "@social-hub/providers";
import { useSettings } from "../lib/settings";
import { useUpdates } from "../lib/updates";
import { appMode } from "../lib/supabase";
import { APP_VERSION } from "../index";
import { Card } from "../components/ui";

/**
 * Platforms the user has connected. Live mode has no connected-account
 * list wired yet, so it is empty (no required banner until an account is
 * connected). Demo mode treats every platform as demo-connected so the
 * banner logic is demonstrable — labelled demo in the UI.
 */
export function connectedPlatforms(): string[] {
  return appMode === "demo" ? [...PLATFORM_IDS] : [];
}

function downloadLink(entry: ReleaseEntry): string | undefined {
  const d = entry.download;
  if (!d) return undefined;
  return d.web ?? d.windows ?? d.macos ?? d.linux ?? d.android ?? d.extension ?? Object.values(d)[0];
}

/** One download button per platform asset in entry.download, in a
 *  fixed platform order. Empty when the release has no download map.
 *  Exported for tests. */
export function downloadButtons(entry: ReleaseEntry, strings: { updates: Record<string, string> }): { label: string; href: string }[] {
  const d = entry.download;
  if (!d) return [];
  const buttons: { label: string; href: string }[] = [];
  if (d.windows) buttons.push({ label: strings.updates.downloadWindows, href: d.windows });
  if (d.macos) buttons.push({ label: strings.updates.downloadMacos, href: d.macos });
  if (d.linux) buttons.push({ label: strings.updates.downloadLinux, href: d.linux });
  if (d.appImage) buttons.push({ label: strings.updates.downloadLinuxAppImage, href: d.appImage });
  if (d.android) buttons.push({ label: strings.updates.downloadAndroid, href: d.android });
  if (d.extension) buttons.push({ label: strings.updates.downloadExtension, href: d.extension });
  if (d.web) buttons.push({ label: strings.updates.downloadWeb, href: d.web });
  return buttons;
}

function ReleaseCard({ entry }: { entry: ReleaseEntry }) {
  const { strings, lang } = useSettings();
  const buttons = downloadButtons(entry, strings);
  const affects = entry.affects && entry.affects.length > 0 ? entry.affects : null;
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-medium text-blue-800 dark:bg-blue-900 dark:text-blue-200">
          {entry.type === "platform-change" ? strings.updates.typePlatformChange : strings.updates.typeApp}
        </span>
        <span
          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
            entry.severity === "required"
              ? "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
              : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
          }`}
        >
          {entry.severity === "required" ? strings.updates.severityRequired : strings.updates.severityOptional}
        </span>
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {entry.version}
        </span>
        {entry.date && <span className="text-xs text-slate-500 dark:text-slate-400">{entry.date}</span>}
      </div>
      <h3 className="mt-2 text-base font-semibold text-slate-900 dark:text-slate-100">
        {localised(entry, "title", lang)}
      </h3>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {strings.updates.affects}:{" "}
        {affects ? affects.map((p) => PLATFORM_NAMES[p as keyof typeof PLATFORM_NAMES] ?? p).join(", ") : strings.updates.affectsAll}
      </p>
      <h4 className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-200">
        {strings.updates.whatChanged}
      </h4>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
        {localised(entry, "what_changed", lang)}
      </p>
      {localisedList(entry, "what_to_do", lang).length > 0 && (
        <>
          <h4 className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.updates.whatToDo}
          </h4>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-600 dark:text-slate-300">
            {localisedList(entry, "what_to_do", lang).map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4">
        {buttons.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {buttons.map((b) => (
              <a
                key={b.label}
                href={b.href}
                className="inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                {b.label}
              </a>
            ))}
          </div>
        ) : (
          <>
            <button
              type="button"
              disabled
              title={strings.updates.downloadNotAvailable}
              className="cursor-not-allowed rounded-lg bg-slate-200 px-4 py-2 text-sm font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
            >
              {strings.updates.download}
            </button>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {strings.updates.downloadNotAvailable}
            </p>
          </>
        )}
      </div>
    </article>
  );
}

export function UpdatesPage() {
  const { strings } = useSettings();
  const { result, checking, lastChecked, source, checkNow } = useUpdates();
  const required = result ? requiredReleasesFor(result, connectedPlatforms()) : [];
  const isLocal = source === "local-dev";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.updates.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.updates.subtitle}</p>
      </div>

      {required.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100"
        >
          <strong>{strings.updates.requiredBanner}</strong>{" "}
          {required.map((r) => r.version).join(", ")}
        </div>
      )}

      <Card title={strings.updates.currentVersion} value={APP_VERSION} subtitle={result?.updateAvailable ? strings.updates.updateAvailable : strings.updates.upToDate} />

      <Card title={strings.updates.title}>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{strings.updates.checkNote}</p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {isLocal ? strings.updates.sourceLocal : strings.updates.sourceGithub}
          {isLocal ? ` — ${strings.updates.sourceNotLive}` : ""}
        </p>
        {lastChecked && (
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {strings.updates.lastChecked}: {lastChecked.toLocaleString()}
          </p>
        )}
        {result?.status === "offline" && (
          <p role="status" className="mt-1 text-sm text-amber-700 dark:text-amber-300">
            {result.fromCache ? strings.updates.offlineCached : strings.updates.offline}
          </p>
        )}
        {result?.status === "error" && (
          <p role="alert" className="mt-1 text-sm text-red-700 dark:text-red-300">
            {strings.updates.checkError}
            {result.error ? ` (${result.error})` : ""}
          </p>
        )}
        <button
          type="button"
          onClick={() => void checkNow()}
          disabled={checking}
          className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {checking ? strings.updates.checking : strings.updates.checkNow}
        </button>
      </Card>

      {result && result.allReleases.length > 0 ? (
        <div className="space-y-4">
          {result.allReleases.map((entry) => (
            <ReleaseCard key={entry.version} entry={entry} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {result ? strings.updates.noReleases : strings.common.loading}
        </p>
      )}
    </div>
  );
}

/** Shown instead of normal use when the installed version is below
 *  minSupported. Only the update action is offered. */
export function UpdateScreen() {
  const { strings } = useSettings();
  const { result } = useUpdates();
  const latest = result?.allReleases[0] ?? result?.releases[0];
  const link = latest ? downloadLink(latest) : undefined;
  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
      <div className="w-full max-w-lg rounded-2xl border border-red-300 bg-white p-6 text-center shadow-sm dark:border-red-800 dark:bg-slate-900">
        <p className="text-4xl" aria-hidden="true">⬆️</p>
        <h1 className="mt-3 text-xl font-bold text-slate-900 dark:text-slate-100">
          {strings.updates.blockedTitle}
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{strings.updates.blockedBody}</p>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          {strings.updates.currentVersion}: {APP_VERSION}
          {result?.minSupported ? ` · min: ${result.minSupported}` : ""}
        </p>
        {latest && (
          <div className="mt-4 text-left">
            <ReleaseCard entry={latest} />
          </div>
        )}
        {link ? (
          <a
            href={link}
            className="mt-4 inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.updates.download}
          </a>
        ) : (
          <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
            {strings.updates.downloadNotAvailable}
          </p>
        )}
      </div>
    </div>
  );
}
