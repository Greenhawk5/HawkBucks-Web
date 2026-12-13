// Comprehensive E2E & cryptographic verification suite for web/worker push pipeline.
// Uses Node 22 built-in node:sqlite + real D1 migrations (0005 + 0019) + WebCrypto P-256/HKDF/AES-GCM.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

const workerDir = path.resolve(__dirname, "..");

async function loadPushModule() {
  const source = fs.readFileSync(path.join(workerDir, "push.js"), "utf8");
  return import(`data:text/javascript;base64,${Buffer.from(source, "utf8").toString("base64")}`);
}

function createRealMigratedD1() {
  const sqlite = new DatabaseSync(":memory:");
  const m0005 = fs.readFileSync(
    path.join(workerDir, "migrations", "0005_push_subscriptions.sql"),
    "utf8",
  );
  const m0019 = fs.readFileSync(
    path.join(workerDir, "migrations", "0019_notification_pipeline.sql"),
    "utf8",
  );
  sqlite.exec(m0005);
  sqlite.exec(m0019);

  function wrapStatement(sql, boundArgs = []) {
    return {
      bind(...args) {
        return wrapStatement(sql, args);
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...boundArgs);
        return { success: true, meta: { changes: Number(info.changes || 0) } };
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...boundArgs);
        return { success: true, results };
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        return stmt.get(...boundArgs) ?? null;
      },
    };
  }

  return {
    sqlite,
    prepare(sql) {
      return wrapStatement(sql, []);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) {
          out.push(await s.run());
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

async function generateVapidPair() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const privJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, "base64url"),
    Buffer.from(pubJwk.y, "base64url"),
  ]).toString("base64url");
  return { publicKey: rawPub, privateJwk: JSON.stringify(privJwk), verifyKey: kp.publicKey };
}

async function createBrowserSubscriber(endpoint, overrides = {}) {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const privJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const p256dh = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, "base64url"),
    Buffer.from(pubJwk.y, "base64url"),
  ]).toString("base64url");
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  const auth = Buffer.from(authBytes).toString("base64url");
  return {
    keyPair: kp,
    privJwk,
    p256dhBytes: Buffer.from(p256dh, "base64url"),
    authBytes,
    record: {
      endpoint,
      keys: { p256dh, auth },
      language: "en",
      ...overrides,
    },
  };
}

// Receiver-side RFC 8291 aes128gcm decryption using WebCrypto (mirrors real browser push engine).
async function decryptAes128GcmPayload(push, encryptedBody, uaKeyPair, uaPublicBytes, authSecret) {
  const body = encryptedBody instanceof Uint8Array ? encryptedBody : new Uint8Array(encryptedBody);
  assert.ok(body.length > 86, "RFC 8291 body must exceed 86-byte header");

  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(16, false);
  const idlen = body[20];
  assert.equal(idlen, 65, "RFC 8291 P-256 keyid length must be 65");
  assert.equal(rs, 4096);
  const asPublicRaw = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);

  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublicRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, uaKeyPair.privateKey, 256),
  );

  const enc = new TextEncoder();
  const prefix = enc.encode("WebPush: info\0");
  const keyInfo = new Uint8Array(prefix.length + uaPublicBytes.length + asPublicRaw.length);
  keyInfo.set(prefix, 0);
  keyInfo.set(uaPublicBytes, prefix.length);
  keyInfo.set(asPublicRaw, prefix.length + uaPublicBytes.length);

  // RFC 8291 §3.3: PRK_key = HKDF-Extract(salt=auth_secret, IKM=ecdh_secret)
  const ikm = await push.hkdfSha256(sharedSecret, authSecret, keyInfo, 32);
  const cek = await push.hkdfSha256(ikm, salt, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await push.hkdfSha256(ikm, salt, enc.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const decryptedPadded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ciphertext),
  );

  // Trim RFC 8291 record delimiter (0x02 followed by optional 0x00 padding).
  let end = decryptedPadded.length - 1;
  while (end >= 0 && decryptedPadded[end] === 0x00) end -= 1;
  assert.equal(decryptedPadded[end], 0x02, "final non-zero delimiter byte must be 0x02");
  return decryptedPadded.slice(0, end);
}

const jsonReq = (body) => ({ json: async () => body });

test("RFC 8291 spec cross-verification: WebCrypto encryptPushPayload matches independent OpenSSL HKDF/AES-GCM byte-for-byte & decrypts in browser", async () => {
  const push = await loadPushModule();
  const { createECDH, createCipheriv, hkdfSync } = require("node:crypto");

  // 1. Fresh P-256 UA keypair + fresh P-256 AS ephemeral keypair + random salt & auth_secret.
  const browser = await createBrowserSubscriber("https://fcm.googleapis.com/fcm/send/sub-rfc8291");
  const asEcdh = createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPrivRaw = asEcdh.getPrivateKey();
  const asPubRaw = asEcdh.getPublicKey();
  const asPrivKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: asPrivRaw.toString("base64url"),
      x: asPubRaw.subarray(1, 33).toString("base64url"),
      y: asPubRaw.subarray(33, 65).toString("base64url"),
    },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const asPubKey = await crypto.subtle.importKey(
    "raw",
    asPubRaw,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );

  const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16)));
  const plaintext = Buffer.from("When I grow up, I want to be a watermelon");

  // 2. Worker WebCrypto output under test:
  const actualBody = Buffer.from(
    await push.encryptPushPayload(
      { p256dh: browser.record.keys.p256dh, auth: browser.record.keys.auth },
      plaintext,
      { salt, serverKeyPair: { privateKey: asPrivKey, publicKey: asPubKey } },
    ),
  );

  // 3. Independent OpenSSL RFC 8291 §3.3 reference implementation:
  const ecdhSecret = asEcdh.computeSecret(browser.p256dhBytes);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    browser.p256dhBytes,
    asPubRaw,
  ]);
  // RFC 8291 §3.3: PRK_key = HKDF(salt=auth_secret, IKM=ecdh_secret)
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, browser.authBytes, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = Buffer.alloc(86);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = 65;
  asPubRaw.copy(header, 21);
  const expectedBody = Buffer.concat([header, ct, tag]);

  assert.equal(actualBody.toString("hex"), expectedBody.toString("hex"));

  // 4. Real WebCrypto browser-side decryption:
  const encrypted = await push.encryptPushPayload(
    { p256dh: browser.record.keys.p256dh, auth: browser.record.keys.auth },
    plaintext,
  );
  const roundTripPlaintext = await decryptAes128GcmPayload(
    push,
    encrypted,
    browser.keyPair,
    browser.p256dhBytes,
    browser.authBytes,
  );
  assert.equal(Buffer.from(roundTripPlaintext).toString("utf8"), plaintext.toString("utf8"));
});

test("VAPID verification rejects mismatched keys and verifies valid ES256 signatures", async () => {
  const push = await loadPushModule();
  const vapidA = await generateVapidPair();
  const vapidB = await generateVapidPair();

  const valid = await push.verifyVapidKeyPair({
    VAPID_PUBLIC_KEY: vapidA.publicKey,
    VAPID_PRIVATE_JWK: vapidA.privateJwk,
  });
  assert.equal(valid.valid, true);
  assert.ok(valid.keyHash);

  const mismatched = await push.verifyVapidKeyPair({
    VAPID_PUBLIC_KEY: vapidB.publicKey,
    VAPID_PRIVATE_JWK: vapidA.privateJwk,
  });
  assert.equal(mismatched.valid, false);
  assert.equal(mismatched.reason, "vapid_keypair_mismatch");
});

test("E2E real D1 SQLite: subscribe -> detect new missions -> fanout -> browser decrypts payload", async () => {
  const push = await loadPushModule();
  const db = createRealMigratedD1();
  const vapid = await generateVapidPair();
  const env = { DB: db, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_JWK: vapid.privateJwk };

  const desktop = await createBrowserSubscriber("https://fcm.googleapis.com/fcm/send/desktop-1", {
    language: "en",
    timezone: "America/Los_Angeles",
    expirationTime: Date.now() + 86_400_000,
  });
  const mobile = await createBrowserSubscriber("https://updates.push.services.mozilla.com/wpush/v2/mobile-1", {
    language: "es",
    timezone: "Europe/Madrid",
  });

  const subRes1 = await push.handlePushSubscribe(jsonReq({ subscription: desktop.record }), env);
  const subRes2 = await push.handlePushSubscribe(jsonReq({ subscription: mobile.record }), env);
  assert.equal(subRes1.status, 200);
  assert.equal(subRes2.status, 200);

  // Device status check confirms registered, active, matching VAPID key.
  const status1 = await push.handlePushStatus(jsonReq({ endpoint: desktop.record.endpoint }), env);
  assert.equal(status1.data.registered, true);
  assert.equal(status1.data.active, true);
  assert.equal(status1.data.staleVapidKey, false);

  const deliveredPayloads = [];
  const missionsDay1 = {
    lastUpdated: "2026-12-08T00:05:00.000Z",
    totalVbucks: 50,
    missions: [
      {
        id: "twine:1:50:Cat1",
        alertGuid: "guid-day1-twine",
        reward: 50,
        area: "Twine Peaks",
        mission: "Fight the Storm",
        zone: "Forest",
        powerLevel: 88,
      },
    ],
  };

  const summary = await push.runPushFanout(env, async () => missionsDay1, "2026-12-08", {
    nowIso: "2026-12-08T00:05:10.000Z",
    fetchImpl: async (url, init) => {
      assert.equal("Crypto-Key" in init.headers, false, "No legacy Crypto-Key header");
      assert.equal(init.headers["Content-Encoding"], "aes128gcm");
      assert.match(init.headers.Authorization, /^vapid t=/);
      deliveredPayloads.push({ url, body: init.body });
      return { status: 201 };
    },
  });

  assert.equal(summary.sent, 2, "Both desktop and mobile devices must receive Day 1 mission push");
  assert.equal(summary.transientFailures, 0);
  assert.equal(deliveredPayloads.length, 2);

  // Decrypt desktop notification in simulated browser and verify generic re-engagement copy, CTA, and /vbucks-missions URL without mission metadata leaks!
  const desktopReq = deliveredPayloads.find((d) => d.url === desktop.record.endpoint);
  const desktopText = Buffer.from(
    await decryptAes128GcmPayload(
      push,
      desktopReq.body,
      desktop.keyPair,
      desktop.p256dhBytes,
      desktop.authBytes,
    ),
  ).toString("utf8");
  const desktopJson = JSON.parse(desktopText);
  assert.equal(desktopJson.title, "New Missions Available Today!");
  assert.equal(
    desktopJson.body,
    "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
  );
  assert.equal(desktopJson.cta, "View Missions");
  assert.equal(desktopJson.url, "/vbucks-missions");
  assert.equal(desktopJson.tag, "hawkbucks-missions-2026-12-08");
  assert.doesNotMatch(
    desktopText,
    /Fight the Storm|Twine Peaks|Forest|V-Bucks|PL\s*88|\b50\b|\b88\b|guid-day1|twine:1:50/i,
  );

  // Decrypt Spanish mobile notification in simulated browser and verify generic localized copy + URL!
  const mobileReq = deliveredPayloads.find((d) => d.url === mobile.record.endpoint);
  const mobileText = Buffer.from(
    await decryptAes128GcmPayload(
      push,
      mobileReq.body,
      mobile.keyPair,
      mobile.p256dhBytes,
      mobile.authBytes,
    ),
  ).toString("utf8");
  const mobileJson = JSON.parse(mobileText);
  const esStrings = push.pushStringsFor("es");
  assert.equal(mobileJson.title, esStrings.title);
  assert.equal(mobileJson.body, esStrings.body);
  assert.equal(mobileJson.cta, esStrings.cta);
  assert.equal(mobileJson.url, "/es/vbucks-missions");
  assert.doesNotMatch(
    mobileText,
    /Fight the Storm|Twine Peaks|Forest|V-Bucks|PL\s*88|\b50\b|\b88\b|guid-day1|twine:1:50/i,
  );

  // Repeated cron tick with identical missions must send 0 duplicate pushes!
  const repeat = await push.runPushFanout(env, async () => missionsDay1, "2026-12-08", {
    nowIso: "2026-12-08T00:35:00.000Z",
    fetchImpl: async () => {
      throw new Error("Must never re-send identical missions");
    },
  });
  assert.equal(repeat.sent, 0);
  assert.equal(repeat.checked, 0);

  // Mid-day NEW mission appears alongside existing mission -> notify ONLY once for the NEW mission!
  const midDayMissions = {
    lastUpdated: "2026-12-08T12:00:00.000Z",
    totalVbucks: 80,
    missions: [
      missionsDay1.missions[0],
      {
        id: "plankerton:4:30:RTL",
        alertGuid: "guid-day1-plankerton-midday",
        reward: 30,
        area: "Plankerton",
        mission: "Ride the Lightning",
        zone: "The Suburbs",
        powerLevel: 34,
      },
    ],
  };

  // Unsubscribe desktop before mid-day drop -> only mobile should receive!
  await push.handlePushUnsubscribe(jsonReq({ endpoint: desktop.record.endpoint }), env);
  const midDayPayloads = [];
  const midSummary = await push.runPushFanout(env, async () => midDayMissions, "2026-12-08", {
    nowIso: "2026-12-08T12:00:10.000Z",
    fetchImpl: async (url, init) => {
      midDayPayloads.push({ url, body: init.body });
      return { status: 201 };
    },
  });
  assert.equal(midSummary.sent, 1, "Only remaining active device receives mid-day new mission");
  const midText = Buffer.from(
    await decryptAes128GcmPayload(
      push,
      midDayPayloads[0].body,
      mobile.keyPair,
      mobile.p256dhBytes,
      mobile.authBytes,
    ),
  ).toString("utf8");
  const midJson = JSON.parse(midText);
  assert.equal(midJson.title, esStrings.title);
  assert.equal(midJson.body, esStrings.body);
  assert.equal(midJson.cta, esStrings.cta);
  assert.doesNotMatch(
    midText,
    /Ride the Lightning|Plankerton|Suburbs|V-Bucks|\b30\b|\b34\b|\b80\b|guid-day1-plankerton/i,
  );

  // Verify diagnostics exposes counts & job history with ZERO secrets or endpoints!
  const diag = await push.handlePushDiagnostics(env);
  assert.equal(diag.status, 200);
  assert.equal(diag.data.vapidKeyMatch, true);
  assert.equal(diag.data.pipelineMigrated, true);
  assert.equal(diag.data.subscriptions.active, 1);
  assert.equal(diag.data.subscriptions.inactive, 1);
  assert.equal(diag.data.recentJobs.length, 2);
  const serializedDiag = JSON.stringify(diag.data);
  assert.equal(serializedDiag.includes(desktop.record.endpoint), false);
  assert.equal(serializedDiag.includes(mobile.record.endpoint), false);
});

test("E2E real D1 SQLite: failure recovery, 410 cleanup, 401 config error protection, backoff, and midnight expiry", async () => {
  const push = await loadPushModule();
  const db = createRealMigratedD1();
  const vapid = await generateVapidPair();
  const env = { DB: db, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_JWK: vapid.privateJwk };

  const healthy = await createBrowserSubscriber("https://push.example/healthy");
  const gone = await createBrowserSubscriber("https://push.example/gone");
  const flaky = await createBrowserSubscriber("https://push.example/flaky");
  const authErr = await createBrowserSubscriber("https://push.example/auth-err");

  for (const s of [healthy, gone, flaky, authErr]) {
    await push.handlePushSubscribe(jsonReq({ subscription: s.record }), env);
  }

  const missions = {
    lastUpdated: "2026-12-08T00:05:00.000Z",
    totalVbucks: 40,
    missions: [{ id: "canny:1:40:DTE", alertGuid: "g1", reward: 40, area: "Canny Valley", mission: "Destroy the Encampments", powerLevel: 64 }],
  };

  let flakyShouldRecover = false;
  let authShouldRecover = false;
  const tick1 = await push.runPushFanout(env, async () => missions, "2026-12-08", {
    nowIso: "2026-12-08T00:05:00.000Z",
    fetchImpl: async (url) => {
      if (url === gone.record.endpoint) return { status: 410, text: async () => "Gone" };
      if (url === flaky.record.endpoint && !flakyShouldRecover) return { status: 503, text: async () => "Busy" };
      if (url === authErr.record.endpoint && !authShouldRecover) return { status: 401, text: async () => "InvalidJwt" };
      return { status: 201 };
    },
  });

  assert.equal(tick1.sent, 1);
  assert.equal(tick1.deactivated, 1);
  assert.equal(tick1.transientFailures, 2);

  // Verify `gone` is permanently deactivated, while `flaky` and `authErr` remain active!
  const goneRow = await db.prepare("SELECT is_active, deactivated_reason FROM push_subscriptions WHERE endpoint=?").bind(gone.record.endpoint).first();
  assert.equal(goneRow.is_active, 0);
  assert.equal(goneRow.deactivated_reason, "push_410_gone");

  const authRow = await db.prepare("SELECT is_active, fail_count FROM push_subscriptions WHERE endpoint=?").bind(authErr.record.endpoint).first();
  assert.equal(authRow.is_active, 1, "401/403 VAPID error must never wipe subscriber");
  assert.equal(authRow.fail_count, 0, "401/403 config error must not count toward 7-day subscriber penalty");

  // Running 5 minutes later respects backoff (15 min for flaky, 60 min for config error) -> skips both!
  const tickTooEarly = await push.runPushFanout(env, async () => missions, "2026-12-08", {
    nowIso: "2026-12-08T00:10:00.000Z",
    fetchImpl: async () => {
      throw new Error("Backoff window must hold before next_retry_at");
    },
  });
  assert.equal(tickTooEarly.sent, 0);

  // Running 20 minutes later -> `flaky` is due & recovers, `authErr` still waits 60m!
  flakyShouldRecover = true;
  const tickRetry = await push.runPushFanout(env, async () => missions, "2026-12-08", {
    nowIso: "2026-12-08T00:25:00.000Z",
    fetchImpl: async (url) => {
      assert.equal(url, flaky.record.endpoint);
      return { status: 201 };
    },
  });
  assert.equal(tickRetry.sent, 1);

  // Midnight UTC rollover to next day: any leftover retry from 2026-12-08 expires cleanly
  // instead of sending stale yesterday alerts on 2026-12-09!
  const tickNextDayNoMissions = await push.runPushFanout(
    env,
    async () => ({ lastUpdated: "2026-12-09T00:05:00.000Z", totalVbucks: 0, missions: [] }),
    "2026-12-09",
    {
      nowIso: "2026-12-09T00:05:00.000Z",
      fetchImpl: async () => {
        throw new Error("Must never send yesterday's expired mission alerts after UTC rollover");
      },
    },
  );
  assert.equal(tickNextDayNoMissions.sent, 0);
  const expiredJob = await db.prepare("SELECT status FROM notification_jobs WHERE mission_date_utc='2026-12-08'").bind().first();
  assert.equal(expiredJob.status, "completed_with_errors");
});

test("E2E real D1 SQLite: concurrent workers & batchLimit chunking never duplicate deliveries", async () => {
  const push = await loadPushModule();
  const db = createRealMigratedD1();
  const vapid = await generateVapidPair();
  const env = { DB: db, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_JWK: vapid.privateJwk };

  const sentIds = [];
  for (let i = 0; i < 5; i += 1) {
    const sub = await createBrowserSubscriber(`https://push.example/device-${i}`);
    await push.handlePushSubscribe(jsonReq({ subscription: sub.record }), env);
  }

  const missions = {
    lastUpdated: "2026-12-08T01:00:00.000Z",
    totalVbucks: 35,
    missions: [{ id: "twine:2:35:RTD", alertGuid: "batch-g1", reward: 35, area: "Twine Peaks", mission: "Retrieve the Data", powerLevel: 100 }],
  };

  // Race two concurrent runPushFanout calls with batchLimit = 2 across the whole fanout!
  await Promise.all([
    push.runPushFanout(env, async () => missions, "2026-12-08", {
      nowIso: "2026-12-08T01:00:05.000Z",
      batchLimit: 2,
      fetchImpl: async (url) => {
        sentIds.push(url);
        return { status: 201 };
      },
    }),
    push.runPushFanout(env, async () => missions, "2026-12-08", {
      nowIso: "2026-12-08T01:00:06.000Z",
      batchLimit: 2,
      fetchImpl: async (url) => {
        sentIds.push(url);
        return { status: 201 };
      },
    }),
  ]);

  // Drain any remaining deliveries in subsequent ticks until all 5 complete!
  await push.runPushFanout(env, async () => missions, "2026-12-08", {
    nowIso: "2026-12-08T01:30:00.000Z",
    batchLimit: 2,
    fetchImpl: async (url) => {
      sentIds.push(url);
      return { status: 201 };
    },
  });

  assert.equal(sentIds.length, 5, "Each of 5 devices must be sent to exactly once across batched ticks");
  assert.equal(new Set(sentIds).size, 5, "No duplicate sends to any device");
  const job = await db.prepare("SELECT status, sent_count, target_count FROM notification_jobs").bind().first();
  assert.equal(job.status, "completed");
  assert.equal(job.sent_count, 5);
  assert.equal(job.target_count, 5);
});

test("parseWorldInfo enforces availableUntil and validFrom windows accurately", () => {
  const source = fs.readFileSync(path.join(workerDir, "index.js"), "utf8");
  const start = source.indexOf("const DEFAULT_LANGUAGE");
  const end = source.indexOf("async function saveMissionData");
  const localizationData = require(path.join(workerDir, "localization.json"));
  const { parseWorldInfo } = new Function(
    "localization",
    `${source.slice(start, end)}\nreturn { parseWorldInfo };`,
  )(localizationData);

  const worldInfo = {
    theaters: [
      {
        uniqueId: "twine",
        displayName: { en: "Twine Peaks" },
        tiles: [{ tileType: "AlwaysActive", zoneTheme: "/STW_Zones/World/ZoneThemes/ZT_TheForest/BP_ZT_TheForest.BP_ZT_TheForest_C" }],
      },
    ],
    missionAlerts: [
      {
        theaterId: "twine",
        availableMissionAlerts: [
          {
            tileIndex: 0,
            missionAlertGuid: "expired-yesterday",
            availableUntil: "2026-12-08T00:00:00.000Z",
            missionAlertRewards: { items: [{ itemType: "AccountResource:currency_mtxswap", quantity: 50 }] },
          },
          {
            tileIndex: 0,
            missionAlertGuid: "future-scheduled",
            validFrom: "2026-12-08T12:00:00.000Z",
            availableUntil: "2026-12-09T00:00:00.000Z",
            missionAlertRewards: { items: [{ itemType: "AccountResource:currency_mtxswap", quantity: 40 }] },
          },
          {
            tileIndex: 0,
            missionAlertGuid: "active-today",
            availableFrom: "2026-12-08T00:00:00.000Z",
            availableUntil: "2026-12-09T00:00:00.000Z",
            missionAlertRewards: { items: [{ itemType: "AccountResource:currency_mtxswap", quantity: 35 }] },
          },
        ],
      },
    ],
    missions: [
      {
        theaterId: "twine",
        availableMissions: [
          {
            tileIndex: 0,
            missionGenerator: "/SaveTheWorld/World/MissionGens/MissionGen_T1_VHT_Cat1FtS.MissionGen_T1_VHT_Cat1FtS_C",
            missionDifficultyInfo: { rowName: "Theater_Nightmare_Zone3" },
          },
        ],
      },
    ],
  };

  const atMidnightPlus1Sec = parseWorldInfo(worldInfo, "en", {
    nowMs: Date.parse("2026-12-08T00:00:01.000Z"),
  });
  assert.equal(atMidnightPlus1Sec.missions.length, 1);
  assert.equal(atMidnightPlus1Sec.missions[0].alertGuid, "active-today");
  assert.equal(atMidnightPlus1Sec.totalVbucks, 35);

  const afterScheduledRelease = parseWorldInfo(worldInfo, "en", {
    nowMs: Date.parse("2026-12-08T12:05:00.000Z"),
  });
  assert.equal(afterScheduledRelease.missions.length, 2);
  assert.equal(afterScheduledRelease.totalVbucks, 75);
});

test("handlePushTestMission delivers RFC8291 mission push exclusively to target device without side effects or duplicates", async () => {
  const push = await loadPushModule();
  const db = createRealMigratedD1();
  const vapid = await generateVapidPair();
  const env = {
    DB: db,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_JWK: vapid.privateJwk,
    VAPID_SUBJECT: "mailto:alerts@hawkbucks.com",
  };

  const targetSub = await createBrowserSubscriber("https://fcm.googleapis.com/fcm/send/admin-chrome");
  const otherSub = await createBrowserSubscriber("https://fcm.googleapis.com/fcm/send/ordinary-user");

  await push.handlePushSubscribe(jsonReq(targetSub.record), env);
  await push.handlePushSubscribe(jsonReq(otherSub.record), env);
  await db
    .prepare("UPDATE push_subscriptions SET last_notified_utc='2026-12-01' WHERE endpoint=?")
    .bind(targetSub.record.endpoint)
    .run();

  const sentRequests = [];
  const fetchImpl = async (url, init) => {
    sentRequests.push({ url, headers: init.headers, body: init.body });
    return { status: 201 };
  };

  // 1. First call executes isolated test mission pipeline strictly for admin-chrome.
  const firstRes = await push.handlePushTestMission(
    jsonReq({ endpoint: targetSub.record.endpoint, scenarioKey: "verify-isolated" }),
    env,
    {
      dateString: "2026-12-08",
      nowIso: "2026-12-08T12:00:00.000Z",
      fetchImpl,
    },
  );
  const firstData = firstRes.data;
  assert.equal(firstRes.status, 200);
  assert.equal(firstData.success, true);
  assert.equal(firstData.delivered, true);
  assert.equal(firstData.deduplicated, false);
  assert.equal(firstData.status, 201);
  assert.equal(firstData.jobStatus, "completed");
  assert.equal(firstData.deliveryStatus, "sent");
  assert.equal(firstData.targetCount, 1);
  assert.equal(firstData.sentCount, 1);
  assert.equal(firstData.testDateKey, "test:2026-12-08");
  assert.equal(sentRequests.length, 1, "Only target device may receive isolated mission push");
  assert.equal(sentRequests[0].url, targetSub.record.endpoint);

  // Decrypt actual wire payload to confirm generic mission-free content reached RFC8291 ciphertext.
  const decryptedText = new TextDecoder().decode(
    await decryptAes128GcmPayload(
      push,
      sentRequests[0].body,
      targetSub.keyPair,
      targetSub.p256dhBytes,
      targetSub.authBytes,
    ),
  );
  const decoded = JSON.parse(decryptedText);
  assert.equal(decoded.title, "New Missions Available Today!");
  assert.equal(
    decoded.body,
    "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
  );
  assert.equal(decoded.cta, "View Missions");
  assert.equal(decoded.url, "/vbucks-missions");
  assert.equal(decoded.tag, "hawkbucks-missions-test:2026-12-08");
  assert.doesNotMatch(
    decryptedText,
    /Fight the Storm|Twine Peaks|Forest|V-Bucks|\b50\b|\b88\b|isolated-test/i,
  );

  // Confirm ordinary user received 0 deliveries and target's last_notified_utc was NOT overwritten.
  const targetRow = await db
    .prepare("SELECT last_notified_utc FROM push_subscriptions WHERE endpoint=?")
    .bind(targetSub.record.endpoint)
    .first();
  assert.equal(targetRow.last_notified_utc, "2026-12-01");
  const totalDeliveries = await db
    .prepare("SELECT COUNT(*) AS cnt FROM notification_deliveries")
    .bind()
    .first();
  assert.equal(totalDeliveries.cnt, 1);

  // 2. Second identical call within same scenarioKey is deduplicated with zero duplicate pushes.
  const secondRes = await push.handlePushTestMission(
    jsonReq({ endpoint: targetSub.record.endpoint, scenarioKey: "verify-isolated" }),
    env,
    {
      dateString: "2026-12-08",
      nowIso: "2026-12-08T12:01:00.000Z",
      fetchImpl,
    },
  );
  const secondData = secondRes.data;
  assert.equal(secondRes.status, 200);
  assert.equal(secondData.success, true);
  assert.equal(secondData.delivered, false);
  assert.equal(secondData.deduplicated, true);
  assert.equal(sentRequests.length, 1, "Deduplicated replay must not send a second push");

  // 3. Subsequent normal runPushFanout sends to BOTH users cleanly without colliding with isolated test.
  const fanoutSummary = await push.runPushFanout(
    env,
    async () => ({
      lastUpdated: "2026-12-08T12:05:00.000Z",
      totalVbucks: 35,
      missions: [
        {
          id: "real-m1",
          alertGuid: "real-guid-1",
          reward: 35,
          area: "Stonewood",
          mission: "Retrieve the Data",
          zone: "Suburbs",
          powerLevel: 15,
        },
      ],
    }),
    "2026-12-08",
    {
      nowIso: "2026-12-08T12:05:00.000Z",
      fetchImpl,
    },
  );
  assert.equal(fanoutSummary.sent, 2, "Normal mission fanout must reach all active subscribers");
  assert.equal(sentRequests.length, 3);
});
