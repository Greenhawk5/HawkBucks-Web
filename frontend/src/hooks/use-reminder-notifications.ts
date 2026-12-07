import * as React from "react";

import { NOTIFICATIONS_STORAGE_KEY, readStoredFlag } from "@/lib/preferences";
import {
  disableReminderNotifications,
  enableReminderNotifications,
  resolveReminderState,
  subscribeReminderChanges,
  type ReminderOutcome,
  type ReminderState,
  type ResolvedReminderState,
} from "@/lib/reminders";
import { useI18n } from "@/i18n";

/**
 * Shared reminder-notification state hook for Sidebar toggle, Mobile drawer toggle,
 * Welcome dialog, and Admin diagnostic card. Subscribes to same-tab updates,
 * SW pushsubscriptionchange messages, storage events, and focus reconciliation.
 */
export function useReminderNotifications() {
  const { currentLanguage } = useI18n();
  const [state, setState] = React.useState<ReminderState>("loading");
  const [endpoint, setEndpoint] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [messageKey, setMessageKey] = React.useState<
    "enabled" | "disabled" | "blocked" | "unsupported" | "pending" | "expired" | null
  >(null);

  const inFlight = React.useRef(false);
  const stateRef = React.useRef<ResolvedReminderState>("off");

  const applyResolved = React.useCallback(
    (resolved: { state: ResolvedReminderState; endpoint: string | null }) => {
      stateRef.current = resolved.state;
      setState(resolved.state);
      setEndpoint(resolved.endpoint);
      setMessageKey(
        resolved.state === "on"
          ? "enabled"
          : resolved.state === "blocked"
            ? "blocked"
            : resolved.state === "unsupported"
              ? "unsupported"
              : resolved.state === "expired"
                ? "expired"
                : resolved.state === "pending"
                  ? "pending"
                  : null,
      );
    },
    [],
  );

  const refresh = React.useCallback(
    async (verifyBackend = true) => {
      const local = await resolveReminderState({ verifyBackend: false });
      applyResolved(local);
      if (verifyBackend && local.state === "on" && local.endpoint) {
        const verified = await resolveReminderState({ verifyBackend: true });
        if (verified.state !== local.state) {
          applyResolved(verified);
        }
      }
    },
    [applyResolved],
  );

  React.useEffect(() => {
    void refresh(true);
  }, [refresh]);

  React.useEffect(() => {
    return subscribeReminderChanges((hint) => {
      if (hint?.pending) {
        setState("pending");
        setMessageKey("pending");
      } else {
        void refresh(false);
      }
    });
  }, [refresh]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === NOTIFICATIONS_STORAGE_KEY) void refresh(false);
    };
    const onFocus = () => {
      void refresh(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refresh(true);
    };
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "hawkbucks:push-subscription-changed") {
        void refresh(true);
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", onSwMessage);
    }
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onSwMessage);
      }
    };
  }, [refresh]);

  const enable = React.useCallback(async (): Promise<ReminderOutcome> => {
    if (inFlight.current) return { ok: false, state: stateRef.current, reason: "pending" };
    inFlight.current = true;
    setBusy(true);
    setState("pending");
    setMessageKey("pending");
    try {
      const result = await enableReminderNotifications(currentLanguage);
      const resolved = await resolveReminderState({ verifyBackend: false });
      applyResolved(resolved);
      return {
        ok: result.ok && resolved.state === "on",
        state: result.ok ? resolved.state : result.state,
        ...(result.reason ? { reason: result.reason } : {}),
      };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyResolved, currentLanguage]);

  const disable = React.useCallback(async (): Promise<ReminderOutcome> => {
    if (inFlight.current) return { ok: false, state: stateRef.current, reason: "pending" };
    inFlight.current = true;
    setBusy(true);
    try {
      const { ok, state: next, reason } = await disableReminderNotifications();
      const resolved = await resolveReminderState({ verifyBackend: false });
      applyResolved(resolved);
      if (ok) return { ok: true, state: resolved.state, ...(reason ? { reason } : {}) };
      setMessageKey(resolved.state === "on" ? "enabled" : "disabled");
      return { ok: false, state: next, ...(reason ? { reason } : {}) };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyResolved]);

  const toggle = React.useCallback(async (): Promise<ReminderOutcome> => {
    const current = await resolveReminderState();
    if (current.state === "on") return disable();
    return enable();
  }, [disable, enable]);

  return {
    state,
    endpoint,
    busy,
    messageKey,
    enabled: state === "on",
    ready: state !== "loading",
    storedOptIn: readStoredFlag(NOTIFICATIONS_STORAGE_KEY, false),
    refresh: () => refresh(true),
    enable,
    disable,
    toggle,
  };
}
