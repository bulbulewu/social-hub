// Public landing page.
//
// Rendered at / with NO login, NO sidebar and NO app chrome — the
// same pattern as /privacy and /terms (see App.tsx). Only signed-out
// visitors see it; signed-in users go straight to the app. All UI
// text lives in the i18n bundles (strings.landing) — nothing is
// hardcoded here, per the repo rule.
import { useSettings } from "../lib/settings";

export function LandingPage() {
  const { strings, lang, setLang } = useSettings();
  const t = strings.landing;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-4">
        <p className="shrink-0 text-lg font-bold">{strings.appName}</p>
        <div className="flex shrink-0 items-center gap-2">
          <div
            className="flex shrink-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700"
            role="group"
            aria-label={strings.language.label}
          >
            <button
              type="button"
              onClick={() => setLang("bn")}
              aria-pressed={lang === "bn"}
              className={
                lang === "bn"
                  ? "whitespace-nowrap bg-slate-900 px-2.5 py-1.5 text-sm font-medium text-white sm:px-3 dark:bg-white dark:text-slate-900"
                  : "whitespace-nowrap bg-white px-2.5 py-1.5 text-sm text-slate-600 sm:px-3 dark:bg-slate-900 dark:text-slate-300"
              }
            >
              {strings.language.bangla}
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              aria-pressed={lang === "en"}
              className={
                lang === "en"
                  ? "whitespace-nowrap bg-slate-900 px-2.5 py-1.5 text-sm font-medium text-white sm:px-3 dark:bg-white dark:text-slate-900"
                  : "whitespace-nowrap bg-white px-2.5 py-1.5 text-sm text-slate-600 sm:px-3 dark:bg-slate-900 dark:text-slate-300"
              }
            >
              {strings.language.english}
            </button>
          </div>
          <a
            href="/login"
            className="shrink-0 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white sm:px-4 dark:bg-white dark:text-slate-900"
          >
            {t.signIn}
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pb-16">
        <section className="py-10 text-center sm:py-16">
          <p className="text-sm font-semibold text-slate-500">{t.eyebrow}</p>
          <h1 className="mx-auto mt-3 max-w-2xl text-3xl font-bold leading-tight sm:text-5xl">
            {t.title}
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base text-slate-600 sm:text-lg dark:text-slate-300">
            {t.subtitle}
          </p>
          <a
            href="/login"
            className="mt-8 inline-block rounded-lg bg-slate-900 px-6 py-3 text-base font-medium text-white dark:bg-white dark:text-slate-900"
          >
            {t.signIn}
          </a>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-xl font-bold">{t.platformsTitle}</h2>
          <p className="mt-1 text-sm text-slate-500">{t.platformsNote}</p>
          <ul className="mt-5 flex flex-wrap gap-2">
            {t.platforms.map((platform) => (
              <li
                key={platform}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                {platform}
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8">
          <h2 className="text-xl font-bold">{t.featuresTitle}</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {t.features.map((feature) => (
              <article
                key={feature.title}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <h3 className="font-semibold">{feature.title}</h3>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  {feature.description}
                </p>
              </article>
            ))}
          </div>
        </section>

        <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-xl font-bold">{t.priceTitle}</h2>
          <p className="mt-3 text-4xl font-bold">{t.priceAmount}</p>
          <p className="mt-2 text-sm text-slate-500">{t.priceNote}</p>
          <h3 className="mt-8 font-semibold">{t.paymentTitle}</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-600 dark:text-slate-300">
            {t.paymentNote}
          </p>
          <a
            href={`mailto:${t.contactEmail}`}
            className="mt-4 inline-block rounded-lg bg-slate-900 px-6 py-3 text-base font-medium text-white dark:bg-white dark:text-slate-900"
          >
            {t.contactLabel}: {t.contactEmail}
          </a>
          <p className="mx-auto mt-8 max-w-xl text-xs text-slate-500">
            {t.honestNote}
          </p>
        </section>
      </main>

      <footer className="border-t border-slate-200 py-6 text-center text-sm dark:border-slate-800">
        <a href="/privacy" className="text-slate-600 underline dark:text-slate-300">
          {t.privacy}
        </a>
        <span className="mx-3 text-slate-300 dark:text-slate-600">|</span>
        <a href="/terms" className="text-slate-600 underline dark:text-slate-300">
          {t.terms}
        </a>
      </footer>
    </div>
  );
}
