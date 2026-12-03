// Outbound webhooks — Settings section (Phase 11).
//
// Add/remove subscriptions, pick events, copy the signing secret
// (shown once, right after creation), view the delivery log and
// send a test event. Live mode talks to Supabase (migration 0017)
// and the scheduler Worker's POST /webhooks/test; demo mode keeps
// the same shapes in localStorage.
import { useCallback, useEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import { appMode, supabase } from "../lib/supabase";
import { Card } from "./ui";
import {
  WEBHOOK_EVENTS,
  createDemoWebhooksStore,
  createLiveWebhooksStore,
  isValidWebhookUrl,
  type WebhookDeliveryRow,
  type WebhookEvent,
  type WebhookSubscriptionRow,
  type WebhooksStore,
} from "../lib/webhooks";

const EVENT_LABEL_KEYS: Record<WebhookEvent, "eventPostPublished" | "eventPostFailed" | "eventInboxMessage"> = {
  "post.published": "eventPostPublished",
  "post.failed": "eventPostFailed",
  "inbox.message_received": "eventInboxMessage",
};

export function WebhooksSettings({ workspaceId }: { workspaceId: string | null }) {
  const { strings } = useSettings();
  const t = strings.webhooks;
  const [store] = useState<WebhooksStore | null>(() => {
    if (appMode === "live" && supabase) return createLiveWebhooksStore(supabase);
    if (typeof localStorage !== "undefined") return createDemoWebhooksStore(localStorage);
    return null;
  });
  const [subscriptions, setSubscriptions] = useState<WebhookSubscriptionRow[]>([]);
  const [deliveries, setDeliveries] = useState<Record<string, WebhookDeliveryRow[]>>({});
  const [openLogId, setOpenLogId] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState("");
  const [newEvents, setNewEvents] = useState<WebhookEvent[]>(["post.published", "post.failed"]);
  const [createdSecret, setCreatedSecret] = useState<{ id: string; secret: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!store || !workspaceId) {
      setSubscriptions([]);
      return;
    }
    try {
      setSubscriptions(await store.listSubscriptions(workspaceId));
    } catch {
      setMsg(t.loadFailed);
    }
  }, [store, workspaceId, t.loadFailed]);

  useEffect(() => {
    setCreatedSecret(null);
    setOpenLogId(null);
    setDeliveries({});
    void refresh();
  }, [refresh]);

  const toggleNewEvent = (event: WebhookEvent) => {
    setNewEvents((prev) =>
      prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event],
    );
  };

  const addSubscription = async () => {
    if (!store || !workspaceId || busy) return;
    if (!isValidWebhookUrl(newUrl)) {
      setMsg(t.urlInvalid);
      return;
    }
    if (newEvents.length === 0) {
      setMsg(t.pickOneEvent);
      return;
    }
    setBusy(true);
    setMsg("");
    try {
      const { subscription, secret } = await store.createSubscription(
        workspaceId,
        newUrl,
        newEvents,
      );
      setCreatedSecret({ id: subscription.id, secret });
      setNewUrl("");
      setMsg(t.added);
      await refresh();
    } catch {
      setMsg(t.addFailed);
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (sub: WebhookSubscriptionRow) => {
    if (!store) return;
    try {
      await store.updateSubscription(sub.id, { enabled: !sub.enabled });
      await refresh();
    } catch {
      setMsg(t.updateFailed);
    }
  };

  const removeSubscription = async (sub: WebhookSubscriptionRow) => {
    if (!store) return;
    try {
      await store.deleteSubscription(sub.id);
      setCreatedSecret((prev) => (prev?.id === sub.id ? null : prev));
      setDeliveries((prev) => {
        const next = { ...prev };
        delete next[sub.id];
        return next;
      });
      setMsg(t.deleted);
      await refresh();
    } catch {
      setMsg(t.deleteFailed);
    }
  };

  const toggleLog = async (sub: WebhookSubscriptionRow) => {
    if (openLogId === sub.id) {
      setOpenLogId(null);
      return;
    }
    setOpenLogId(sub.id);
    if (!store || deliveries[sub.id]) return;
    try {
      const rows = await store.listDeliveries(sub.id);
      setDeliveries((prev) => ({ ...prev, [sub.id]: rows }));
    } catch {
      setMsg(t.loadFailed);
    }
  };

  const testSend = async (sub: WebhookSubscriptionRow) => {
    if (!store || !workspaceId || testingId) return;
    setTestingId(sub.id);
    setMsg("");
    try {
      const result = await store.testSend(workspaceId, sub.id);
      setMsg(
        result.ok
          ? t.testOk.replace("{status}", String(result.httpStatus ?? "?"))
          : result.error ?? t.testFailed,
      );
      // The attempt is logged — reload the open log if shown.
      if (openLogId === sub.id) {
        const rows = await store.listDeliveries(sub.id);
        setDeliveries((prev) => ({ ...prev, [sub.id]: rows }));
      }
    } catch {
      setMsg(t.testFailed);
    } finally {
      setTestingId(null);
    }
  };

  const copySecret = async () => {
    if (!createdSecret) return;
    try {
      await navigator.clipboard.writeText(createdSecret.secret);
      setMsg(t.copied);
    } catch {
      // Clipboard blocked — the secret is still visible above.
    }
  };

  const eventLabel = (event: WebhookEvent) => t[EVENT_LABEL_KEYS[event]];

  return (
    <Card title={t.title} subtitle={t.subtitle}>
      {appMode === "demo" && (
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t.demoNote}</p>
      )}
      {!workspaceId ? (
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t.noWorkspace}</p>
      ) : (
        <>
          <div className="mt-3 space-y-2">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-200" htmlFor="webhook-url">
              {t.urlLabel}
            </label>
            <input
              id="webhook-url"
              type="url"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder={t.urlPlaceholder}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <fieldset>
              <legend className="text-xs font-medium text-slate-700 dark:text-slate-200">
                {t.eventsLabel}
              </legend>
              <div className="mt-1 flex flex-wrap gap-3">
                {WEBHOOK_EVENTS.map((event) => (
                  <label key={event} className="flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={newEvents.includes(event)}
                      onChange={() => toggleNewEvent(event)}
                    />
                    {eventLabel(event)}
                  </label>
                ))}
              </div>
            </fieldset>
            <button
              type="button"
              onClick={() => void addSubscription()}
              disabled={busy}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
            >
              {t.add}
            </button>
          </div>

          {createdSecret && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950">
              <p className="text-xs font-medium text-amber-800 dark:text-amber-200">{t.secretTitle}</p>
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t.secretNote}</p>
              <p className="mt-2 break-all font-mono text-xs text-slate-900 dark:text-slate-100">
                {createdSecret.secret}
              </p>
              <button
                type="button"
                onClick={() => void copySecret()}
                className="mt-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700"
              >
                {t.copySecret}
              </button>
            </div>
          )}

          {msg && (
            <p className="mt-3 text-xs text-slate-600 dark:text-slate-300" role="status">
              {msg}
            </p>
          )}

          <ul className="mt-4 space-y-3">
            {subscriptions.length === 0 ? (
              <li className="text-sm text-slate-500 dark:text-slate-400">{t.noSubscriptions}</li>
            ) : (
              subscriptions.map((sub) => (
                <li
                  key={sub.id}
                  className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="break-all text-sm font-medium text-slate-900 dark:text-slate-100">
                      {sub.url}
                    </span>
                    <span className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void toggleEnabled(sub)}
                        className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {sub.enabled ? t.enabled : t.disabled}
                      </button>
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {sub.events.map(eventLabel).join(" · ")}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void testSend(sub)}
                      disabled={testingId !== null}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-400"
                    >
                      {testingId === sub.id ? t.testing : t.testSend}
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleLog(sub)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {t.deliveriesTitle}
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeSubscription(sub)}
                      className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950"
                    >
                      {t.delete}
                    </button>
                  </div>
                  {openLogId === sub.id && (
                    <div className="mt-3">
                      {(deliveries[sub.id] ?? []).length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{t.noDeliveries}</p>
                      ) : (
                        <ul className="space-y-1">
                          {(deliveries[sub.id] ?? []).map((d) => (
                            <li
                              key={d.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-xs dark:bg-slate-800"
                            >
                              <span className="text-slate-700 dark:text-slate-200">
                                {d.event} ·{" "}
                                {d.httpStatus !== null ? `HTTP ${d.httpStatus}` : "—"} ·{" "}
                                {t.attempts}: {d.attempts}
                              </span>
                              <span
                                className={
                                  d.deliveredAt
                                    ? "font-medium text-green-700 dark:text-green-300"
                                    : "font-medium text-red-700 dark:text-red-300"
                                }
                              >
                                {d.deliveredAt ? t.statusDelivered : t.statusFailed}
                              </span>
                              {d.error && (
                                <span className="w-full text-slate-500 dark:text-slate-400">
                                  {d.error}
                                </span>
                              )}
                              <span className="w-full text-slate-400 dark:text-slate-500">
                                {new Date(d.createdAt).toLocaleString()}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              ))
            )}
          </ul>
        </>
      )}
    </Card>
  );
}
