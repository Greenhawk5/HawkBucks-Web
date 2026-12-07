/**
 * Reminder notifications — canonical enable/disable/verify/sync state machine.
 *
 * Source of truth combines REAL browser state (Notification.permission +
 * active PushSubscription + key/expiry check), local opt-in preference,
 * and backend D1 status verification. Both WelcomeDialog and ReminderToggle
 * serialize through the shared module-level lock and receive same-tab sync events.
 */

import {
  SERVICE_WORKER_TIMEOUT_MS,
  getBrowserTimezone,
  getExistingPushSubscription,
  getPushPermission,
  isPushSupported,
  isTouchDevice,
  resolvePushRegistration,
  subscribeForPush,
  unsubscribeFromPush,
  withTimeout,
} from "@/lib/push-client";
import { NOTIFICATIONS_STORAGE_KEY, readStoredFlag, writeStoredFlag } from "@/lib/preferences";

type PushServerApi = {
  loadPushPublicKey: () => Promise<{ publicKey: string | null }>;
  subscribePush: (input: {
    data: {
      endpoint: string;
      p256dh: string;
      auth: string;
      language?: string;
      timezone?: string | null;
      expirationTime?: number | null;
    };
  }) => Promise<{ success?: boolean } | undefined>;
  unsubscribePush: (input: {
    data: { endpoint: string };
  }) => Promise<{ success?: boolean } | undefined>;
  checkPushStatus?: (input: { data: { endpoint: string } }) => Promise<
    | {
        success?: boolean;
        registered?: boolean;
        active?: boolean;
        staleVapidKey?: boolean;
      }
    | undefined
  >;
};

async function loadPushServerApi(): Promise<PushServerApi> {
  return import("@/services/push.loader");
}

export type ReminderState =
  "on" | "off" | "blocked" | "unsupported" | "pending" | "expired" | "loading";

export type ResolvedReminderState = Exclude<ReminderState, "loading">;

export type ReminderReason =
  | "enabled"
  | "disabled"
  | "blocked"
  | "unsupported"
  | "unsupportedInstallHint"
  | "permissionDismissed"
  | "setupFailed"
  | "expired"
  | "pending"
  | "disablePartial";

export type UnsupportedMessageKey = "unsupported" | "unsupportedInstallHint";

export function unsupportedMessageKey(): UnsupportedMessageKey {
  return isTouchDevice() ? "unsupportedInstallHint" : "unsupported";
}

export interface ReminderOutcome {
  ok: boolean;
  state: ResolvedReminderState;
  reason?: ReminderReason;
}

export interface ReminderStatus {
  state: ReminderState;
  /** Current browser PushSubscription endpoint (null when none). */
  endpoint: string | null;
  busy: boolean;
  /** Localize with `t("notifications.<messageKey>")`. */
  messageKey: "enabled" | "disabled" | "blocked" | "unsupported" | "pending" | "expired" | null;
  refresh: () => Promise<void>;
  enable: () => Promise<ReminderOutcome>;
  disable: () => Promise<ReminderOutcome>;
  toggle: () => Promise<ReminderOutcome>;
}

const listeners = new Set<(hint?: { pending?: boolean }) => void>();

export function subscribeReminderChanges(
  listener: (hint?: { pending?: boolean }) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyReminderChanges(hint?: { pending?: boolean }): void {
  for (const listener of listeners) {
    try {
      listener(hint);
    } catch {
      // Listener errors must not break state updates.
    }
  }
}

let inFlightMutation: Promise<unknown> | null = null;

async function serializeMutation<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlightMutation) {
    await inFlightMutation.catch(() => undefined);
  }
  const run = fn();
  inFlightMutation = run;
  try {
    return await run;
  } finally {
    if (inFlightMutation === run) inFlightMutation = null;
  }
}

async function getExistingEndpoint(): Promise<string | null> {
  try {
    const lookup = await resolvePushRegistration();
    if (lookup.kind !== "found") return null;
    const existing = await withTimeout(
      lookup.registration.pushManager.getSubscription(),
      SERVICE_WORKER_TIMEOUT_MS,
    );
    if (existing.timedOut) return null;
    return existing.value?.endpoint ?? null;
  } catch {
    return null;
  }
}

export async function resolveReminderState(options?: { verifyBackend?: boolean }): Promise<{
  state: ResolvedReminderState;
  endpoint: string | null;
  reason?: ReminderReason;
}> {
  if (typeof window === "undefined") return { state: "off", endpoint: null };
  if (!isPushSupported()) return { state: "unsupported", endpoint: null, reason: "unsupported" };
  const permission = await getPushPermission();
  const snapshot = await getExistingPushSubscription();
  const endpoint = snapshot ? snapshot.endpoint : await getExistingEndpoint();

  if (!endpoint) {
    return {
      state: permission === "denied" ? "blocked" : "off",
      endpoint: null,
      reason: permission === "denied" ? "blocked" : "disabled",
    };
  }

  if (snapshot?.expired) {
    return { state: "expired", endpoint, reason: "expired" };
  }

  const optedIn = readStoredFlag(NOTIFICATIONS_STORAGE_KEY, false);
  if (!optedIn) {
    return { state: "off", endpoint };
  }

  if (options?.verifyBackend) {
    try {
      const serverApi = await loadPushServerApi();
      const [keyRes, statusRes] = await Promise.all([
        serverApi.loadPushPublicKey().catch(() => ({ publicKey: null })),
        typeof serverApi.checkPushStatus === "function"
          ? serverApi.checkPushStatus({ data: { endpoint } }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (keyRes.publicKey && snapshot && !snapshot.matchesPublicKey(keyRes.publicKey)) {
        return { state: "expired", endpoint, reason: "expired" };
      }
      if (statusRes && statusRes.success) {
        if (!statusRes.registered || !statusRes.active || statusRes.staleVapidKey) {
          return { state: "expired", endpoint, reason: "expired" };
        }
      }
    } catch {
      // Transient backend lookup failure keeps local ON state rather than falsely wiping user intent.
    }
  }

  return { state: "on", endpoint, reason: "enabled" };
}

async function registerServiceWorker(): Promise<boolean> {
  if (typeof window !== "undefined" && "serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const PERMISSION_PROMPT_TIMEOUT_MS = 30000;

/** Canonical enable: permission (in user gesture) → SW → publicKey → subscribe → backend save. */
export async function enableReminderNotifications(
  language: string,
  options?: { permissionTimeoutMs?: number },
): Promise<{
  ok: boolean;
  endpoint: string | null;
  state: ResolvedReminderState;
  reason?: ReminderReason;
}> {
  return serializeMutation(async () => {
    if (!isPushSupported()) {
      return { ok: false, endpoint: null, state: "unsupported", reason: unsupportedMessageKey() };
    }
    const currentPermission = await getPushPermission();
    if (currentPermission === "denied") {
      return { ok: false, endpoint: null, state: "blocked", reason: "blocked" };
    }

    notifyReminderChanges({ pending: true });

    // Request permission immediately while user click gesture is still active,
    // bounded so suppressed/headless browser prompts cannot lock the button in pending.
    if (
      currentPermission === "default" &&
      typeof Notification !== "undefined" &&
      typeof Notification.requestPermission === "function"
    ) {
      const promptTimeout = options?.permissionTimeoutMs ?? PERMISSION_PROMPT_TIMEOUT_MS;
      const promptOutcome = await withTimeout(Notification.requestPermission(), promptTimeout);
      const promptResult = promptOutcome.timedOut ? "default" : promptOutcome.value;
      if (promptResult !== "granted") {
        const nextState = promptResult === "denied" ? "blocked" : "off";
        notifyReminderChanges();
        return {
          ok: false,
          endpoint: null,
          state: nextState,
          reason: promptResult === "denied" ? "blocked" : "permissionDismissed",
        };
      }
    }

    const registered = await registerServiceWorker();
    if (!registered) {
      notifyReminderChanges();
      return { ok: false, endpoint: null, state: "off", reason: "setupFailed" };
    }

    let serverApi: PushServerApi;
    try {
      serverApi = await loadPushServerApi();
    } catch {
      notifyReminderChanges();
      return { ok: false, endpoint: null, state: "off", reason: "setupFailed" };
    }

    let publicKey: string | null = null;
    try {
      ({ publicKey } = await serverApi.loadPushPublicKey());
    } catch {
      notifyReminderChanges();
      return { ok: false, endpoint: null, state: "off", reason: "setupFailed" };
    }
    if (!publicKey) {
      notifyReminderChanges();
      return { ok: false, endpoint: null, state: "unsupported", reason: unsupportedMessageKey() };
    }

    let sub: Awaited<ReturnType<typeof subscribeForPush>> = null;
    try {
      sub = await subscribeForPush({ publicKey, language });
    } catch {
      notifyReminderChanges();
      return { ok: false, endpoint: null, state: "off", reason: "setupFailed" };
    }
    if (!sub) {
      const permission = await getPushPermission();
      const blocked = permission === "denied";
      notifyReminderChanges();
      return {
        ok: false,
        endpoint: null,
        state: blocked ? "blocked" : "off",
        reason: blocked
          ? "blocked"
          : permission === "default"
            ? "permissionDismissed"
            : "setupFailed",
      };
    }

    let savedOk = false;
    try {
      const result = await serverApi.subscribePush({
        data: {
          endpoint: sub.endpoint,
          p256dh: sub.p256dh,
          auth: sub.auth,
          language,
          ...(sub.timezone ? { timezone: sub.timezone } : {}),
          ...(typeof sub.expirationTime === "number" ? { expirationTime: sub.expirationTime } : {}),
        },
      });
      savedOk = result?.success !== false;
    } catch {
      savedOk = false;
    }

    if (!savedOk) {
      // Never leave an unregistered newly created browser subscription dangling.
      if (sub.newlyCreated) {
        await sub.rollback();
      }
      writeStoredFlag(NOTIFICATIONS_STORAGE_KEY, false);
      notifyReminderChanges();
      return {
        ok: false,
        endpoint: sub.newlyCreated ? null : sub.endpoint,
        state: "off",
        reason: "setupFailed",
      };
    }

    writeStoredFlag(NOTIFICATIONS_STORAGE_KEY, true);
    notifyReminderChanges();
    return { ok: true, endpoint: sub.endpoint, state: "on", reason: "enabled" };
  });
}

/**
 * Canonical disable: unsubscribe the browser PushSubscription, then deactivate the server row.
 */
export async function disableReminderNotifications(): Promise<{
  ok: boolean;
  state: ResolvedReminderState;
  reason?: ReminderReason;
}> {
  return serializeMutation(async () => {
    const endpoint = await getExistingEndpoint();

    let browserOk = false;
    try {
      browserOk = await unsubscribeFromPush();
    } catch {
      browserOk = false;
    }
    if (!browserOk) {
      notifyReminderChanges();
      return { ok: false, state: "off", reason: "setupFailed" };
    }

    writeStoredFlag(NOTIFICATIONS_STORAGE_KEY, false);

    if (endpoint) {
      try {
        const { unsubscribePush } = await loadPushServerApi();
        const result = await unsubscribePush({ data: { endpoint } });
        if (result?.success === false) {
          notifyReminderChanges();
          return { ok: false, state: "off", reason: "disablePartial" };
        }
      } catch {
        notifyReminderChanges();
        return { ok: false, state: "off", reason: "disablePartial" };
      }
    }
    notifyReminderChanges();
    return { ok: true, state: "off", reason: "disabled" };
  });
}

/**
 * Silently updates the registered subscription's language & timezone when the user
 * changes site language while notifications are already enabled.
 */
export async function syncReminderSubscriptionLanguage(language: string): Promise<boolean> {
  if (typeof window === "undefined" || !isPushSupported()) return false;
  if (!readStoredFlag(NOTIFICATIONS_STORAGE_KEY, false)) return false;
  try {
    const snapshot = await getExistingPushSubscription();
    if (!snapshot || snapshot.expired) return false;
    const serverApi = await loadPushServerApi();
    const res = await serverApi.subscribePush({
      data: {
        endpoint: snapshot.endpoint,
        p256dh: snapshot.p256dh,
        auth: snapshot.auth,
        language,
        timezone: getBrowserTimezone(),
        expirationTime: snapshot.expirationTime,
      },
    });
    return res?.success !== false;
  } catch {
    return false;
  }
}
