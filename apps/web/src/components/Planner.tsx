// 30-day Content Planner wizard (Phase 5, Prompt 5.2).
// Asks 5 questions (niche, audience, goals, platforms, posting
// frequency), calls Gemini with a JSON-schema response, shows a
// 30-day calendar preview the user can edit, then "Create all as
// drafts" creates 30 draft posts in the posts store.
import { useState } from "react";
import { generatePlan, planToDrafts, type PlanDay, type PlannerInput } from "@social-hub/ai";
import { useSettings } from "../lib/settings";
import { aiErrorMessage, useAi } from "../lib/ai";
import { usePosts } from "../lib/posts";
import { DEMO_PLATFORMS, DEMO_PLATFORM_LABELS, type DemoPlatform } from "../lib/demo";

function defaultStartDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function PlannerSection() {
  const { strings, lang } = useSettings();
  const { client, hasKey } = useAi();
  const { createPost, timezone } = usePosts();
  const [niche, setNiche] = useState("");
  const [audience, setAudience] = useState("");
  const [goals, setGoals] = useState("");
  const [platforms, setPlatforms] = useState<DemoPlatform[]>(["facebook"]);
  const [frequency, setFrequency] = useState(5);
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [days, setDays] = useState<PlanDay[] | null>(null);
  const [source, setSource] = useState<"gemini" | "demo" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);

  const togglePlatform = (p: DemoPlatform) =>
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  const buildPlan = async () => {
    const input: PlannerInput = {
      niche: niche.trim(),
      audience: audience.trim(),
      goals: goals.trim(),
      platforms,
      frequencyPerWeek: frequency,
      language: lang,
      startDate,
    };
    if (!input.niche || !input.audience || !input.goals || input.platforms.length === 0 || !input.startDate) {
      setError(strings.planner.invalidInput);
      return;
    }
    setBusy(true);
    setError("");
    setCreated(false);
    try {
      const plan = await generatePlan(client, input);
      setDays(plan.days);
      setSource(plan.source);
    } catch (e) {
      setError(aiErrorMessage(e, strings.ai) === strings.ai.genericError ? strings.planner.planError : aiErrorMessage(e, strings.ai));
    } finally {
      setBusy(false);
    }
  };

  const editDay = (day: number, patch: Partial<PlanDay>) =>
    setDays((prev) => prev?.map((d) => (d.day === day ? { ...d, ...patch } : d)) ?? null);

  const createAllDrafts = async () => {
    if (!days || days.length !== 30) return;
    setCreating(true);
    setError("");
    try {
      const drafts = planToDrafts(days, timezone);
      for (const d of drafts) {
        await createPost({ body: d.body, platforms: d.platforms as DemoPlatform[], media: [], scheduledAt: null }, false);
      }
      setCreated(true);
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.planner.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{strings.planner.subtitle}</p>
      {!hasKey && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{strings.ai.demoNote}</p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="planner-niche" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.niche}
          </label>
          <input
            id="planner-niche"
            value={niche}
            onChange={(e) => setNiche(e.target.value)}
            placeholder={strings.planner.nichePlaceholder}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="planner-audience" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.audience}
          </label>
          <input
            id="planner-audience"
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
            placeholder={strings.planner.audiencePlaceholder}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="planner-goals" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.goals}
          </label>
          <input
            id="planner-goals"
            value={goals}
            onChange={(e) => setGoals(e.target.value)}
            placeholder={strings.planner.goalsPlaceholder}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="planner-start" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.startDate}
          </label>
          <input
            id="planner-start"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="planner-freq" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.frequency}
          </label>
          <input
            id="planner-freq"
            type="number"
            min={1}
            max={7}
            value={frequency}
            onChange={(e) => setFrequency(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <p className="mt-1 text-xs text-slate-500">{frequency} {strings.planner.frequencyUnit}</p>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.planner.platforms}
          </legend>
          <div className="flex flex-wrap gap-2">
            {DEMO_PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => togglePlatform(p)}
                aria-pressed={platforms.includes(p)}
                className={`rounded-full border px-3 py-1.5 text-sm ${
                  platforms.includes(p)
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200"
                }`}
              >
                {DEMO_PLATFORM_LABELS[p]}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <button
        type="button"
        disabled={busy}
        onClick={() => void buildPlan()}
        className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {busy ? strings.planner.generatingPlan : strings.planner.generatePlan}
      </button>

      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      )}

      {days && (
        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.planner.preview} ({days.length})
            </h3>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                source === "demo"
                  ? "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200"
                  : "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
              }`}
            >
              {source === "demo" ? strings.planner.demoPlanNote : strings.common.live}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{strings.planner.editHint}</p>
          <ul className="mt-3 max-h-96 space-y-3 overflow-y-auto pr-1">
            {days.map((d) => (
              <li key={d.day} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {strings.planner.day} {d.day} · {d.date} · {strings.planner.bestTime} {d.bestTime} ·{" "}
                  {d.platforms.map((p) => DEMO_PLATFORM_LABELS[p as DemoPlatform]).join(", ")}
                </p>
                <label className="mt-2 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  {strings.planner.titleLabel}
                  <input
                    value={d.title}
                    onChange={(e) => editDay(d.day, { title: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                </label>
                <label className="mt-2 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  {strings.planner.captionLabel}
                  <textarea
                    value={d.caption}
                    onChange={(e) => editDay(d.day, { caption: e.target.value })}
                    rows={2}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                </label>
              </li>
            ))}
          </ul>
          <button
            type="button"
            disabled={creating}
            onClick={() => void createAllDrafts()}
            className="mt-4 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {creating ? strings.planner.creatingDrafts : strings.planner.createDrafts}
          </button>
          {created && (
            <p role="status" className="mt-3 text-sm text-green-700 dark:text-green-300">
              {strings.planner.createdDrafts}
            </p>
          )}
        </div>
      )}
      {!days && !error && (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{strings.planner.noPlan}</p>
      )}
    </section>
  );
}
