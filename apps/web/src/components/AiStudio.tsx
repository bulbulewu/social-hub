// AI Studio section for the Composer (Phase 5, Prompt 5.1).
// Caption per platform (tone, length, language), hashtag suggestions,
// rewrite/shorten/expand, idea generator. With no Gemini key the
// buttons still work but every result is labelled demo — never a
// silent failure, never fake "AI" output.
import { useState } from "react";
import { useSettings } from "../lib/settings";
import { aiErrorMessage, useAi } from "../lib/ai";
import { DEMO_PLATFORM_LABELS, type DemoPlatform } from "../lib/demo";
import type { AiLength, AiTone } from "@social-hub/ai";

export function AiStudioSection({
  body,
  onUseText,
  onNavigateSettings,
}: {
  body: string;
  onUseText: (text: string) => void;
  onNavigateSettings: () => void;
}) {
  const { strings, lang } = useSettings();
  const { client, hasKey } = useAi();
  const [topic, setTopic] = useState("");
  const [platform, setPlatform] = useState<DemoPlatform>("facebook");
  const [tone, setTone] = useState<AiTone>("friendly");
  const [length, setLength] = useState<AiLength>("medium");
  const [result, setResult] = useState<{ text: string; source: "gemini" | "demo" } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<{ text: string; source: "gemini" | "demo" }>) => {
    setBusy(true);
    setError("");
    try {
      setResult(await fn());
    } catch (e) {
      setError(aiErrorMessage(e, strings.ai));
    } finally {
      setBusy(false);
    }
  };

  const needTopic = () => {
    if (!topic.trim()) {
      setError(strings.composer.draftEmpty);
      return false;
    }
    return true;
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.ai.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{strings.ai.subtitle}</p>

      {!hasKey && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <strong>{strings.ai.noKeyTitle}</strong>
          <p className="mt-1">{strings.ai.noKeyBody}</p>
          <p className="mt-1 text-xs">{strings.ai.demoNote}</p>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="mt-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white"
          >
            {strings.ai.goToSettings}
          </button>
        </div>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="ai-topic" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.ai.topic}
          </label>
          <input
            id="ai-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder={strings.ai.topicPlaceholder}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="ai-platform" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.ai.platform}
          </label>
          <select
            id="ai-platform"
            value={platform}
            onChange={(e) => setPlatform(e.target.value as DemoPlatform)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            {Object.entries(DEMO_PLATFORM_LABELS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ai-tone" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.ai.tone}
          </label>
          <select
            id="ai-tone"
            value={tone}
            onChange={(e) => setTone(e.target.value as AiTone)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            {(["friendly", "professional", "funny", "inspirational"] as const).map((t) => (
              <option key={t} value={t}>
                {strings.ai.tones[t]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ai-length" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.ai.length}
          </label>
          <select
            id="ai-length"
            value={length}
            onChange={(e) => setLength(e.target.value as AiLength)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            {(["short", "medium", "long"] as const).map((l) => (
              <option key={l} value={l}>
                {strings.ai.lengths[l]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!needTopic()) return;
            void run(() =>
              client.generateCaption({ platform, topic, tone, length, language: lang }),
            );
          }}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? strings.ai.generating : strings.ai.generate}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!needTopic()) return;
            void run(() => client.suggestHashtags(topic, platform, lang));
          }}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600"
        >
          {strings.ai.getHashtags}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!needTopic()) return;
            void run(() => client.generateIdeas(topic, 5, lang));
          }}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600"
        >
          {strings.ai.getIdeas}
        </button>
        <button
          type="button"
          disabled={busy || !body.trim()}
          onClick={() => void run(() => client.rewrite({ text: body, mode: "rewrite", language: lang }))}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600 disabled:opacity-50"
        >
          {strings.ai.rewrite}
        </button>
        <button
          type="button"
          disabled={busy || !body.trim()}
          onClick={() => void run(() => client.rewrite({ text: body, mode: "shorten", language: lang }))}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600 disabled:opacity-50"
        >
          {strings.ai.shorten}
        </button>
        <button
          type="button"
          disabled={busy || !body.trim()}
          onClick={() => void run(() => client.rewrite({ text: body, mode: "expand", language: lang }))}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium dark:border-slate-600 disabled:opacity-50"
        >
          {strings.ai.expand}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      )}

      {result && (
        <div className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm text-slate-800 dark:text-slate-100">{strings.ai.result}</strong>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                result.source === "demo"
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200"
                  : "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
              }`}
            >
              {result.source === "demo" ? strings.ai.demoResult : strings.common.live}
            </span>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-200">{result.text}</p>
          <button
            type="button"
            onClick={() => onUseText(result.text)}
            className="mt-3 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            {strings.ai.useText}
          </button>
        </div>
      )}
    </section>
  );
}
