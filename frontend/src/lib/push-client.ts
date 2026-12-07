/**
 * Web Push client helpers (browser-only, SSR-safe by guards).
 *
 * No module-scope browser access. Every function returns early when the
 * required API is unavailable. Permission is requested ONLY from an explicit
 * user gesture (WelcomeDialog Enable Reminders / sidebar ReminderToggle) and
 * immediately on click when Notification.permission === "default".
 * VAPID public key is fetched through the server-function boundary.
 */

import { parseLanguage } from "@/lib/preferences";

export type PushSupport = "supported" | "unsupported";

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  } catch {
    return false;
  }
}

export function isTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return typeof navigator.maxTouchPoints === "number"
      ? navigator.maxTouchPoints > 0
      : "ontouchstart" in window;
  } catch {
    return false;
  }
}

export function getBrowserTimezone(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && tz.trim() ? tz.trim() : null;
  } catch {
    return null;
  }
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), ms);
      }),
    ]);
  } catch {
    return { timedOut: true };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const SERVICE_WORKER_TIMEOUT_MS = 5000;

export type PushRegistrationLookup =
  | { kind: "found"; registration: ServiceWorkerRegistration }
  | { kind: "absent" }
  | { kind: "failed" };

export async function resolvePushRegistration(): Promise<PushRegistrationLookup> {
  if (typeof window === "undefined" || !isPushSupported()) return { kind: "absent" };
  try {
    const lookup = await withTimeout(
      navigator.serviceWorker.getRegistration(),
      SERVICE_WORKER_TIMEOUT_MS,
    );
    if (lookup.timedOut) return { kind: "failed" };
    return lookup.value ? { kind: "found", registration: lookup.value } : { kind: "absent" };
  } catch {
    return { kind: "failed" };
  }
}

function base64UrlToUint8Array(base64: string): Uint8Array {
  const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bufferMatchesPublicKey(
  appServerKey: ArrayBuffer | ArrayBufferView | null | undefined,
  publicKey: string,
): boolean {
  if (!appServerKey || !publicKey) return true;
  try {
    const actual =
      appServerKey instanceof ArrayBuffer
        ? new Uint8Array(appServerKey)
        : new Uint8Array(appServerKey.buffer, appServerKey.byteOffset, appServerKey.byteLength);
    const expected = base64UrlToUint8Array(publicKey);
    if (actual.length !== expected.length) return false;
    for (let i = 0; i < actual.length; i += 1) {
      if (actual[i] !== expected[i]) return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function isSubscriptionExpired(
  subscription: { expirationTime?: number | null } | null | undefined,
  nowMs = Date.now(),
): boolean {
  const exp = subscription?.expirationTime;
  return typeof exp === "number" && Number.isFinite(exp) && exp > 0 && exp <= nowMs + 60_000;
}

export async function getPushPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

export interface BrowserSubscriptionSnapshot {
  endpoint: string;
  p256dh: string;
  auth: string;
  expirationTime: number | null;
  applicationServerKey: ArrayBuffer | ArrayBufferView | null;
  expired: boolean;
  matchesPublicKey: (publicKey: string) => boolean;
}

export async function getExistingPushSubscription(): Promise<BrowserSubscriptionSnapshot | null> {
  if (!isPushSupported()) return null;
  try {
    const lookup = await resolvePushRegistration();
    if (lookup.kind !== "found") return null;
    const subLookup = await withTimeout(
      lookup.registration.pushManager.getSubscription(),
      SERVICE_WORKER_TIMEOUT_MS,
    );
    if (subLookup.timedOut || !subLookup.value) return null;
    const sub = subLookup.value;
    const json = sub.toJSON();
    const keys = json.keys as Record<string, string | undefined> | undefined;
    const p256dh = keys?.["p256dh"];
    const auth = keys?.["auth"];
    if (!json.endpoint || !p256dh || !auth) return null;
    const expirationTime =
      typeof sub.expirationTime === "number" && Number.isFinite(sub.expirationTime)
        ? sub.expirationTime
        : typeof json.expirationTime === "number" && Number.isFinite(json.expirationTime)
          ? json.expirationTime
          : null;
    const appKey = sub.options?.applicationServerKey ?? null;
    return {
      endpoint: json.endpoint,
      p256dh,
      auth,
      expirationTime,
      applicationServerKey: appKey,
      expired: isSubscriptionExpired({ expirationTime }),
      matchesPublicKey: (publicKey: string) => bufferMatchesPublicKey(appKey, publicKey),
    };
  } catch {
    return null;
  }
}

export interface SubscribePushResult {
  endpoint: string;
  p256dh: string;
  auth: string;
  expirationTime: number | null;
  timezone: string | null;
  newlyCreated: boolean;
  rollback: () => Promise<void>;
}

export async function subscribeForPush(options: {
  publicKey: string;
  language: string;
}): Promise<SubscribePushResult | null> {
  if (!isPushSupported()) return null;

  // Request permission synchronously relative to click handler before awaiting SW/network work.
  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }
  if (permission !== "granted") return null;

  const ready = await withTimeout(navigator.serviceWorker.ready, SERVICE_WORKER_TIMEOUT_MS);
  if (ready.timedOut) return null;
  const registration = ready.value;

  const existingLookup = await withTimeout(
    registration.pushManager.getSubscription(),
    SERVICE_WORKER_TIMEOUT_MS,
  );
  const timezone = getBrowserTimezone();

  if (!existingLookup.timedOut && existingLookup.value) {
    const existing = existingLookup.value;
    const json = existing.toJSON();
    const keys = json.keys as Record<string, string | undefined> | undefined;
    const p256dh = keys?.["p256dh"];
    const auth = keys?.["auth"];
    const expired = isSubscriptionExpired(existing);
    const keyMatches = bufferMatchesPublicKey(
      existing.options?.applicationServerKey,
      options.publicKey,
    );

    if (!expired && keyMatches && json.endpoint && p256dh && auth) {
      return {
        endpoint: json.endpoint,
        p256dh,
        auth,
        expirationTime:
          typeof existing.expirationTime === "number" ? existing.expirationTime : null,
        timezone,
        newlyCreated: false,
        rollback: async () => undefined,
      };
    }

    // Expired or bound to rotated VAPID key: clear stale browser subscription before creating fresh one.
    await existing.unsubscribe().catch(() => false);
  }

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToUint8Array(options.publicKey).buffer as ArrayBuffer,
  });
  const json = subscription.toJSON();
  const keys = json.keys as Record<string, string | undefined> | undefined;
  const p256dh = keys?.["p256dh"];
  const auth = keys?.["auth"];
  if (!json.endpoint || !p256dh || !auth) return null;
  void parseLanguage;
  void options.language;
  return {
    endpoint: json.endpoint,
    p256dh,
    auth,
    expirationTime:
      typeof subscription.expirationTime === "number" ? subscription.expirationTime : null,
    timezone,
    newlyCreated: true,
    rollback: async () => {
      await subscription.unsubscribe().catch(() => false);
    },
  };
}

export async function unsubscribeFromPush(): Promise<boolean> {
  if (!isPushSupported()) return true;
  try {
    const lookup = await resolvePushRegistration();
    if (lookup.kind === "failed") return false;
    if (lookup.kind === "absent") return true;
    const existing = await withTimeout(
      lookup.registration.pushManager.getSubscription(),
      SERVICE_WORKER_TIMEOUT_MS,
    );
    if (existing.timedOut) return false;
    if (!existing.value) return true;
    return await existing.value.unsubscribe();
  } catch {
    return false;
  }
}
