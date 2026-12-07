// Web Push infrastructure: validation, D1 storage, VAPID verification & ES256 signing,
// RFC 8291 aes128gcm encryption, dynamic mission payloads, durable job/delivery tracking,
// bounded-concurrency fanout, backoff retries, and diagnostics.
// Trust model: no user accounts. Browser explicitly opts in; every field is untrusted input
// validated server-side. Row id = SHA-256(endpoint). VAPID private material never leaves Worker.

export const PUSH_MAX_ENDPOINT_LENGTH = 2048;
export const PUSH_MAX_KEY_CHARS = 512;
export const PUSH_MAX_PLAINTEXT_BYTES = 3993;

// A subscription is deactivated after this many consecutive failing UTC days.
export const PUSH_FAIL_DEACTIVATE_THRESHOLD = 7;

// Bound outbound subrequests per scheduled cron execution so Cloudflare Worker
// subrequest & wall-clock budgets are respected even at larger subscriber counts.
export const PUSH_DELIVERY_BATCH_LIMIT = 40;
export const PUSH_DELIVERY_CONCURRENCY = 5;
export const PUSH_FETCH_TIMEOUT_MS = 10000;
export const PUSH_TEST_TIMEOUT_MS = 10000;
export const PUSH_MIN_RETRY_AFTER_MS = 30 * 1000;
export const PUSH_MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
export const RETRY_BACKOFF_MINUTES = [15, 30, 60, 180, 360];

export const SUPPORTED_PUSH_LANGUAGES = [
  'en', 'es', 'fr', 'ru', 'de', 'pt', 'zh', 'ar-SA', 'fa-IR',
];

export function pushTimestamp(date = new Date()) {
  return date.toISOString();
}

// Structured, secret-free push logging. Never receives endpoints, keys,
// or credentials — only event names, counts, statuses, and 8-char prefixes.
export function logPushEvent(event, fields = {}) {
  try {
    console.log(JSON.stringify({ scope: "push", event, ...fields }));
  } catch {
    // Logging must never fail the cron tick.
  }
}

/** Safe subscription identifier for logs: 8-char prefix of the id. */
export function subscriptionTag(id) {
  return typeof id === 'string' && id.length >= 8 ? id.slice(0, 8) : 'unknown';
}

export function isSupportedPushLanguage(value) {
  return SUPPORTED_PUSH_LANGUAGES.includes(value);
}

export function isValidIanaTimezone(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return false;
  return /^(?:UTC|GMT|Etc\/(?:UTC|GMT(?:[+-]\d{1,2})?)|[A-Z][A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(
    trimmed,
  );
}

export function localizedMissionsPath(language) {
  return isSupportedPushLanguage(language) && language !== 'en'
    ? `/${language}/vbucks-missions`
    : '/vbucks-missions';
}

// Notification copy for all 9 supported locales.
// Every locale preserves literal "V-Bucks" (brand term, never translated), keeps fallback
// title/body synchronized with public/sw.js, and provides dynamic single/multi mission formatters.
export const PUSH_STRINGS = {
  en: {
    title: 'V-Bucks missions are available!',
    body: 'Check them out.',
    cta: 'View Mission',
    viewMissionsCta: 'View Missions',
    moreSuffix: (n) => `+${n} more`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks in ${count} Missions!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  es: {
    title: '¡Las misiones de V-Bucks están disponibles!',
    body: 'Échales un vistazo.',
    cta: 'Ver misión',
    viewMissionsCta: 'Ver misiones',
    moreSuffix: (n) => `+${n} más`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `¡${total} V-Bucks en ${count} misiones!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  fr: {
    title: 'Les missions V-Bucks sont disponibles !',
    body: 'Jetez-y un œil.',
    cta: 'Voir la mission',
    viewMissionsCta: 'Voir les missions',
    moreSuffix: (n) => `+${n} autres`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks dans ${count} missions !`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  ru: {
    title: 'Миссии V-Bucks доступны!',
    body: 'Загляните и посмотрите.',
    cta: 'Открыть миссию',
    viewMissionsCta: 'Смотреть миссии',
    moreSuffix: (n) => `и ещё ${n}`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks в ${count} миссиях!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  de: {
    title: 'V-Bucks-Missionen sind verfügbar!',
    body: 'Schau sie dir an.',
    cta: 'Mission ansehen',
    viewMissionsCta: 'Missionen ansehen',
    moreSuffix: (n) => `+${n} weitere`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks in ${count} Missionen!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  pt: {
    title: 'Missões de V-Bucks disponíveis!',
    body: 'Dê uma olhada.',
    cta: 'Ver missão',
    viewMissionsCta: 'Ver missões',
    moreSuffix: (n) => `+${n} mais`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks em ${count} missões!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  zh: {
    title: 'V-Bucks 任务已上线！',
    body: '快来看看吧。',
    cta: '查看任务',
    viewMissionsCta: '查看任务',
    moreSuffix: (n) => `另含 ${n} 个`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${count} 个任务共 ${total} V-Bucks！`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  'ar-SA': {
    title: 'مهام V-Bucks متاحة!',
    body: 'تفضل بالاطلاع عليها.',
    cta: 'عرض المهمة',
    viewMissionsCta: 'عرض المهام',
    moreSuffix: (n) => `+${n} أخرى`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks في ${count} مهام!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
  'fa-IR': {
    title: 'مأموریت‌های V-Bucks در دسترس است!',
    body: 'نگاهی بیندازید.',
    cta: 'مشاهده مأموریت',
    viewMissionsCta: 'مشاهده مأموریت‌ها',
    moreSuffix: (n) => `و ${n} مورد دیگر`,
    singleTitle: (reward, name) => `${reward} V-Bucks — ${name}`,
    singleBody: (location, cta) => `${location} • ${cta}`,
    multiTitle: (total, count) => `${total} V-Bucks در ${count} مأموریت!`,
    multiBody: (summary, cta) => `${summary} • ${cta}`,
  },
};

export function pushStringsFor(language) {
  return PUSH_STRINGS[isSupportedPushLanguage(language) ? language : 'en'];
}

export function base64UrlToBytes(value) {
  const normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Uint8Array.from(Buffer.from(padded, 'base64'));
  }
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(binary, 'binary').toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function truncateText(text, maxChars) {
  const s = String(text ?? '').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function sanitizeErrorSnippet(text, maxChars = 180) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxChars);
}

// Validate untrusted browser subscription JSON. Returns sanitized record or
// null. Never throws for malformed input.
export function validatePushSubscription(input) {
  if (!input || typeof input !== 'object') return null;
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  const keys = input.keys && typeof input.keys === 'object' ? input.keys : null;
  const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys?.auth === 'string' ? keys.auth.trim() : '';
  if (!endpoint || !p256dh || !auth) return null;
  if (endpoint.length > PUSH_MAX_ENDPOINT_LENGTH) return null;
  if (p256dh.length > PUSH_MAX_KEY_CHARS || auth.length > PUSH_MAX_KEY_CHARS) return null;
  let endpointUrl = null;
  try {
    endpointUrl = new URL(endpoint);
  } catch {
    return null;
  }
  if (endpointUrl.protocol !== 'https:') return null;
  let p256dhBytes = null;
  let authBytes = null;
  try {
    p256dhBytes = base64UrlToBytes(p256dh);
    authBytes = base64UrlToBytes(auth);
  } catch {
    return null;
  }
  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) return null;
  if (authBytes.length !== 16) return null;
  const language = isSupportedPushLanguage(input.language) ? input.language : 'en';
  const timezone = isValidIanaTimezone(input.timezone) ? input.timezone.trim() : null;
  const rawExp = input.expirationTime;
  const expirationTime =
    typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0
      ? Math.trunc(rawExp)
      : null;
  return { endpoint, p256dh, auth, language, timezone, expirationTime };
}

async function detectSchemaCapabilities(env) {
  if (!env?.DB) return { hasExtendedCols: false, hasPipelineTables: false };
  try {
    const [tblRes, colRes] = await Promise.all([
      env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .bind('notification_jobs')
        .all(),
      env.DB.prepare("SELECT name FROM pragma_table_info('push_subscriptions') WHERE name=?")
        .bind('vapid_key_hash')
        .all(),
    ]);
    const hasPipelineTables = Boolean(
      tblRes?.results?.some((r) => r && r.name === 'notification_jobs'),
    );
    const hasExtendedCols = Boolean(
      colRes?.results?.some((r) => r && r.name === 'vapid_key_hash'),
    );
    return { hasExtendedCols, hasPipelineTables };
  } catch {
    return { hasExtendedCols: false, hasPipelineTables: false };
  }
}

export async function verifyVapidKeyPair(env) {
  const publicKey = typeof env?.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  const privateRaw = env?.VAPID_PRIVATE_JWK;
  if (!publicKey || !privateRaw) {
    return { valid: false, reason: 'missing_vapid_keys', keyHash: null };
  }
  let publicBytes;
  try {
    publicBytes = base64UrlToBytes(publicKey);
  } catch {
    return { valid: false, reason: 'invalid_public_key_encoding', keyHash: null };
  }
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    return { valid: false, reason: 'invalid_public_key_format', keyHash: null };
  }
  let jwk;
  try {
    jwk = typeof privateRaw === 'string' ? JSON.parse(privateRaw) : privateRaw;
  } catch {
    return { valid: false, reason: 'invalid_private_jwk_json', keyHash: null };
  }
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y) {
    return { valid: false, reason: 'invalid_private_jwk_fields', keyHash: null };
  }
  let xBytes;
  let yBytes;
  try {
    xBytes = base64UrlToBytes(jwk.x);
    yBytes = base64UrlToBytes(jwk.y);
  } catch {
    return { valid: false, reason: 'invalid_jwk_coordinates', keyHash: null };
  }
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    return { valid: false, reason: 'invalid_jwk_coordinate_length', keyHash: null };
  }
  for (let i = 0; i < 32; i += 1) {
    if (publicBytes[1 + i] !== xBytes[i] || publicBytes[33 + i] !== yBytes[i]) {
      return { valid: false, reason: 'vapid_keypair_mismatch', keyHash: null };
    }
  }
  try {
    await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  } catch {
    return { valid: false, reason: 'unusable_private_jwk', keyHash: null };
  }
  const keyHash = (await sha256Hex(publicKey)).slice(0, 16);
  return { valid: true, reason: null, keyHash };
}

export async function currentVapidKeyHash(env) {
  const publicKey = typeof env?.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  if (!publicKey) return null;
  return (await sha256Hex(publicKey)).slice(0, 16);
}

export async function upsertPushSubscription(env, record, timestamp = pushTimestamp()) {
  if (!env.DB) throw new Error('D1 is unavailable');
  const id = await sha256Hex(record.endpoint);
  // Core 7-column INSERT preserves exact compatibility with base 0005 schema & test mocks.
  await env.DB.prepare(
    'INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, language, is_active, fail_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, language=excluded.language, is_active=1, fail_count=0, updated_at=excluded.updated_at',
  )
    .bind(id, record.endpoint, record.p256dh, record.auth, record.language, timestamp, timestamp)
    .run();

  const caps = await detectSchemaCapabilities(env);
  if (caps.hasExtendedCols) {
    const keyHash = await currentVapidKeyHash(env);
    await env.DB.prepare(
      'UPDATE push_subscriptions SET timezone=?, vapid_key_hash=COALESCE(?, vapid_key_hash), expiration_time=?, last_failure_at=NULL, last_error_status=NULL, last_error_message=NULL, next_retry_at=NULL, deactivated_reason=NULL, updated_at=? WHERE id=?',
    )
      .bind(
        record.timezone ?? null,
        keyHash,
        record.expirationTime ?? null,
        timestamp,
        id,
      )
      .run();
  }
  return { id, endpoint: record.endpoint };
}

export async function deactivatePushSubscription(
  env,
  endpoint,
  timestamp = pushTimestamp(),
  reason = 'unsubscribed',
) {
  if (!env.DB) throw new Error('D1 is unavailable');
  const clean = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!clean) return { deactivated: false };
  const result = await env.DB.prepare(
    'UPDATE push_subscriptions SET is_active=0, updated_at=? WHERE endpoint=? AND is_active=1',
  )
    .bind(timestamp, clean)
    .run();
  const changed = (result?.meta?.changes ?? 0) > 0;
  if (changed) {
    const caps = await detectSchemaCapabilities(env);
    if (caps.hasExtendedCols) {
      await env.DB.prepare(
        'UPDATE push_subscriptions SET deactivated_reason=?, next_retry_at=NULL WHERE endpoint=?',
      )
        .bind(reason, clean)
        .run();
    }
  }
  return { deactivated: changed };
}

export async function listActivePushSubscriptions(env, limit = 1000, offset = 0) {
  if (!env.DB) return [];
  const caps = await detectSchemaCapabilities(env);
  if (caps.hasExtendedCols) {
    const rows = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth, language, timezone, vapid_key_hash, expiration_time, last_notified_utc, last_delivered_at, last_failure_at, fail_count, next_retry_at FROM push_subscriptions WHERE is_active=1 ORDER BY created_at ASC LIMIT ? OFFSET ?',
    )
      .bind(limit, offset)
      .all();
    return rows?.results ?? [];
  }
  const rows = await env.DB.prepare(
    'SELECT id, endpoint, p256dh, auth, language, last_notified_utc FROM push_subscriptions WHERE is_active=1 LIMIT ?',
  )
    .bind(limit)
    .all();
  return rows?.results ?? [];
}

export async function listAllActivePushSubscriptions(env, pageSize = 500) {
  const caps = await detectSchemaCapabilities(env);
  if (!caps.hasExtendedCols) {
    return listActivePushSubscriptions(env, 1000, 0);
  }
  const collected = [];
  let offset = 0;
  while (true) {
    const page = await listActivePushSubscriptions(env, pageSize, offset);
    collected.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return collected;
}

// Active subscription lookup by exact endpoint — used by admin test-push & device status check.
export async function getPushSubscriptionByEndpoint(env, endpoint) {
  if (!env.DB) return null;
  const rows = await env.DB.prepare(
    'SELECT id, endpoint, p256dh, auth, language FROM push_subscriptions WHERE endpoint=? AND is_active=1 LIMIT 1',
  )
    .bind(endpoint)
    .all();
  return rows?.results?.[0] ?? null;
}

async function getPushSubscriptionRecordAnyState(env, endpoint) {
  if (!env.DB) return null;
  const caps = await detectSchemaCapabilities(env);
  if (caps.hasExtendedCols) {
    const rows = await env.DB.prepare(
      'SELECT id, endpoint, language, timezone, is_active, vapid_key_hash, expiration_time, last_notified_utc, last_delivered_at, last_failure_at, fail_count, last_error_status, last_error_message, deactivated_reason FROM push_subscriptions WHERE endpoint=? LIMIT 1',
    )
      .bind(endpoint)
      .all();
    return rows?.results?.[0] ?? null;
  }
  const rows = await env.DB.prepare(
    'SELECT id, endpoint, p256dh, auth, language FROM push_subscriptions WHERE endpoint=? AND is_active=1 LIMIT 1',
  )
    .bind(endpoint)
    .all();
  return rows?.results?.[0] ?? null;
}

// Claim the once-per-UTC-day slot BEFORE sending: conditional UPDATE is the
// idempotency mechanism (overlapping crons, restarts, retries converge).
export async function claimPushSlot(env, id, dateString, timestamp = pushTimestamp()) {
  if (!env.DB) return false;
  const result = await env.DB.prepare(
    'UPDATE push_subscriptions SET last_notified_utc=?, updated_at=? WHERE id=? AND is_active=1 AND (last_notified_utc IS NULL OR last_notified_utc != ?)',
  )
    .bind(dateString, timestamp, id, dateString)
    .run();
  return (result?.meta?.changes ?? 0) > 0;
}

// Release a once-per-UTC-day claim after a failed delivery so the next tick retries.
export async function releasePushSlot(env, id, dateString, timestamp = pushTimestamp()) {
  if (!env.DB) return { released: false };
  const result = await env.DB.prepare(
    'UPDATE push_subscriptions SET last_notified_utc=NULL, updated_at=? WHERE id=? AND is_active=1 AND last_notified_utc=?',
  )
    .bind(timestamp, id, dateString)
    .run();
  return { released: (result?.meta?.changes ?? 0) > 0 };
}

export async function recordPushDelivered(env, id, timestamp = pushTimestamp()) {
  if (!env.DB) return;
  await env.DB.prepare(
    'UPDATE push_subscriptions SET last_delivered_at=?, last_failure_at=NULL, fail_count=0, updated_at=? WHERE id=?',
  )
    .bind(timestamp, timestamp, id)
    .run();
}

export async function recordPushTransientFailure(env, id, timestamp = pushTimestamp(), meta = null) {
  if (!env.DB) return { failCount: 0 };
  const dayStart = `${timestamp.slice(0, 10)}T00:00:00.000Z`;
  await env.DB.prepare(
    `UPDATE push_subscriptions
     SET last_failure_at=?,
         fail_count=fail_count + (CASE WHEN last_failure_at IS NULL OR last_failure_at < ? THEN 1 ELSE 0 END),
         updated_at=?
     WHERE id=?`,
  )
    .bind(timestamp, dayStart, timestamp, id)
    .run();

  if (meta && meta.hasExtendedCols) {
    await env.DB.prepare(
      'UPDATE push_subscriptions SET last_error_status=?, last_error_message=?, next_retry_at=? WHERE id=?',
    )
      .bind(
        meta.status ?? null,
        meta.errorMessage ?? null,
        meta.nextRetryAt ?? null,
        id,
      )
      .run();
  }

  const row = await env.DB.prepare('SELECT fail_count FROM push_subscriptions WHERE id=?')
    .bind(id)
    .first();
  return { failCount: Number(row?.fail_count ?? 0) };
}

export async function deactivatePushSubscriptionById(
  env,
  id,
  timestamp = pushTimestamp(),
  reason = null,
  status = null,
  errorMessage = null,
) {
  if (!env.DB) return;
  await env.DB.prepare('UPDATE push_subscriptions SET is_active=0, updated_at=? WHERE id=?')
    .bind(timestamp, id)
    .run();
  if (reason || status !== null || errorMessage !== null) {
    const caps = await detectSchemaCapabilities(env);
    if (caps.hasExtendedCols) {
      await env.DB.prepare(
        'UPDATE push_subscriptions SET deactivated_reason=COALESCE(?, deactivated_reason), last_error_status=COALESCE(?, last_error_status), last_error_message=COALESCE(?, last_error_message), next_retry_at=NULL WHERE id=?',
      )
        .bind(reason, status, errorMessage, id)
        .run();
    }
  }
}

export function vapidAudience(endpoint) {
  return new URL(endpoint).origin;
}

export async function importVapidSigningKey(env) {
  const jwk = env.VAPID_PRIVATE_JWK;
  if (!jwk) throw new Error('VAPID is not configured');
  return crypto.subtle.importKey(
    'jwk',
    typeof jwk === 'string' ? JSON.parse(jwk) : jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

function readDerLength(bytes, offset) {
  const first = bytes[offset];
  if (first === undefined) throw new Error('Invalid VAPID signature');
  if (first < 0x80) return { length: first, next: offset + 1 };
  const count = first & 0x7f;
  if (count === 0 || count > 4) throw new Error('Invalid VAPID signature');
  let length = 0;
  for (let i = 1; i <= count; i += 1) {
    const b = bytes[offset + i];
    if (b === undefined) throw new Error('Invalid VAPID signature');
    length = length * 256 + b;
  }
  return { length, next: offset + count + 1 };
}

function padDerIntegerTo32(bytes) {
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start += 1;
  const stripped = bytes.slice(start);
  if (stripped.length === 0 || stripped.length > 32) throw new Error('Invalid VAPID signature');
  const out = new Uint8Array(32);
  out.set(stripped, 32 - stripped.length);
  return out;
}

export function derToRawSignature(derInput) {
  const der = Uint8Array.from(derInput);
  if (der.length < 8 || der[0] !== 0x30) throw new Error('Invalid VAPID signature');
  const seq = readDerLength(der, 1);
  if (seq.next + seq.length !== der.length) throw new Error('Invalid VAPID signature');
  let offset = seq.next;
  if (der[offset] !== 0x02) throw new Error('Invalid VAPID signature');
  const rInfo = readDerLength(der, offset + 1);
  const r = der.slice(rInfo.next, rInfo.next + rInfo.length);
  if (r.length !== rInfo.length) throw new Error('Invalid VAPID signature');
  offset = rInfo.next + rInfo.length;
  if (der[offset] !== 0x02) throw new Error('Invalid VAPID signature');
  const sInfo = readDerLength(der, offset + 1);
  const sv = der.slice(sInfo.next, sInfo.next + sInfo.length);
  if (sv.length !== sInfo.length) throw new Error('Invalid VAPID signature');
  if (sInfo.next + sInfo.length !== der.length) throw new Error('Invalid VAPID signature');
  const raw = new Uint8Array(64);
  raw.set(padDerIntegerTo32(r), 0);
  raw.set(padDerIntegerTo32(sv), 32);
  return raw;
}

export function normalizeEs256Signature(sigInput) {
  const bytes = Uint8Array.from(sigInput);
  if (bytes.length === 64) return Uint8Array.from(bytes);
  if (bytes.length >= 8 && bytes[0] === 0x30) return derToRawSignature(bytes);
  throw new Error('Invalid VAPID signature');
}

function sanitizeVapidSubject(rawSubject) {
  const s = typeof rawSubject === 'string' ? rawSubject.trim() : '';
  if (s.startsWith('mailto:') || s.startsWith('https://')) return s;
  return 'mailto:admin@hawkbucks.com';
}

export async function buildVapidAuthorization(env, endpoint, options = {}) {
  const publicKey = typeof env.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  if (!publicKey) throw new Error('VAPID is not configured');
  const audience = vapidAudience(endpoint);
  const enc = new TextEncoder();
  const header = bytesToBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const claims = bytesToBase64Url(
    enc.encode(
      JSON.stringify({
        aud: audience,
        exp,
        sub: sanitizeVapidSubject(env.VAPID_SUBJECT),
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = options.signingKey || (await importVapidSigningKey(env));
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(signingInput)),
  );
  const raw = normalizeEs256Signature(sig);
  return {
    authorization: `vapid t=${signingInput}.${bytesToBase64Url(raw)}, k=${publicKey}`,
  };
}

export async function hkdfSha256(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

// RFC 8291 (Message Encryption for Web Push, content-encoding: aes128gcm).
// PRK_key = HMAC-SHA-256(salt=auth_secret, IKM=ecdh_secret) — note hkdfSha256(ikm, salt, ...).
export async function encryptPushPayload(subscription, payloadBytes, options = {}) {
  const bytes = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  if (bytes.length > PUSH_MAX_PLAINTEXT_BYTES) {
    throw new Error('Push payload exceeds maximum RFC 8291 record size');
  }
  const uaPublic = base64UrlToBytes(subscription.p256dh);
  const authSecret = base64UrlToBytes(subscription.auth);
  const enc = new TextEncoder();
  const serverKeys =
    options.serverKeyPair ||
    (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']));
  const serverPublicRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', serverKeys.publicKey),
  );
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, serverKeys.privateKey, 256),
  );
  const prefix = enc.encode('WebPush: info\0');
  const keyInfo = new Uint8Array(prefix.length + uaPublic.length + serverPublicRaw.length);
  keyInfo.set(prefix, 0);
  keyInfo.set(uaPublic, prefix.length);
  keyInfo.set(serverPublicRaw, prefix.length + uaPublic.length);

  // CRITICAL (RFC 8291 §3.3): sharedSecret is IKM and authSecret is SALT.
  const ikm = await hkdfSha256(sharedSecret, authSecret, keyInfo, 32);
  const salt = options.salt ? Uint8Array.from(options.salt) : crypto.getRandomValues(new Uint8Array(16));
  if (salt.length !== 16) throw new Error('Invalid RFC 8291 salt length');

  const cek = await hkdfSha256(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfSha256(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const padded = new Uint8Array(bytes.length + 1);
  padded.set(bytes, 0);
  padded[bytes.length] = 0x02;
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));
  const body = new Uint8Array(86 + ct.length);
  body.set(salt, 0);
  new DataView(body.buffer).setUint32(16, 4096, false);
  body[20] = serverPublicRaw.length;
  body.set(serverPublicRaw, 21);
  body.set(ct, 86);
  return body;
}

function formatMissionLocation(mission) {
  const parts = [];
  if (mission?.area) parts.push(String(mission.area));
  if (mission?.zone) parts.push(String(mission.zone));
  if (Number.isFinite(Number(mission?.powerLevel)) && Number(mission.powerLevel) > 0) {
    parts.push(`PL ${Number(mission.powerLevel)}`);
  }
  return parts.join(' — ');
}

// Build actionable, localized Web Push payload.
// Includes dynamic Mission title, reward, location, CTA, and direct localized /vbucks-missions URL
// when mission context is present; cleanly falls back to static copy if omitted.
export function buildPushPayload(subscription, dateString, context = null) {
  const lang = isSupportedPushLanguage(subscription?.language) ? subscription.language : 'en';
  const strings = pushStringsFor(lang);
  const url = localizedMissionsPath(lang);
  const missions = Array.isArray(context?.missions) ? context.missions.filter(Boolean) : [];
  const totalVbucks = Number(
    context?.totalVbucks ?? missions.reduce((sum, m) => sum + Number(m?.reward || 0), 0),
  );

  let title = strings.title;
  let body = strings.body;
  let cta = strings.cta;

  if (missions.length === 1 && totalVbucks > 0) {
    const m = missions[0];
    const reward = Number(m.reward || totalVbucks);
    const missionName = m.mission || 'Save the World';
    const location = formatMissionLocation(m);
    title = truncateText(strings.singleTitle(reward, missionName), 110);
    body = truncateText(
      location ? strings.singleBody(location, strings.cta) : `${strings.body} ${strings.cta}`,
      180,
    );
  } else if (missions.length > 1 && totalVbucks > 0) {
    cta = strings.viewMissionsCta;
    const sorted = [...missions].sort((a, b) => Number(b?.reward || 0) - Number(a?.reward || 0));
    const lead = sorted[0];
    const leadText = `${lead?.area || lead?.mission || 'Mission'} (${Number(lead?.reward || 0)} V-Bucks)`;
    const second = sorted[1];
    let summary = leadText;
    if (sorted.length === 2 && second) {
      summary = `${leadText}, ${second.area || second.mission || 'Mission'} (${Number(second.reward || 0)} V-Bucks)`;
    } else if (sorted.length > 2) {
      summary = `${leadText} ${strings.moreSuffix(sorted.length - 1)}`;
    }
    title = truncateText(strings.multiTitle(totalVbucks, missions.length), 110);
    body = truncateText(strings.multiBody(summary, cta), 180);
  }

  return new TextEncoder().encode(
    JSON.stringify({
      title,
      body,
      cta,
      url,
      date: dateString,
      tag: `hawkbucks-missions-${dateString}${missions.length > 0 ? `-${missions.length}` : ''}`,
    }),
  );
}

// Fixed, generic, localized payload for admin diagnostic test push.
export const PUSH_TEST_STRINGS = {
  en: 'Test notification: push delivery is working.',
  es: 'Notificación de prueba: la entrega de notificaciones funciona.',
  fr: 'Notification de test : la livraison des notifications fonctionne.',
  ru: 'Тестовое уведомление: доставка уведомлений работает.',
  de: 'Testbenachrichtigung: die Push-Zustellung funktioniert.',
  pt: 'Notificação de teste: a entrega de notificações está funcionando.',
  zh: '测试通知：推送送达功能正常。',
  'ar-SA': 'إشعار اختبار: عملية توصيل الإشعارات تعمل.',
  'fa-IR': 'اعلان آزمایشی: ارسال اعلان‌ها در حال کار است.',
};

export function pushTestStringsFor(language) {
  return PUSH_TEST_STRINGS[isSupportedPushLanguage(language) ? language : 'en'];
}

export function buildTestPushPayload(subscription) {
  const lang = isSupportedPushLanguage(subscription?.language) ? subscription.language : 'en';
  const strings = pushStringsFor(lang);
  const body = pushTestStringsFor(lang);
  const url = localizedMissionsPath(lang);
  return new TextEncoder().encode(
    JSON.stringify({
      title: 'HawkBucks',
      body,
      cta: strings.cta,
      url,
      test: true,
      tag: 'hawkbucks-test',
    }),
  );
}

// Pure RFC 8291/8292 delivery request (no legacy Crypto-Key header on aes128gcm).
export async function sendPushNotification(
  env,
  subscription,
  dateString,
  fetchImpl = fetch,
  payloadOverride = null,
  options = {},
) {
  const vapid = await buildVapidAuthorization(env, subscription.endpoint, options);
  const payload =
    payloadOverride ?? buildPushPayload(subscription, dateString, options.missionContext || null);
  const body = await encryptPushPayload(subscription, payload, options);
  const init = {
    method: 'POST',
    headers: {
      TTL: String(options.ttl ?? 86400),
      Urgency: options.urgency ?? 'normal',
      Authorization: vapid.authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
    },
    body,
  };
  if (
    options.timeoutMs !== 0 &&
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
  ) {
    init.signal = AbortSignal.timeout(options.timeoutMs ?? PUSH_FETCH_TIMEOUT_MS);
  }
  return fetchImpl(subscription.endpoint, init);
}

export function isPermanentPushFailure(status) {
  return status === 404 || status === 410;
}

export function isTransientPushFailure(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(headers, nowMs = Date.now()) {
  if (!headers) return null;
  const raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.max(seconds * 1000, PUSH_MIN_RETRY_AFTER_MS), PUSH_MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - nowMs;
    if (delta > 0) {
      return Math.min(Math.max(delta, PUSH_MIN_RETRY_AFTER_MS), PUSH_MAX_RETRY_AFTER_MS);
    }
  }
  return null;
}

export function classifyPushResponse(status, bodyText = '', headers = null, nowMs = Date.now()) {
  const snippet = sanitizeErrorSnippet(bodyText);
  const lower = snippet.toLowerCase();
  if (status >= 200 && status < 300) {
    return { category: 'delivered', reason: 'ok', retryAfterMs: null, detail: snippet };
  }
  if (status === 410) {
    return { category: 'permanent', reason: 'push_410_gone', retryAfterMs: null, detail: snippet };
  }
  if (status === 404) {
    return { category: 'permanent', reason: 'push_404_not_found', retryAfterMs: null, detail: snippet };
  }
  if (status === 401 || status === 403) {
    if (
      lower.includes('baddevicetoken') ||
      lower.includes('notregistered') ||
      lower.includes('invalidregistration') ||
      lower.includes('mismatchsenderid')
    ) {
      return { category: 'permanent', reason: 'invalid_registration', retryAfterMs: null, detail: snippet };
    }
    return {
      category: 'config_error',
      reason: 'vapid_auth_rejected',
      retryAfterMs: 60 * 60 * 1000,
      detail: snippet,
    };
  }
  if (status === 400) {
    if (
      lower.includes('vapid') ||
      lower.includes('jwt') ||
      lower.includes('unauthorized') ||
      lower.includes('audience')
    ) {
      return {
        category: 'config_error',
        reason: 'vapid_bad_request',
        retryAfterMs: 60 * 60 * 1000,
        detail: snippet,
      };
    }
    if (
      lower.includes('unregistered') ||
      lower.includes('invalidregistration') ||
      lower.includes('baddevicetoken') ||
      lower.includes('invalidtoken') ||
      lower.includes('mismatch') ||
      lower.includes('expired')
    ) {
      return {
        category: 'permanent',
        reason: 'invalid_subscription',
        retryAfterMs: null,
        detail: snippet,
      };
    }
    return { category: 'transient', reason: 'http_400', retryAfterMs: null, detail: snippet };
  }
  if (status === 429) {
    return {
      category: 'transient',
      reason: 'rate_limited_429',
      retryAfterMs: parseRetryAfterMs(headers, nowMs),
      detail: snippet,
    };
  }
  if (status >= 500 && status <= 599) {
    return {
      category: 'transient',
      reason: `push_server_${status}`,
      retryAfterMs: parseRetryAfterMs(headers, nowMs),
      detail: snippet,
    };
  }
  if (status === 0) {
    return { category: 'transient', reason: 'network_or_timeout', retryAfterMs: null, detail: snippet };
  }
  return { category: 'transient', reason: `http_${status}`, retryAfterMs: null, detail: snippet };
}

export function computeRetryAtIso(attemptCount, nowMs = Date.now(), retryAfterMs = null) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return new Date(nowMs + retryAfterMs).toISOString();
  }
  const idx = Math.min(Math.max(0, Number(attemptCount || 1) - 1), RETRY_BACKOFF_MINUTES.length - 1);
  return new Date(nowMs + RETRY_BACKOFF_MINUTES[idx] * 60 * 1000).toISOString();
}

export function pushJson(data, status = 200) {
  return { data, status };
}

export async function handlePushPublicKey(env) {
  const publicKey = typeof env?.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY.trim() : '';
  if (!publicKey) {
    return pushJson({ success: false, status: 'unavailable', message: 'Push is not configured.' }, 503);
  }
  const keyHash = (await sha256Hex(publicKey)).slice(0, 16);
  return pushJson({ success: true, publicKey, keyHash }, 200);
}

export async function handlePushSubscribe(request, env) {
  let input = null;
  try {
    input = await request.json();
  } catch {
    return pushJson({ success: false, message: 'Invalid JSON body.' }, 400);
  }
  const payload = input?.subscription && typeof input.subscription === 'object'
    ? {
        ...input.subscription,
        language: input.subscription.language ?? input.language,
        timezone: input.subscription.timezone ?? input.timezone,
      }
    : input;
  const record = validatePushSubscription(payload);
  if (!record) return pushJson({ success: false, message: 'Invalid subscription.' }, 400);
  try {
    const saved = await upsertPushSubscription(env, record);
    logPushEvent('subscription_saved', { sub: subscriptionTag(saved.id), lang: record.language });
    return pushJson({ success: true, id: saved.id }, 200);
  } catch {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }
}

export async function handlePushUnsubscribe(request, env) {
  let input = null;
  try {
    input = await request.json();
  } catch {
    return pushJson({ success: false, message: 'Invalid JSON body.' }, 400);
  }
  const endpoint =
    typeof input?.endpoint === 'string'
      ? input.endpoint
      : typeof input?.subscription?.endpoint === 'string'
        ? input.subscription.endpoint
        : '';
  if (!endpoint) return pushJson({ success: false, message: 'Invalid subscription.' }, 400);
  try {
    await deactivatePushSubscription(env, endpoint);
    return pushJson({ success: true }, 200);
  } catch {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }
}

// Device-self status verification endpoint: confirms whether the browser's current
// PushSubscription endpoint is active in D1 and matches the active VAPID public key.
export async function handlePushStatus(request, env) {
  let input = null;
  try {
    input = await request.json();
  } catch {
    return pushJson({ success: false, message: 'Invalid JSON body.' }, 400);
  }
  const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > PUSH_MAX_ENDPOINT_LENGTH) {
    return pushJson({ success: false, message: 'Invalid subscription.' }, 400);
  }
  const activeKeyHash = await currentVapidKeyHash(env);
  try {
    const record = await getPushSubscriptionRecordAnyState(env, endpoint);
    if (!record) {
      return pushJson(
        {
          success: true,
          registered: false,
          active: false,
          staleVapidKey: false,
          reason: 'not_found',
        },
        200,
      );
    }
    const isActive = record.is_active === undefined ? true : Number(record.is_active) === 1;
    const staleVapidKey = Boolean(
      activeKeyHash && record.vapid_key_hash && record.vapid_key_hash !== activeKeyHash,
    );
    return pushJson(
      {
        success: true,
        registered: true,
        active: isActive,
        staleVapidKey,
        language: record.language || 'en',
        timezone: record.timezone || null,
        lastDeliveredAt: record.last_delivered_at || null,
        lastErrorStatus: record.last_error_status ?? null,
        deactivatedReason: record.deactivated_reason || null,
      },
      200,
    );
  } catch {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }
}

export async function handlePushDiagnostics(env) {
  const vapidCheck = await verifyVapidKeyPair(env);
  if (!env?.DB) {
    return pushJson(
      {
        success: false,
        vapidConfigured: Boolean(env?.VAPID_PUBLIC_KEY && env?.VAPID_PRIVATE_JWK),
        vapidKeyMatch: vapidCheck.valid,
        vapidReason: vapidCheck.reason,
        message: 'D1 is unavailable.',
      },
      503,
    );
  }
  const caps = await detectSchemaCapabilities(env);
  try {
    const countsRow = await env.DB.prepare(
      'SELECT SUM(CASE WHEN is_active=1 THEN 1 ELSE 0 END) AS active_count, SUM(CASE WHEN is_active=0 THEN 1 ELSE 0 END) AS inactive_count, SUM(CASE WHEN is_active=1 AND fail_count > 0 THEN 1 ELSE 0 END) AS failing_active FROM push_subscriptions',
    )
      .bind()
      .first();

    let jobs = [];
    let pendingRetries = 0;
    let totalSent = 0;
    let totalPermanentFailures = 0;
    if (caps.hasPipelineTables) {
      const jobsRes = await env.DB.prepare(
        'SELECT id, mission_date_utc, mission_count, total_vbucks, status, target_count, sent_count, failed_count, permanent_failed_count, last_error, created_at, completed_at FROM notification_jobs ORDER BY created_at DESC LIMIT 10',
      )
        .bind()
        .all();
      jobs = jobsRes?.results ?? [];

      const delivAgg = await env.DB.prepare(
        "SELECT SUM(CASE WHEN status IN ('pending', 'retry') THEN 1 ELSE 0 END) AS due_count, SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent_count, SUM(CASE WHEN status='failed_permanent' THEN 1 ELSE 0 END) AS perm_count FROM notification_deliveries",
      )
        .bind()
        .first();
      pendingRetries = Number(delivAgg?.due_count ?? 0);
      totalSent = Number(delivAgg?.sent_count ?? 0);
      totalPermanentFailures = Number(delivAgg?.perm_count ?? 0);
    }

    return pushJson(
      {
        success: true,
        vapidConfigured: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_JWK),
        vapidKeyMatch: vapidCheck.valid,
        vapidReason: vapidCheck.reason,
        vapidKeyHash: vapidCheck.keyHash,
        pipelineMigrated: caps.hasPipelineTables && caps.hasExtendedCols,
        subscriptions: {
          active: Number(countsRow?.active_count ?? 0),
          inactive: Number(countsRow?.inactive_count ?? 0),
          failingActive: Number(countsRow?.failing_active ?? 0),
        },
        deliveries: {
          pendingOrRetry: pendingRetries,
          totalSent,
          totalPermanentFailures,
        },
        recentJobs: jobs,
      },
      200,
    );
  } catch {
    return pushJson({ success: false, message: 'Failed to load push diagnostics.' }, 503);
  }
}

// Admin-only diagnostic test push (never modifies daily WebBox slot or job tables).
export async function handlePushTest(request, env, deps = {}) {
  let input = null;
  try {
    input = await request.json();
  } catch {
    return pushJson({ success: false, message: 'Invalid JSON body.' }, 400);
  }
  const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > PUSH_MAX_ENDPOINT_LENGTH) {
    return pushJson({ success: false, message: 'Invalid subscription.' }, 400);
  }
  let subscription = null;
  try {
    subscription = await getPushSubscriptionByEndpoint(env, endpoint);
  } catch {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }
  if (!subscription) {
    return pushJson(
      { success: false, delivered: false, status: 0, message: 'No active subscription for this device.' },
      404,
    );
  }
  const sendImpl =
    deps.sendImpl ||
    ((sub) =>
      sendPushNotification(
        env,
        sub,
        pushTimestamp().slice(0, 10),
        deps.fetchImpl || fetch,
        buildTestPushPayload(sub),
        { timeoutMs: PUSH_TEST_TIMEOUT_MS },
      ));
  logPushEvent('test_push_attempted', { sub: subscriptionTag(subscription.id) });
  try {
    const response = await sendImpl(subscription);
    const status = response?.status ?? 0;
    if (status >= 200 && status < 300) {
      logPushEvent('test_push_delivered', { sub: subscriptionTag(subscription.id), status });
      return pushJson({ success: true, delivered: true, status }, 200);
    }
    let bodyText = '';
    try {
      if (typeof response?.text === 'function') bodyText = await response.text();
    } catch {
      bodyText = '';
    }
    const classification = classifyPushResponse(status, bodyText, response?.headers);
    if (classification.category === 'permanent' && deps.deactivatePermanent !== false) {
      try {
        await deactivatePushSubscriptionById(
          env,
          subscription.id,
          pushTimestamp(),
          classification.reason,
          status,
          classification.detail || null,
        );
      } catch {
        // Best-effort cleanup; still report outcome.
      }
    }
    logPushEvent('test_push_rejected', {
      sub: subscriptionTag(subscription.id),
      status,
      reason: classification.reason,
    });
    return pushJson(
      {
        success: false,
        delivered: false,
        status,
        reason: classification.reason,
        message: `Push service responded HTTP ${status}.`,
      },
      200,
    );
  } catch (error) {
    const reason =
      error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable';
    logPushEvent('test_push_unreachable', { sub: subscriptionTag(subscription.id), reason });
    return pushJson(
      {
        success: false,
        delivered: false,
        status: 0,
        reason,
        message: 'Push service was unreachable.',
      },
      200,
    );
  }
}

export async function handlePushTestMission(request, env, deps = {}) {
  let input = null;
  try {
    input = await request.json();
  } catch {
    return pushJson({ success: false, message: 'Invalid JSON body.' }, 400);
  }
  const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > PUSH_MAX_ENDPOINT_LENGTH) {
    return pushJson({ success: false, message: 'Invalid subscription.' }, 400);
  }
  const rawKey = typeof input?.scenarioKey === 'string' ? input.scenarioKey.trim() : '';
  const scenarioKey = /^[a-zA-Z0-9_-]{1,40}$/.test(rawKey) ? rawKey : 'isolated-v1';

  if (!env?.DB) {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }

  let subscription = null;
  try {
    subscription = await getPushSubscriptionByEndpoint(env, endpoint);
  } catch {
    return pushJson({ success: false, message: 'Subscription storage is unavailable.' }, 503);
  }
  if (!subscription) {
    return pushJson(
      { success: false, delivered: false, status: 0, message: 'No active subscription for this device.' },
      404,
    );
  }

  const caps = await detectSchemaCapabilities(env);
  if (!caps.hasPipelineTables) {
    return pushJson(
      { success: false, delivered: false, status: 0, message: 'Notification pipeline tables are not migrated.' },
      503,
    );
  }

  if (!deps.sendImpl) {
    const vapidCheck = await verifyVapidKeyPair(env);
    if (!vapidCheck.valid) {
      logPushEvent('vapid_keypair_invalid', { reason: vapidCheck.reason });
      return pushJson(
        { success: false, delivered: false, status: 0, message: `VAPID invalid: ${vapidCheck.reason}` },
        503,
      );
    }
  }

  const nowIso = deps.nowIso || pushTimestamp();
  const utcToday = deps.dateString || nowIso.slice(0, 10);
  const testDateKey = `test:${utcToday}`;
  const subTag = subscriptionTag(subscription.id);

  const testMission = {
    id: `isolated-test:${scenarioKey}`,
    alertGuid: `test-isolated:${utcToday}:${scenarioKey}`,
    reward: 50,
    area: 'Twine Peaks',
    mission: 'Fight the Storm',
    zone: 'Forest',
    powerLevel: 88,
  };
  const testMissionsPayload = {
    lastUpdated: nowIso,
    totalVbucks: 50,
    missions: [testMission],
  };

  logPushEvent('isolated_mission_test_started', {
    sub: subTag,
    testDateKey,
    scenarioKey,
  });

  const jobResult = await detectAndEnqueueMissionJob(env, testDateKey, testMissionsPayload, {
    onlySubscriptionIds: [subscription.id],
    isIsolatedTest: true,
    nowIso,
  });

  if (!jobResult || !jobResult.created) {
    const fingerprint = await buildMissionFingerprint(testDateKey, [testMission]);
    const existingJob = await env.DB.prepare(
      'SELECT id, status, target_count, sent_count, failed_count FROM notification_jobs WHERE mission_fingerprint=? LIMIT 1',
    )
      .bind(fingerprint)
      .first();
    logPushEvent('isolated_mission_test_deduplicated', {
      sub: subTag,
      jobId: existingJob?.id ?? null,
      scenarioKey,
    });
    return pushJson(
      {
        success: true,
        delivered: false,
        deduplicated: true,
        status: 0,
        jobId: existingJob?.id ?? null,
        jobStatus: existingJob?.status ?? 'completed',
        targetCount: Number(existingJob?.target_count ?? 1),
        sentCount: Number(existingJob?.sent_count ?? 0),
        failedCount: Number(existingJob?.failed_count ?? 0),
        testDateKey,
        scenarioKey,
        subscriptionTag: subTag,
        message: 'Duplicate isolated test mission event suppressed by deduplication.',
      },
      200,
    );
  }

  const summary = {
    checked: 0,
    sent: 0,
    skipped: 0,
    deactivated: 0,
    transientFailures: 0,
  };

  await processPipelineDeliveries(env, testDateKey, summary, {
    onlySubscriptionIds: [subscription.id],
    isIsolatedTest: true,
    nowIso,
    sendImpl: deps.sendImpl,
    fetchImpl: deps.fetchImpl,
  });

  const [jobRow, deliveryRow] = await Promise.all([
    env.DB.prepare(
      'SELECT id, status, target_count, sent_count, failed_count FROM notification_jobs WHERE id=? LIMIT 1',
    )
      .bind(jobResult.jobId)
      .first(),
    env.DB.prepare(
      'SELECT id, status, http_status, error_code, error_message, sent_at FROM notification_deliveries WHERE job_id=? AND subscription_id=? LIMIT 1',
    )
      .bind(jobResult.jobId, subscription.id)
      .first(),
  ]);

  const delivered = summary.sent > 0;
  const httpStatus = Number(deliveryRow?.http_status ?? 0);

  logPushEvent('isolated_mission_test_completed', {
    sub: subTag,
    jobId: jobResult.jobId,
    delivered,
    httpStatus,
    deliveryStatus: deliveryRow?.status ?? null,
  });

  return pushJson(
    {
      success: delivered,
      delivered,
      deduplicated: false,
      status: httpStatus,
      jobId: jobResult.jobId,
      jobStatus: jobRow?.status ?? null,
      deliveryId: deliveryRow?.id ?? null,
      deliveryStatus: deliveryRow?.status ?? null,
      targetCount: Number(jobRow?.target_count ?? 1),
      sentCount: Number(jobRow?.sent_count ?? summary.sent),
      failedCount: Number(jobRow?.failed_count ?? summary.transientFailures),
      testDateKey,
      scenarioKey,
      subscriptionTag: subTag,
      message: delivered
        ? `Isolated test mission delivered (HTTP ${httpStatus}) for job ${jobResult.jobId}.`
        : `Isolated test mission delivery failed (${deliveryRow?.error_code || 'push_failed'}, HTTP ${httpStatus}).`,
    },
    200,
  );
}

export function missionCacheUtcDate(missions) {
  const value = missions?.lastUpdated;
  if (typeof value !== 'string' || value.length < 10) return null;
  const day = value.slice(0, 10);
  if (day.length !== 10) return null;
  if (day.charAt(4) !== '-' || day.charAt(7) !== '-') return null;
  return day;
}

export function canonicalMissionKey(mission) {
  if (!mission || typeof mission !== 'object') return 'unknown';
  if (typeof mission.alertGuid === 'string' && mission.alertGuid.trim()) {
    return `guid:${mission.alertGuid.trim()}`;
  }
  if (typeof mission.id === 'string' && mission.id.trim()) {
    return `id:${mission.id.trim()}`;
  }
  return [
    mission.area || '',
    mission.zone || '',
    mission.mission || '',
    Number(mission.reward || 0),
    mission.powerLevel ?? '',
  ].join('|');
}

export async function buildMissionFingerprint(dateString, missions) {
  const keys = missions.map(canonicalMissionKey).sort();
  return sha256Hex(`${dateString}|${keys.join(',')}`);
}

function summarizeMissionsForJob(missions) {
  return missions.map((m) => ({
    key: canonicalMissionKey(m),
    id: m.id ?? null,
    alertGuid: m.alertGuid ?? null,
    reward: Number(m.reward || 0),
    area: m.area || '',
    mission: m.mission || '',
    zone: m.zone || '',
    powerLevel: m.powerLevel ?? null,
    availableUntil: m.availableUntil ?? null,
  }));
}

async function expirePreviousDateDeliveries(env, dateString, nowIso) {
  await env.DB.prepare(
    `UPDATE notification_deliveries
     SET status='failed_permanent', error_code='mission_window_ended', error_message='Mission day rotated before delivery completed.', updated_at=?
     WHERE status IN ('pending', 'retry')
       AND job_id IN (SELECT id FROM notification_jobs WHERE mission_date_utc < ?)`,
  )
    .bind(nowIso, dateString)
    .run();

  await env.DB.prepare(
    `UPDATE notification_jobs
     SET status=CASE WHEN sent_count > 0 THEN 'completed_with_errors' ELSE 'expired' END,
         completed_at=COALESCE(completed_at, ?),
         updated_at=?
     WHERE mission_date_utc < ? AND status IN ('pending', 'processing', 'config_error')`,
  )
    .bind(nowIso, nowIso, dateString)
    .run();
}

async function collectAnnouncedKeysForDate(env, dateString) {
  const rows = await env.DB.prepare(
    'SELECT missions_summary_json FROM notification_jobs WHERE mission_date_utc=?',
  )
    .bind(dateString)
    .all();
  const keys = new Set();
  for (const row of rows?.results ?? []) {
    try {
      const parsed = JSON.parse(row.missions_summary_json || '[]');
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item?.key) keys.add(item.key);
        }
      }
    } catch {
      // Malformed historic row is ignored safely.
    }
  }
  return keys;
}

export async function detectAndEnqueueMissionJob(env, dateString, missions, deps = {}) {
  const rawMissions = Array.isArray(missions?.missions) ? missions.missions : [];
  if (rawMissions.length === 0) return null;

  const announced = await collectAnnouncedKeysForDate(env, dateString);
  const newMissions = rawMissions.filter((m) => !announced.has(canonicalMissionKey(m)));
  if (newMissions.length === 0) {
    return null;
  }

  const nowIso = deps.nowIso || pushTimestamp();
  const nowMs = Date.parse(nowIso);
  const fingerprint = await buildMissionFingerprint(dateString, newMissions);
  const summaryList = summarizeMissionsForJob(newMissions);
  const totalVbucks = summaryList.reduce((sum, m) => sum + Number(m.reward || 0), 0);
  if (totalVbucks <= 0) return null;

  const jobId = fingerprint.slice(0, 32);
  const insertJob = await env.DB.prepare(
    'INSERT OR IGNORE INTO notification_jobs (id, mission_date_utc, mission_fingerprint, mission_count, total_vbucks, missions_summary_json, status, target_count, sent_count, failed_count, permanent_failed_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)',
  )
    .bind(
      jobId,
      dateString,
      fingerprint,
      summaryList.length,
      totalVbucks,
      JSON.stringify(summaryList),
      'pending',
      nowIso,
      nowIso,
    )
    .run();

  const created = (insertJob?.meta?.changes ?? 0) > 0;
  if (!created) {
    return { jobId, created: false, newMissionCount: summaryList.length };
  }

  const allowedSet = Array.isArray(deps.onlySubscriptionIds)
    ? new Set(deps.onlySubscriptionIds)
    : null;
  if (allowedSet && allowedSet.size === 0) {
    return { jobId: null, created: false, newMissionCount: summaryList.length, targetCount: 0 };
  }

  let candidateSubs = [];
  if (deps.subscriptions !== undefined) {
    candidateSubs = deps.subscriptions;
  } else if (allowedSet && allowedSet.size === 1) {
    const [targetId] = [...allowedSet];
    const row = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth, language, timezone, vapid_key_hash, expiration_time, last_notified_utc FROM push_subscriptions WHERE id=? AND is_active=1 LIMIT 1',
    )
      .bind(targetId)
      .first();
    if (row) candidateSubs = [row];
  } else {
    candidateSubs = await listAllActivePushSubscriptions(env);
  }

  const eligibleSubs = candidateSubs.filter(
    (s) =>
      (!allowedSet || allowedSet.has(s.id)) &&
      (!s.expiration_time || Number(s.expiration_time) > nowMs),
  );

  // Batch enqueue in chunks so D1 statement parameter & batch limits stay bounded cleanly.
  const CHUNK_SIZE = 50;
  for (let i = 0; i < eligibleSubs.length; i += CHUNK_SIZE) {
    const chunk = eligibleSubs.slice(i, i + CHUNK_SIZE);
    const statements = chunk.map((sub) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO notification_deliveries (id, job_id, subscription_id, status, attempt_count, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
      ).bind(`${jobId}:${sub.id}`, jobId, sub.id, 'pending', nowIso, nowIso),
    );
    if (typeof env.DB.batch === 'function') {
      await env.DB.batch(statements);
    } else {
      for (const stmt of statements) await stmt.run();
    }
  }

  const nextStatus = eligibleSubs.length === 0 ? 'no_recipients' : 'processing';
  await env.DB.prepare(
    'UPDATE notification_jobs SET target_count=?, status=?, completed_at=?, updated_at=? WHERE id=?',
  )
    .bind(
      eligibleSubs.length,
      nextStatus,
      eligibleSubs.length === 0 ? nowIso : null,
      nowIso,
      jobId,
    )
    .run();

  logPushEvent('notification_job_created', {
    jobId,
    date: dateString,
    newMissions: summaryList.length,
    totalVbucks,
    targets: eligibleSubs.length,
  });

  return {
    jobId,
    created: true,
    newMissionCount: summaryList.length,
    targetCount: eligibleSubs.length,
  };
}

async function rollupJobStatus(env, jobId, nowIso) {
  const agg = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total_count,
       SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) AS sent_count,
       SUM(CASE WHEN status='retry' THEN 1 ELSE 0 END) AS retry_count,
       SUM(CASE WHEN status IN ('pending', 'processing') THEN 1 ELSE 0 END) AS remaining_count,
       SUM(CASE WHEN status='failed_permanent' THEN 1 ELSE 0 END) AS perm_count,
       MAX(CASE WHEN error_code IN ('vapid_auth_rejected', 'vapid_bad_request') THEN error_code ELSE NULL END) AS config_err
     FROM notification_deliveries
     WHERE job_id=?`,
  )
    .bind(jobId)
    .first();

  const totalCount = Number(agg?.total_count ?? 0);
  const sentCount = Number(agg?.sent_count ?? 0);
  const retryCount = Number(agg?.retry_count ?? 0);
  const remainingCount = Number(agg?.remaining_count ?? 0);
  const permCount = Number(agg?.perm_count ?? 0);
  const hasConfigError = Boolean(agg?.config_err);

  let status = 'processing';
  let completedAt = null;
  if (totalCount === 0) {
    status = 'no_recipients';
    completedAt = nowIso;
  } else if (remainingCount === 0 && retryCount === 0) {
    status = permCount > 0 ? 'completed_with_errors' : 'completed';
    completedAt = nowIso;
  } else if (hasConfigError && sentCount === 0) {
    status = 'config_error';
  }

  await env.DB.prepare(
    'UPDATE notification_jobs SET target_count=?, sent_count=?, failed_count=?, permanent_failed_count=?, status=?, last_error=?, completed_at=?, updated_at=? WHERE id=?',
  )
    .bind(
      totalCount,
      sentCount,
      retryCount + permCount,
      permCount,
      status,
      hasConfigError ? agg.config_err : null,
      completedAt,
      nowIso,
      jobId,
    )
    .run();
}

async function runWithConcurrency(items, concurrency, fn) {
  const limit = Math.max(1, Number(concurrency) || 1);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await fn(current);
    }
  });
  await Promise.all(workers);
}

async function processPipelineDeliveries(env, dateString, summary, deps = {}) {
  const nowIso = deps.nowIso || pushTimestamp();
  const nowMs = Date.parse(nowIso);
  const batchLimit = deps.batchLimit ?? PUSH_DELIVERY_BATCH_LIMIT;
  const concurrency = deps.concurrency ?? PUSH_DELIVERY_CONCURRENCY;

  if (!deps.isIsolatedTest) {
    await expirePreviousDateDeliveries(env, dateString, nowIso);
  }

  const allowedSet = Array.isArray(deps.onlySubscriptionIds)
    ? new Set(deps.onlySubscriptionIds)
    : null;
  if (allowedSet && allowedSet.size === 0) return;

  const singleTargetId = allowedSet && allowedSet.size === 1 ? [...allowedSet][0] : null;
  const targetFilterSql = singleTargetId ? ' AND d.subscription_id = ?' : '';
  const bindArgs = singleTargetId
    ? [dateString, singleTargetId, nowIso, batchLimit]
    : [dateString, nowIso, batchLimit];

  const dueRes = await env.DB.prepare(
    `SELECT
       d.id AS delivery_id,
       d.job_id,
       d.subscription_id,
       d.attempt_count,
       j.missions_summary_json,
       j.total_vbucks,
       j.mission_date_utc,
       s.endpoint,
       s.p256dh,
       s.auth,
       s.language,
       s.timezone,
       s.fail_count,
       s.last_failure_at
     FROM notification_deliveries d
     JOIN notification_jobs j ON j.id = d.job_id
     JOIN push_subscriptions s ON s.id = d.subscription_id
     WHERE j.mission_date_utc = ?${targetFilterSql}
       AND s.is_active = 1
       AND d.status IN ('pending', 'retry')
       AND (d.next_retry_at IS NULL OR d.next_retry_at <= ?)
     ORDER BY d.created_at ASC
     LIMIT ?`,
  )
    .bind(...bindArgs)
    .all();

  const dueRows = dueRes?.results ?? [];
  if (dueRows.length === 0) return;

  // Import VAPID signing key once per batch unless test stubs sendImpl.
  let signingKey = null;
  if (!deps.sendImpl && env.VAPID_PRIVATE_JWK) {
    try {
      signingKey = await importVapidSigningKey(env);
    } catch {
      signingKey = null;
    }
  }

  const touchedJobIds = new Set();

  await runWithConcurrency(dueRows, concurrency, async (item) => {
    summary.checked += 1;
    const tag = subscriptionTag(item.subscription_id);

    // Atomic compare-and-set claim prevents duplicate sends across overlapping workers.
    const claimRes = await env.DB.prepare(
      "UPDATE notification_deliveries SET status='processing', claimed_at=?, attempt_count=attempt_count + 1, updated_at=? WHERE id=? AND status IN ('pending', 'retry')",
    )
      .bind(nowIso, nowIso, item.delivery_id)
      .run();
    if ((claimRes?.meta?.changes ?? 0) === 0) {
      summary.skipped += 1;
      return;
    }

    touchedJobIds.add(item.job_id);
    const attemptCount = Number(item.attempt_count || 0) + 1;
    let parsedSummary = [];
    try {
      parsedSummary = JSON.parse(item.missions_summary_json || '[]');
    } catch {
      parsedSummary = [];
    }
    const missionContext = {
      missions: Array.isArray(parsedSummary) ? parsedSummary : [],
      totalVbucks: Number(item.total_vbucks || 0),
    };
    const sub = {
      id: item.subscription_id,
      endpoint: item.endpoint,
      p256dh: item.p256dh,
      auth: item.auth,
      language: item.language || 'en',
      timezone: item.timezone || null,
    };

    const sendFn =
      deps.sendImpl ||
      ((targetSub) =>
        sendPushNotification(
          env,
          targetSub,
          item.mission_date_utc || dateString,
          deps.fetchImpl || fetch,
          null,
          { missionContext, signingKey },
        ));

    logPushEvent('send_attempted', { sub: tag, jobId: item.job_id, attempt: attemptCount });

    let response = null;
    let thrownError = null;
    try {
      response = await sendFn(sub, missionContext);
    } catch (error) {
      thrownError = error;
    }

    const status = response?.status ?? 0;
    let bodyText = '';
    if (!thrownError && response && status >= 300 && typeof response.text === 'function') {
      try {
        bodyText = await response.text();
      } catch {
        bodyText = '';
      }
    }
    const errorDetail = thrownError
      ? sanitizeErrorSnippet(thrownError instanceof Error ? thrownError.message : String(thrownError))
      : '';
    const classification = thrownError
      ? {
          category: 'transient',
          reason: thrownError?.name === 'TimeoutError' ? 'timeout' : 'network_error',
          retryAfterMs: null,
          detail: errorDetail,
        }
      : classifyPushResponse(status, bodyText, response?.headers, nowMs);

    if (classification.category === 'delivered') {
      summary.sent += 1;
      logPushEvent('send_succeeded', { sub: tag, jobId: item.job_id });
      await env.DB.prepare(
        "UPDATE notification_deliveries SET status='sent', http_status=?, error_code=NULL, error_message=NULL, next_retry_at=NULL, sent_at=?, updated_at=? WHERE id=?",
      )
        .bind(status, nowIso, nowIso, item.delivery_id)
        .run();
      if (deps.isIsolatedTest) {
        await env.DB.prepare(
          'UPDATE push_subscriptions SET last_delivered_at=?, last_failure_at=NULL, fail_count=0, last_error_status=NULL, last_error_message=NULL, next_retry_at=NULL, updated_at=? WHERE id=?',
        )
          .bind(nowIso, nowIso, item.subscription_id)
          .run();
      } else {
        await env.DB.prepare(
          'UPDATE push_subscriptions SET last_notified_utc=?, last_delivered_at=?, last_failure_at=NULL, fail_count=0, last_error_status=NULL, last_error_message=NULL, next_retry_at=NULL, updated_at=? WHERE id=?',
        )
          .bind(item.mission_date_utc || dateString, nowIso, nowIso, item.subscription_id)
          .run();
      }
      return;
    }

    if (classification.category === 'permanent') {
      summary.deactivated += 1;
      logPushEvent('stale_subscription_deactivated', {
        sub: tag,
        jobId: item.job_id,
        status,
        reason: classification.reason,
      });
      await env.DB.prepare(
        "UPDATE notification_deliveries SET status='failed_permanent', http_status=?, error_code=?, error_message=?, next_retry_at=NULL, updated_at=? WHERE id=?",
      )
        .bind(status, classification.reason, classification.detail || null, nowIso, item.delivery_id)
        .run();
      await deactivatePushSubscriptionById(
        env,
        item.subscription_id,
        nowIso,
        classification.reason,
        status,
        classification.detail || null,
      );
      return;
    }

    // Either 'config_error' (401/403 VAPID mismatch — NEVER wipe subscribers) or 'transient' (429/5xx/network).
    summary.transientFailures += 1;
    if (classification.category === 'config_error') {
      summary.configErrors = (summary.configErrors || 0) + 1;
      logPushEvent('vapid_auth_rejected', {
        sub: tag,
        jobId: item.job_id,
        status,
        reason: classification.reason,
      });
    } else {
      logPushEvent('send_failed', {
        sub: tag,
        jobId: item.job_id,
        status: status > 0 ? status : 'network_error',
        reason: classification.reason,
      });
    }

    const nextRetryAt = computeRetryAtIso(attemptCount, nowMs, classification.retryAfterMs);

    if (classification.category === 'config_error') {
      await env.DB.prepare(
        "UPDATE notification_deliveries SET status='retry', http_status=?, error_code=?, error_message=?, next_retry_at=?, updated_at=? WHERE id=?",
      )
        .bind(status, classification.reason, classification.detail || null, nextRetryAt, nowIso, item.delivery_id)
        .run();
      await env.DB.prepare(
        'UPDATE push_subscriptions SET last_error_status=?, last_error_message=?, next_retry_at=?, updated_at=? WHERE id=?',
      )
        .bind(status, classification.reason, nextRetryAt, nowIso, item.subscription_id)
        .run();
      return;
    }

    const failRes = await recordPushTransientFailure(env, item.subscription_id, nowIso, {
      hasExtendedCols: true,
      status,
      errorMessage: classification.detail || classification.reason,
      nextRetryAt,
    });

    if (failRes.failCount >= PUSH_FAIL_DEACTIVATE_THRESHOLD) {
      summary.deactivated += 1;
      logPushEvent('repeated_failure_deactivated', {
        sub: tag,
        failCount: failRes.failCount,
      });
      await env.DB.prepare(
        "UPDATE notification_deliveries SET status='failed_permanent', http_status=?, error_code='transient_7d_expired', error_message=?, next_retry_at=NULL, updated_at=? WHERE id=?",
      )
        .bind(status, classification.detail || classification.reason, nowIso, item.delivery_id)
        .run();
      await deactivatePushSubscriptionById(
        env,
        item.subscription_id,
        nowIso,
        'transient_7d_expired',
        status,
        classification.detail || classification.reason,
      );
    } else {
      await env.DB.prepare(
        "UPDATE notification_deliveries SET status='retry', http_status=?, error_code=?, error_message=?, next_retry_at=?, updated_at=? WHERE id=?",
      )
        .bind(status, classification.reason, classification.detail || null, nextRetryAt, nowIso, item.delivery_id)
        .run();
    }
  });

  for (const jobId of touchedJobIds) {
    await rollupJobStatus(env, jobId, nowIso);
  }
}

// Legacy-schema fallback path (preserves full compatibility with unit tests mocking minimal D1).
async function runLegacyFanout(env, missions, dateString, summary, deps = {}) {
  let subscriptions = [];
  try {
    subscriptions =
      deps.subscriptions !== undefined ? deps.subscriptions : await listActivePushSubscriptions(env);
  } catch {
    logPushEvent('subscriptions_list_failed');
    return summary;
  }
  logPushEvent('subscriptions_eligible', { count: subscriptions.length });
  const claim = deps.claimImpl || ((id) => claimPushSlot(env, id, dateString));
  const missionContext =
    Array.isArray(missions?.missions) && missions.missions.length > 0
      ? { missions: missions.missions, totalVbucks: Number(missions.totalVbucks || 0) }
      : null;
  const sendImpl =
    deps.sendImpl ||
    ((sub) =>
      sendPushNotification(env, sub, dateString, deps.fetchImpl || fetch, null, { missionContext }));
  const recordFailure = deps.recordFailureImpl || ((id) => recordPushTransientFailure(env, id));
  const releaseClaim = deps.releaseImpl || ((id) => releasePushSlot(env, id, dateString));
  const deactivate = deps.deactivateImpl || ((id) => deactivatePushSubscriptionById(env, id));

  const recordTransientDeliveryFailure = async (sub, status, category = 'transient') => {
    const tag = subscriptionTag(sub.id);
    summary.transientFailures += 1;
    if (category === 'config_error') {
      summary.configErrors = (summary.configErrors || 0) + 1;
      logPushEvent('vapid_auth_rejected', { sub: tag, status });
    } else {
      logPushEvent('send_failed', { sub: tag, status: status > 0 ? status : 'network_error' });
    }
    if (category !== 'config_error') {
      let failCount = 0;
      try {
        const result = await recordFailure(sub.id);
        failCount = Number(result?.failCount ?? 0);
      } catch {
        // Bookkeeping must never fail the cron tick.
      }
      if (failCount >= PUSH_FAIL_DEACTIVATE_THRESHOLD) {
        summary.deactivated += 1;
        logPushEvent('repeated_failure_deactivated', { sub: tag, failCount });
        try {
          await deactivate(sub.id);
        } catch {
          // Best-effort.
        }
      }
    }
    try {
      await releaseClaim(sub.id);
    } catch {
      // Best-effort.
    }
  };

  for (const sub of subscriptions) {
    summary.checked += 1;
    const tag = subscriptionTag(sub.id);
    let claimed = false;
    try {
      claimed = await claim(sub.id);
    } catch {
      logPushEvent('send_failed', { sub: tag, reason: 'claim_error' });
      summary.skipped += 1;
      continue;
    }
    if (!claimed) {
      summary.skipped += 1;
      continue;
    }
    logPushEvent('send_attempted', { sub: tag });
    try {
      const response = await sendImpl(sub);
      const status = response?.status ?? 0;
      let bodyText = '';
      if (status >= 300 && typeof response?.text === 'function') {
        try {
          bodyText = await response.text();
        } catch {
          bodyText = '';
        }
      }
      const cls = classifyPushResponse(status, bodyText, response?.headers);
      if (cls.category === 'delivered') {
        summary.sent += 1;
        logPushEvent('send_succeeded', { sub: tag });
        if (deps.recordDeliveredImpl) await deps.recordDeliveredImpl(sub.id);
        else await recordPushDelivered(env, sub.id);
      } else if (cls.category === 'permanent') {
        summary.deactivated += 1;
        logPushEvent('stale_subscription_deactivated', { sub: tag, status });
        if (deps.deactivateImpl) await deps.deactivateImpl(sub.id);
        else await deactivatePushSubscriptionById(env, sub.id);
      } else {
        await recordTransientDeliveryFailure(sub, status, cls.category);
      }
    } catch {
      await recordTransientDeliveryFailure(sub, 0, 'transient');
    }
  }
  return summary;
}

// Fanout coordinator: verifies VAPID readiness, validates fresh mission data, detects newly
// available missions, creates durable jobs/deliveries when migrated, and dispatches pushes.
export async function runPushFanout(env, getMissions, dateString, deps = {}) {
  const summary = {
    checked: 0,
    sent: 0,
    skipped: 0,
    deactivated: 0,
    transientFailures: 0,
  };

  if (!env?.VAPID_PUBLIC_KEY || !env?.VAPID_PRIVATE_JWK) {
    logPushEvent('push_not_configured');
  } else if (!deps.sendImpl) {
    const vapidCheck = await verifyVapidKeyPair(env);
    if (!vapidCheck.valid) {
      logPushEvent('vapid_keypair_invalid', { reason: vapidCheck.reason });
      return summary;
    }
  }

  logPushEvent('fanout_started', { date: dateString });
  const caps = await detectSchemaCapabilities(env);

  let missions = null;
  try {
    missions = deps.missions !== undefined ? deps.missions : await getMissions();
  } catch {
    logPushEvent('missions_fetch_failed');
    if (caps.hasPipelineTables) {
      await processPipelineDeliveries(env, dateString, summary, deps);
    }
    return summary;
  }

  const missionCount = Array.isArray(missions?.missions) ? missions.missions.length : 0;
  const totalVbucks = Number(missions?.totalVbucks || 0);
  const cacheDate = deps.cacheDate !== undefined ? deps.cacheDate : missionCacheUtcDate(missions);
  const missionsFreshAndPresent =
    Boolean(missions) &&
    missionCount > 0 &&
    totalVbucks > 0 &&
    (cacheDate === null || cacheDate === undefined || cacheDate === dateString);

  if (missions && cacheDate !== null && cacheDate !== undefined && cacheDate !== dateString) {
    logPushEvent('missions_stale_cache', { cacheDate, date: dateString });
  } else if (!missions || missionCount === 0 || totalVbucks <= 0) {
    logPushEvent('missions_none', { missionCount, totalVbucks });
  } else {
    logPushEvent('missions_found', { missionCount, totalVbucks });
  }

  if (caps.hasPipelineTables) {
    if (missionsFreshAndPresent) {
      await detectAndEnqueueMissionJob(env, dateString, missions, deps);
    }
    await processPipelineDeliveries(env, dateString, summary, deps);
    return summary;
  }

  if (!missionsFreshAndPresent) {
    return summary;
  }
  return runLegacyFanout(env, missions, dateString, summary, deps);
}
