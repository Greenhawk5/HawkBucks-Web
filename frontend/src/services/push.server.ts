/**
 * SERVER-ONLY push transport. Never imported by browser code.
 * Forwards subscription management and diagnostics to the Worker via HAWKBUCKS_API.
 */
import "@tanstack/react-start/server-only";

import { getHawkbucksApiBinding } from "./missions.server";

const ORIGIN = "https://hawkbucks-worker.internal";

async function callPush(path: string, init?: RequestInit): Promise<Response> {
  const binding = getHawkbucksApiBinding();
  return binding.fetch(new Request(`${ORIGIN}${path}`, init));
}

export async function fetchPushPublicKeyServer(): Promise<{
  publicKey: string | null;
  keyHash?: string | null;
}> {
  const res = await callPush("/api/push/public-key", { headers: { accept: "application/json" } });
  if (!res.ok) return { publicKey: null };
  const data = (await res.json()) as { publicKey?: string; keyHash?: string };
  return {
    publicKey: typeof data.publicKey === "string" ? data.publicKey : null,
    ...(typeof data.keyHash === "string" ? { keyHash: data.keyHash } : {}),
  };
}

export async function subscribePushServer(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  language?: string;
  timezone?: string | null;
  expirationTime?: number | null;
}): Promise<{ success: boolean; status?: number }> {
  const res = await callPush("/api/push/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      subscription: {
        endpoint: input.endpoint,
        keys: { p256dh: input.p256dh, auth: input.auth },
        language: input.language ?? "en",
        ...(typeof input.timezone === "string" && input.timezone
          ? { timezone: input.timezone }
          : {}),
        ...(typeof input.expirationTime === "number" && Number.isFinite(input.expirationTime)
          ? { expirationTime: input.expirationTime }
          : {}),
      },
    }),
  });
  return { success: res.ok, status: res.status };
}

export async function unsubscribePushServer(input: {
  endpoint: string;
}): Promise<{ success: boolean }> {
  const res = await callPush("/api/push/unsubscribe", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ endpoint: input.endpoint }),
  });
  return { success: res.ok };
}

export interface PushStatusResult {
  success: boolean;
  registered: boolean;
  active: boolean;
  staleVapidKey: boolean;
  language?: string;
  timezone?: string | null;
  lastDeliveredAt?: string | null;
  lastErrorStatus?: number | null;
  deactivatedReason?: string | null;
}

export async function checkPushStatusServer(input: {
  endpoint: string;
}): Promise<PushStatusResult> {
  const res = await callPush("/api/push/status", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ endpoint: input.endpoint }),
  });
  if (!res.ok) {
    return { success: false, registered: false, active: false, staleVapidKey: false };
  }
  const data = (await res.json()) as Partial<PushStatusResult>;
  return {
    success: data.success === true,
    registered: data.registered === true,
    active: data.active === true,
    staleVapidKey: data.staleVapidKey === true,
    ...(typeof data.language === "string" ? { language: data.language } : {}),
    ...(data.timezone !== undefined ? { timezone: data.timezone } : {}),
    ...(data.lastDeliveredAt !== undefined ? { lastDeliveredAt: data.lastDeliveredAt } : {}),
    ...(data.lastErrorStatus !== undefined ? { lastErrorStatus: data.lastErrorStatus } : {}),
    ...(data.deactivatedReason !== undefined ? { deactivatedReason: data.deactivatedReason } : {}),
  };
}

export interface PushDiagnosticsSummary {
  success: boolean;
  vapidConfigured: boolean;
  vapidKeyMatch: boolean;
  vapidReason: string | null;
  vapidKeyHash: string | null;
  pipelineMigrated: boolean;
  subscriptions: {
    active: number;
    inactive: number;
    failingActive: number;
  };
  deliveries: {
    pendingOrRetry: number;
    totalSent: number;
    totalPermanentFailures: number;
  };
  recentJobs: Array<{
    id: string;
    mission_date_utc: string;
    mission_count: number;
    total_vbucks: number;
    status: string;
    target_count: number;
    sent_count: number;
    failed_count: number;
    permanent_failed_count: number;
    last_error: string | null;
    created_at: string;
    completed_at: string | null;
  }>;
}

export async function fetchPushDiagnosticsServer(): Promise<PushDiagnosticsSummary | null> {
  const res = await callPush("/api/push/diagnostics", {
    headers: { accept: "application/json" },
  });
  if (!res.ok) return null;
  return (await res.json()) as PushDiagnosticsSummary;
}

/**
 * Admin-only diagnostic test push.
 * Returns the Worker's delivery verdict without modifying the scheduled WebBox slot.
 */
export async function sendTestPushServer(input: { endpoint: string }): Promise<{
  success: boolean;
  delivered: boolean;
  status: number;
  message?: string;
}> {
  const res = await callPush("/api/push/test", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ endpoint: input.endpoint }),
  });
  if (!res.ok) {
    return { success: false, delivered: false, status: res.status };
  }
  const data = (await res.json()) as {
    success?: boolean;
    delivered?: boolean;
    status?: number;
    message?: string;
  };
  return {
    success: data.success === true,
    delivered: data.delivered === true,
    status: typeof data.status === "number" ? data.status : 0,
    ...(typeof data.message === "string" ? { message: data.message } : {}),
  };
}

export interface IsolatedTestMissionResult {
  success: boolean;
  delivered: boolean;
  deduplicated: boolean;
  status: number;
  jobId?: string | null;
  jobStatus?: string | null;
  deliveryId?: string | null;
  deliveryStatus?: string | null;
  targetCount?: number;
  sentCount?: number;
  failedCount?: number;
  testDateKey?: string;
  scenarioKey?: string;
  subscriptionTag?: string;
  message?: string;
}

/**
 * Admin-only isolated Mission notification pipeline test.
 * Runs the production job/delivery pipeline strictly for the admin's own
 * active subscription endpoint without writing fake Missions to KV or touching
 * ordinary users.
 */
export async function sendIsolatedTestMissionServer(input: {
  endpoint: string;
  scenarioKey?: string;
}): Promise<IsolatedTestMissionResult> {
  const res = await callPush("/api/push/test-mission", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      endpoint: input.endpoint,
      ...(typeof input.scenarioKey === "string" && input.scenarioKey
        ? { scenarioKey: input.scenarioKey }
        : {}),
    }),
  });
  if (!res.ok) {
    return {
      success: false,
      delivered: false,
      deduplicated: false,
      status: res.status,
      message: `Worker responded HTTP ${res.status}.`,
    };
  }
  const data = (await res.json()) as Partial<IsolatedTestMissionResult>;
  return {
    success: data.success === true,
    delivered: data.delivered === true,
    deduplicated: data.deduplicated === true,
    status: typeof data.status === "number" ? data.status : 0,
    ...(data.jobId !== undefined ? { jobId: data.jobId } : {}),
    ...(data.jobStatus !== undefined ? { jobStatus: data.jobStatus } : {}),
    ...(data.deliveryId !== undefined ? { deliveryId: data.deliveryId } : {}),
    ...(data.deliveryStatus !== undefined ? { deliveryStatus: data.deliveryStatus } : {}),
    ...(typeof data.targetCount === "number" ? { targetCount: data.targetCount } : {}),
    ...(typeof data.sentCount === "number" ? { sentCount: data.sentCount } : {}),
    ...(typeof data.failedCount === "number" ? { failedCount: data.failedCount } : {}),
    ...(typeof data.testDateKey === "string" ? { testDateKey: data.testDateKey } : {}),
    ...(typeof data.scenarioKey === "string" ? { scenarioKey: data.scenarioKey } : {}),
    ...(typeof data.subscriptionTag === "string" ? { subscriptionTag: data.subscriptionTag } : {}),
    ...(typeof data.message === "string" ? { message: data.message } : {}),
  };
}
