// Phase 11: kill switch — visible "Publishing paused" banner shown on
// the Dashboard and Composer while the current workspace's kill switch
// is ON. Renders nothing when publishing is on.
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import type { PageId } from "../lib/pages";

export function PausedBanner({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const { strings } = useSettings();
  const { currentWorkspace } = useAuth();
  if (!currentWorkspace?.publishingPaused) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100"
    >
      <span>
        <span className="font-medium">{strings.killSwitch.bannerTitle}. </span>
        {strings.killSwitch.bannerText}
      </span>
      {onNavigate && (
        <button
          type="button"
          onClick={() => onNavigate("settings")}
          className="shrink-0 font-medium underline"
        >
          {strings.killSwitch.bannerAction}
        </button>
      )}
    </div>
  );
}
