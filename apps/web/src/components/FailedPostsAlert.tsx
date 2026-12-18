// Failed-post alert center (Phase C reliability pack): every failed
// target + failed first comment in this workspace, Bangla reason +
// next step (core explainPlatformError), original error kept, and a
// one-click Retry that re-queues through the normal scheduler /
// approval flow. Renders nothing when nothing failed.
import { useState } from "react";
import { explainPlatformError } from "@social-hub/core";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import { DEMO_PLATFORM_LABELS } from "../lib/demo";
import type { PageId } from "../lib/pages";

export function FailedPostsAlert({
  onNavigate,
}: {
  onNavigate?: (p: PageId) => void;
}) {
  const { strings, lang } = useSettings();
  const {
    posts,
    canEdit,
    approvalRequired,
    canApprove,
    retryFailedTarget,
    retryFirstComment,
    setEditingPostId,
  } = usePosts();
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const t = strings.phaseC;

  const failures = posts.flatMap((post) =>
    post.targets
      .filter(
        (target) =>
          target.status === "failed" || target.firstCommentStatus === "failed",
      )
      .map((target) => ({ post, target })),
  );
  if (failures.length === 0 && !notice) return null;

  const retry = async (
    postId: string,
    targetId: string,
    kind: "target" | "first_comment",
  ) => {
    setBusyId(targetId);
    try {
      const ok =
        kind === "target"
          ? await retryFailedTarget(postId, targetId)
          : await retryFirstComment(postId, targetId);
      if (ok) {
        setNotice(
          kind === "target" && approvalRequired && !canApprove
            ? t.failedRetryApproval
            : t.failedRetryQueued,
        );
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-red-200 bg-red-50 p-5 dark:border-red-800 dark:bg-red-950">
      <h2 className="text-lg font-semibold text-red-900 dark:text-red-100">
        ⚠️ {t.failedTitle} ({failures.length})
      </h2>
      <p className="mt-1 text-sm text-red-800 dark:text-red-200">{t.failedHint}</p>
      <ul className="mt-3 space-y-3">
        {failures.map(({ post, target }) => {
          const isFirstComment =
            target.status !== "failed" && target.firstCommentStatus === "failed";
          const rawError = isFirstComment
            ? target.firstCommentError
            : target.error;
          const explained = explainPlatformError(rawError, lang);
          return (
            <li
              key={target.id}
              className="rounded-xl border border-red-200 bg-white p-3 text-sm dark:border-red-800 dark:bg-slate-900"
            >
              <p className="font-medium text-slate-800 dark:text-slate-100">
                {DEMO_PLATFORM_LABELS[target.platform]}
                {isFirstComment ? ` · ${t.failedFirstComment}` : ""}:{" "}
                <span className="font-normal">{post.body.split("\n")[0].slice(0, 80)}</span>
              </p>
              <p className="mt-1 text-slate-700 dark:text-slate-200">
                {explained.message}
              </p>
              <p className="mt-1 text-slate-600 dark:text-slate-300">
                {explained.action}
              </p>
              {rawError && (
                <p className="mt-1 break-all text-xs text-slate-500 dark:text-slate-400">
                  {t.failedOriginalError}: {rawError}
                </p>
              )}
              {canEdit && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyId === target.id}
                    onClick={() =>
                      void retry(
                        post.id,
                        target.id,
                        isFirstComment ? "first_comment" : "target",
                      )
                    }
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {busyId === target.id ? t.failedRetrying : t.failedRetry}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPostId(post.id);
                      onNavigate?.("composer");
                    }}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {t.failedEditPost}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {notice && (
        <p role="status" className="mt-3 text-sm font-medium text-green-700 dark:text-green-300">
          {notice}
        </p>
      )}
    </section>
  );
}
