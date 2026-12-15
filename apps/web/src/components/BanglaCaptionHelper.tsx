// Bangla AI caption helper (v0.4.0 Phase 3, spec item 8).
//
// Title/link (+ existing composer text) -> Gemini (user's own
// free BYOK key) -> Bangla caption + exactly 5 hashtags + one
// comment question, shown as editable fields. Inserting only
// fills the composer text; generation/insert NEVER schedules or
// publishes — the normal Schedule + approval flow still applies.
// No key = honest setup message, no fake generated text.
import { useState } from "react";
import {
  banglaCaptionInsertText,
  GeminiError,
  type BanglaCaptionBundle,
} from "@social-hub/ai";
import { useSettings } from "../lib/settings";
import { aiErrorMessage, useAi } from "../lib/ai";

export function BanglaCaptionHelper({
  body,
  platform,
  onInsert,
}: {
  body: string;
  platform?: string;
  onInsert: (text: string) => void;
}) {
  const { strings } = useSettings();
  const t = strings.phase3;
  const { client, hasKey, loading } = useAi();
  const [title, setTitle] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bundle, setBundle] = useState<BanglaCaptionBundle | null>(null);
  const [caption, setCaption] = useState("");
  const [hashtags, setHashtags] = useState("");
  const [question, setQuestion] = useState("");

  const generate = async () => {
    setError("");
    if (!title.trim() && !link.trim() && !body.trim()) {
      setError(t.captionNeedInput);
      return;
    }
    if (!hasKey) {
      setError(t.captionNoKey);
      return;
    }
    setBusy(true);
    try {
      const result = await client.generateBanglaCaptionBundle({
        title: title.trim() || undefined,
        link: link.trim() || undefined,
        existingText: body.trim() || undefined,
        platform,
      });
      setBundle(result);
      setCaption(result.caption);
      setHashtags(result.hashtags.join(" "));
      setQuestion(result.question);
    } catch (e) {
      if (e instanceof GeminiError && e.kind === "no_key") {
        setError(t.captionNoKey);
      } else if (e instanceof GeminiError && e.kind === "invalid_input") {
        setError(t.captionNeedInput);
      } else {
        setError(
          t.captionError.replace(
            "{error}",
            aiErrorMessage(e, strings.ai),
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const parsedHashtags = hashtags.match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  const insert = () => {
    if (parsedHashtags.length !== 5) {
      setError(
        t.captionHashtagCount.replace("{count}", String(parsedHashtags.length)),
      );
      return;
    }
    if (!caption.trim() || !question.trim()) return;
    onInsert(
      banglaCaptionInsertText({
        caption: caption.trim(),
        hashtags: parsedHashtags,
        question: question.trim(),
      }),
    );
    setError("");
  };

  const inputClass =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {t.captionTitle}
      </h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        {t.captionSubtitle}
      </p>
      {!loading && !hasKey && (
        <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">
          {t.captionNoKey}
        </p>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
          {t.captionTitleInput}
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={`${inputClass} mt-1`}
          />
        </label>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
          {t.captionLinkInput}
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            inputMode="url"
            className={`${inputClass} mt-1`}
          />
        </label>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void generate()}
        className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
      >
        {busy ? t.captionGenerating : t.captionGenerate}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {bundle && (
        <div className="mt-4 space-y-3">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
            {t.captionResultCaption}
            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={3}
              className={`${inputClass} mt-1`}
            />
          </label>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
            {t.captionResultQuestion}
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              className={`${inputClass} mt-1`}
            />
          </label>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
            {t.captionResultHashtags}
            <input
              value={hashtags}
              onChange={(e) => setHashtags(e.target.value)}
              className={`${inputClass} mt-1`}
            />
          </label>
          <button
            type="button"
            onClick={insert}
            className="rounded-lg border border-blue-600 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950"
          >
            {t.captionInsert}
          </button>
        </div>
      )}
    </section>
  );
}
