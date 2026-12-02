import { useSettings } from "../lib/settings";
import { useBranding } from "../lib/branding";
import { PAGE_ICONS, PAGE_IDS, type PageId } from "../lib/pages";

export function Sidebar({
  page,
  onNavigate,
  open,
  onClose,
}: {
  page: PageId;
  onNavigate: (page: PageId) => void;
  open: boolean;
  onClose: () => void;
}) {
  const { strings } = useSettings();
  const { effective } = useBranding();
  return (
    <>
      {open && (
        <button
          type="button"
          aria-label={strings.common.close}
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={onClose}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-label={effective.appName}
      >
        <div className="flex items-center gap-2 px-5 py-4">
          {effective.logoDataUrl ? (
            <img src={effective.logoDataUrl} alt="" className="h-9 w-9 rounded-lg object-contain" />
          ) : (
            <img src="/icon-192.png" alt="" className="h-9 w-9 rounded-lg" />
          )}
          <div>
            <p
              className="text-base font-bold text-slate-900 dark:text-slate-100"
              style={effective.isCustom ? { color: effective.primaryColor } : undefined}
            >
              {effective.appName}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{strings.appTagline}</p>
          </div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2">
          {PAGE_IDS.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                onNavigate(id);
                onClose();
              }}
              aria-current={page === id ? "page" : undefined}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                page === id
                  ? "bg-blue-600 text-white"
                  : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <span aria-hidden="true">{PAGE_ICONS[id]}</span>
              {strings.nav[id]}
            </button>
          ))}
        </nav>
        <p className="px-5 py-4 text-xs text-slate-400 dark:text-slate-500">{strings.footer.note}</p>
      </aside>
    </>
  );
}
