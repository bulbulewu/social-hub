// Custom-domain help card (Phase 11): guidance only. The app performs no
// DNS change and no domain purchase — a custom domain is a Vercel
// deployment setting, documented in docs/CUSTOM_DOMAIN.md.
import type { Strings } from "../i18n";
import { CUSTOM_DOMAIN_DOCS_URL } from "../lib/appUrl";
import { Card } from "./ui";

export function CustomDomainCard({
  strings,
  appUrl,
}: {
  strings: Strings["customDomain"];
  appUrl: string;
}) {
  return (
    <Card title={strings.title} subtitle={strings.subtitle}>
      <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">{strings.intro}</p>
      <p className="mt-3 text-sm text-slate-700 dark:text-slate-200">
        {strings.currentUrlLabel}:{" "}
        <a
          href={appUrl}
          target="_blank"
          rel="noreferrer"
          className="font-medium break-all text-blue-600 hover:underline dark:text-blue-400"
        >
          {appUrl}
        </a>
      </p>
      <h4 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
        {strings.stepsTitle}
      </h4>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-slate-600 dark:text-slate-300">
        {strings.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <h4 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
        {strings.notDoneTitle}
      </h4>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{strings.notDoneNote}</p>
      <a
        href={CUSTOM_DOMAIN_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="mt-3 inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
      >
        {strings.docsLinkLabel}
      </a>
    </Card>
  );
}
