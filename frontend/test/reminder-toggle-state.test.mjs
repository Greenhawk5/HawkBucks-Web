// Reminder toggle state machine — behavioural regression tests.
//
// These drive the REAL canonical enable/disable/resolve implementation in
// src/lib/reminders.ts against a fake browser (service worker + PushManager +
// Notification + localStorage) and a stubbed server boundary. Nothing about
// the toggle logic itself is mocked: the bug being guarded against lived in
// that logic, so mocking it away would make these tests vacuous.
//
// Run with: npm run test:server (needs --experimental-test-module-mocks).
import assert from "node:assert/strict";
import test from "node:test";

const STORAGE_KEY = "hawkbucks.notifications.enabled";

/** Mutable server boundary, swapped per test through the single module mock. */
const server = {
  publicKeyResult: () => ({ publicKey: "BPUB" }),
  subscribeResult: () => ({ success: true }),
  unsubscribeResult: () => ({ success: true }),
  statusResult: () => ({ success: true, registered: true, active: true, staleVapidKey: false }),
  calls: [],
};

test.before(() => {
  test.mock.module("@/services/push.loader", {
    namedExports: {
      loadPushPublicKey: async () => server.publicKeyResult(),
      subscribePush: async ({ data }) => {
        server.calls.push(["subscribe", data.endpoint, data.language]);
        return server.subscribeResult();
      },
      unsubscribePush: async ({ data }) => {
        server.calls.push(["unsubscribe", data.endpoint]);
        return server.unsubscribeResult();
      },
      checkPushStatus: async ({ data }) => {
        server.calls.push(["status", data.endpoint]);
        return server.statusResult();
      },
    },
  });
});

test.beforeEach(() => {
  server.publicKeyResult = () => ({ publicKey: "BPUB" });
  server.subscribeResult = () => ({ success: true });
  server.unsubscribeResult = () => ({ success: true });
  server.statusResult = () => ({
    success: true,
    registered: true,
    active: true,
    staleVapidKey: false,
  });
  server.calls = [];
});

/**
 * Install a fake browser. `registrationMode`:
 *   "present" — a registration whose pushManager reflects the live subscription
 *   "absent"  — getRegistration() resolves null
 *   "hangs"   — getRegistration() never settles
 */
function installBrowser({
  registrationMode = "present",
  requestPermission = "granted",
  initialPermission = "granted",
  unsubscribeThrows = false,
  optIn = false,
  existingSubscription = false,
} = {}) {
  const store = new Map([[STORAGE_KEY, optIn ? "1" : "0"]]);
  const registerCalls = [];
  let subscription = existingSubscription ? makeSubscription("https://push.example/seed") : null;
  let permission = initialPermission;

  function makeSubscription(endpoint) {
    return {
      endpoint,
      async unsubscribe() {
        if (unsubscribeThrows) throw new Error("unsubscribe failed");
        subscription = null;
        return true;
      },
      toJSON() {
        return { endpoint, keys: { p256dh: "P", auth: "A" } };
      },
    };
  }

  const registration = {
    pushManager: {
      async getSubscription() {
        return subscription;
      },
      async subscribe() {
        subscription = makeSubscription("https://push.example/new");
        return subscription;
      },
    },
  };

  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
    PushManager: function () {},
    Notification: {
      get permission() {
        return permission;
      },
    },
  };

  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Notification", {
    value: {
      get permission() {
        return permission;
      },
      async requestPermission() {
        permission = requestPermission;
        return requestPermission;
      },
    },
    configurable: true,
    writable: true,
  });

  const never = new Promise(() => {});
  const lookup = () => {
    if (registrationMode === "hangs") return never;
    if (registrationMode === "absent") return Promise.resolve(null);
    return Promise.resolve(registration);
  };
  Object.defineProperty(globalThis, "navigator", {
    value: {
      serviceWorker: {
        getRegistration: lookup,
        // `ready` also hangs when there is no active worker, mirroring a real
        // first visit; subscribeForPush must survive that.
        get ready() {
          return registrationMode === "present" ? Promise.resolve(registration) : never;
        },
        async register(scriptURL, options) {
          registerCalls.push({ scriptURL, options });
          return registration;
        },
      },
    },
    configurable: true,
    writable: true,
  });

  return {
    store,
    registerCalls,
    get subscription() {
      return subscription;
    },
    get optIn() {
      return store.get(STORAGE_KEY);
    },
  };
}

const load = () => import("@/lib/reminders");

test("toggle: enabled -> disabled -> enabled -> disabled without reload", async () => {
  const browser = installBrowser();
  const m = await load();

  assert.equal((await m.resolveReminderState()).state, "off", "starts off");

  assert.equal((await m.enableReminderNotifications("en")).state, "on");
  assert.equal((await m.resolveReminderState()).state, "on", "first enable turns ON");

  assert.equal((await m.disableReminderNotifications()).state, "off");
  assert.equal((await m.resolveReminderState()).state, "off", "disable turns OFF");

  // The critical direction: a second enable must work after a disable.
  assert.equal((await m.enableReminderNotifications("en")).state, "on");
  assert.equal((await m.resolveReminderState()).state, "on", "re-enable turns ON again");

  assert.equal((await m.disableReminderNotifications()).state, "off");
  assert.equal((await m.resolveReminderState()).state, "off", "and OFF once more");

  assert.equal(browser.subscription, null, "no subscription left behind");
  assert.equal(browser.optIn, "0", "opt-in flag tracks the final state");
});

test("disable removes the browser subscription and clears the local opt-in", async () => {
  const browser = installBrowser({ optIn: true, existingSubscription: true });
  const m = await load();
  assert.equal((await m.resolveReminderState()).state, "on");

  const result = await m.disableReminderNotifications();

  assert.equal(result.ok, true);
  assert.equal(result.state, "off");
  assert.equal(browser.subscription, null, "subscription really unsubscribed");
  assert.equal(browser.optIn, "0", "local flag cleared");
  assert.ok(
    server.calls.some(([kind, endpoint]) => kind === "unsubscribe" && endpoint),
    "server-side row deactivated with the real endpoint",
  );
});

test("enable persists opt-in, creates a subscription, and registers server side", async () => {
  const browser = installBrowser();
  const m = await load();

  const result = await m.enableReminderNotifications("en");

  assert.equal(result.ok, true);
  assert.equal(result.state, "on");
  assert.ok(browser.subscription, "browser subscription exists");
  assert.equal(browser.optIn, "1", "opt-in persisted");
  assert.ok(
    server.calls.some(([kind]) => kind === "subscribe"),
    "backend registration issued",
  );
});

test("failed disable preserves the previous ON state", async () => {
  const browser = installBrowser({
    optIn: true,
    existingSubscription: true,
    unsubscribeThrows: true,
  });
  const m = await load();

  const result = await m.disableReminderNotifications();

  assert.equal(result.ok, false, "failure is reported");
  assert.equal(result.state, "off");
  assert.equal(browser.subscription?.endpoint, "https://push.example/seed", "subscription intact");
  assert.equal(browser.optIn, "1", "opt-in untouched so the UI stays ON");
  assert.equal((await m.resolveReminderState()).state, "on", "canonical state still ON");
});

test("server deactivate failure after browser unsubscribe reports OFF, not a false ON", async () => {
  const browser = installBrowser({ optIn: true, existingSubscription: true });
  server.unsubscribeResult = () => ({ success: false });
  const m = await load();

  const result = await m.disableReminderNotifications();
  const resolved = await m.resolveReminderState();

  assert.equal(result.ok, false, "partial failure is surfaced");
  assert.equal(result.state, "off");
  assert.equal(resolved.state, "off", "the browser subscription is gone, so the true state is OFF");
  assert.equal(browser.subscription, null);
  // The reported failure must never claim the control is still enabled.
  assert.notEqual(result.state, "on");
});

test("service worker lookup that never settles cannot hang resolution", async () => {
  installBrowser({ registrationMode: "hangs" });
  const m = await load();

  // A bare `getRegistration()` await would leave this promise pending forever,
  // which is what used to leave the control stuck disabled.
  const state = await m.resolveReminderState();

  assert.equal(state.state, "off", "resolves deterministically as OFF");
});

test("an unknowable registration state is never reported as a successful unsubscribe", async () => {
  installBrowser({ registrationMode: "hangs" });
  const m = await load();

  const result = await m.disableReminderNotifications();

  assert.equal(result.ok, false, "unknown browser state must not claim success");
  assert.equal(result.state, "off");
});

test("absent registration is a definite answer, not a failure", async () => {
  const browser = installBrowser({ registrationMode: "absent", optIn: true });
  const m = await load();

  // No registration means no subscription exists, so disable is a no-op that
  // legitimately succeeds and clears the stale opt-in flag.
  const result = await m.disableReminderNotifications();

  assert.equal(result.ok, true);
  assert.equal(result.state, "off");
  assert.equal(browser.optIn, "0");
});

test("blocked permission never re-prompts and reports blocked", async () => {
  const browser = installBrowser({ initialPermission: "denied" });
  const m = await load();

  assert.equal((await m.resolveReminderState()).state, "blocked");
  const result = await m.enableReminderNotifications("en");

  assert.equal(result.ok, false);
  assert.equal(result.state, "blocked", "caller can explain why nothing happened");
  assert.equal(browser.optIn, "0", "no opt-in recorded for a blocked browser");
});

test("denied permission does not hide an opted-in subscription or prevent disabling it", async () => {
  const browser = installBrowser({
    initialPermission: "denied",
    optIn: true,
    existingSubscription: true,
  });
  const m = await load();

  assert.equal((await m.resolveReminderState()).state, "on");
  const result = await m.disableReminderNotifications();

  assert.equal(result.ok, true);
  assert.equal(result.state, "off");
  assert.equal(browser.subscription, null);
  assert.equal(browser.optIn, "0");
  assert.ok(server.calls.some(([kind]) => kind === "unsubscribe"));
});

test("pre-existing subscription without opt-in resolves OFF and re-enable is idempotent", async () => {
  const browser = installBrowser({ existingSubscription: true, optIn: false });
  const m = await load();

  assert.equal((await m.resolveReminderState()).state, "off", "no opt-in recorded");

  const result = await m.enableReminderNotifications("en");
  assert.equal(result.ok, true);
  assert.equal(result.state, "on");
  assert.equal(browser.subscription?.endpoint, "https://push.example/seed", "reused, not replaced");
});

test("permission denied during enable reports blocked rather than a generic failure", async () => {
  installBrowser({ initialPermission: "default", requestPermission: "denied" });
  const m = await load();

  const result = await m.enableReminderNotifications("en");

  assert.equal(result.ok, false);
  assert.equal(result.state, "blocked");
  assert.equal((await m.resolveReminderState()).state, "blocked");
});

test("unsupported browsers resolve as unsupported, never as a hang", async () => {
  // No PushManager on window => isPushSupported() is false.
  const win = { localStorage: { getItem: () => null, setItem: () => {} } };
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true });
  const m = await load();

  assert.equal((await m.resolveReminderState()).state, "unsupported");
  const result = await m.enableReminderNotifications("en");
  assert.equal(result.ok, false);
  assert.equal(result.state, "unsupported");
});

test("backend registration failure rolls back newly created browser subscription and reports setupFailed", async () => {
  const browser = installBrowser({ existingSubscription: false });
  server.subscribeResult = () => ({ success: false });
  const m = await load();

  const result = await m.enableReminderNotifications("en");

  assert.equal(result.ok, false);
  assert.equal(result.state, "off");
  assert.equal(result.reason, "setupFailed");
  assert.equal(browser.optIn, "0");
  assert.equal(
    browser.subscription,
    null,
    "orphan newly created browser subscription must be rolled back",
  );
});

test("expired or backend-deactivated subscription resolves as expired and re-enable repairs it", async () => {
  const browser = installBrowser({ existingSubscription: true, optIn: true });
  server.statusResult = () => ({
    success: true,
    registered: true,
    active: false,
    staleVapidKey: false,
  });
  const m = await load();

  const resolved = await m.resolveReminderState({ verifyBackend: true });
  assert.equal(resolved.state, "expired");
  assert.equal(resolved.reason, "expired");

  server.statusResult = () => ({
    success: true,
    registered: true,
    active: true,
    staleVapidKey: false,
  });
  const reEnabled = await m.enableReminderNotifications("es");
  assert.equal(reEnabled.ok, true);
  assert.equal(reEnabled.state, "on");
  assert.equal(browser.optIn, "1");
});

test("changing language syncs active push subscription language cleanly", async () => {
  installBrowser({ existingSubscription: true, optIn: true });
  const m = await load();

  const ok = await m.syncReminderSubscriptionLanguage("fr");
  assert.equal(ok, true);
  assert.ok(server.calls.some(([kind, , lang]) => kind === "subscribe" && lang === "fr"));
});

test("service worker executes push, notificationclick (focus/openWindow), and pushsubscriptionchange runtime flows", async () => {
  const { readFile } = await import("node:fs/promises");
  const vm = await import("node:vm");
  const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

  const listeners = new Map();
  const shownNotifications = [];
  const openedWindows = [];
  const postedMessages = [];
  const fetchedCalls = [];
  let focusedWindow = null;

  const newSub = {
    endpoint: "https://push.example/rotated-new",
    expirationTime: 9999999999999,
    toJSON() {
      return {
        endpoint: this.endpoint,
        expirationTime: this.expirationTime,
        keys: { p256dh: "NEW_P256", auth: "NEW_AUTH" },
      };
    },
  };

  const sandbox = {
    URL,
    TextEncoder,
    TextDecoder,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    Uint8Array,
    Notification: { maxActions: 2 },
    fetch: async (url, init) => {
      fetchedCalls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ publicKey: "BPUB" }) };
    },
    self: {
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      skipWaiting: async () => undefined,
      clients: {
        claim: async () => undefined,
        matchAll: async () => [
          {
            url: "https://hawkbucks.com/admin",
            postMessage: (msg) => postedMessages.push(msg),
          },
        ],
        openWindow: async (url) => {
          openedWindows.push(url);
          return { url };
        },
      },
      registration: {
        showNotification: async (title, opts) => {
          shownNotifications.push({ title, opts });
        },
        pushManager: {
          subscribe: async () => newSub,
        },
      },
    },
  };

  vm.runInNewContext(swSource, sandbox);

  // 1. Simulate incoming push event with generic re-engagement payload while website is closed.
  const pushWaits = [];
  listeners.get("push")({
    data: {
      json: () => ({
        title: "New Missions Available Today!",
        body: "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
        cta: "View Missions",
        url: "/es/vbucks-missions",
        tag: "hawkbucks-missions-2026-12-08",
      }),
    },
    waitUntil: (p) => pushWaits.push(p),
  });
  await Promise.all(pushWaits);
  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, "New Missions Available Today!");
  assert.equal(
    shownNotifications[0].opts.body,
    "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
  );
  assert.equal(shownNotifications[0].opts.actions[0].title, "View Missions");
  assert.equal(shownNotifications[0].opts.data.url, "/es/vbucks-missions");
  assert.equal(postedMessages.length, 1);
  assert.equal(postedMessages[0].type, "hawkbucks:push-received");
  assert.equal(postedMessages[0].title, "New Missions Available Today!");
  assert.equal(postedMessages[0].cta, "View Missions");
  assert.equal(postedMessages[0].url, "/es/vbucks-missions");

  // 1b. Simulate malformed/empty push payload -> sw.js falls back cleanly to generic English copy & CTA.
  const emptyWaits = [];
  listeners.get("push")({
    data: { json: () => null },
    waitUntil: (p) => emptyWaits.push(p),
  });
  await Promise.all(emptyWaits);
  assert.equal(shownNotifications.length, 2);
  assert.equal(shownNotifications[1].title, "New Missions Available Today!");
  assert.equal(
    shownNotifications[1].opts.body,
    "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
  );
  assert.equal(shownNotifications[1].opts.actions[0].title, "View Missions");
  assert.equal(shownNotifications[1].opts.data.url, "/vbucks-missions");

  // 2. Simulate notificationclick when all tabs are closed -> openWindow('/es/vbucks-missions').
  sandbox.self.clients.matchAll = async () => [];
  const clickWaits = [];
  let closed = false;
  listeners.get("notificationclick")({
    notification: {
      data: { url: "/es/vbucks-missions" },
      close: () => {
        closed = true;
      },
    },
    waitUntil: (p) => clickWaits.push(p),
  });
  await Promise.all(clickWaits);
  assert.equal(closed, true);
  assert.deepEqual(openedWindows, ["/es/vbucks-missions"]);

  // 3. Simulate notificationclick when a matching tab is already open -> focuses existing tab cleanly.
  sandbox.self.clients.matchAll = async () => [
    {
      url: "https://hawkbucks.com/es/vbucks-missions",
      focus: async () => {
        focusedWindow = "focused-existing";
        return focusedWindow;
      },
    },
  ];
  const focusWaits = [];
  listeners.get("notificationclick")({
    notification: { data: { url: "/es/vbucks-missions" }, close: () => {} },
    waitUntil: (p) => focusWaits.push(p),
  });
  await Promise.all(focusWaits);
  assert.equal(focusedWindow, "focused-existing");

  // 4. Malicious protocol-relative click URL '//evil.example' is sanitized safely back to '/vbucks-missions'.
  openedWindows.length = 0;
  sandbox.self.clients.matchAll = async () => [];
  const evilWaits = [];
  listeners.get("notificationclick")({
    notification: { data: { url: "//evil.example/phish" }, close: () => {} },
    waitUntil: (p) => evilWaits.push(p),
  });
  await Promise.all(evilWaits);
  assert.deepEqual(openedWindows, ["/vbucks-missions"]);

  // 5. Simulate browser pushsubscriptionchange rotation -> re-subscribes & calls POST /api/push/resubscribe.
  const subChangeWaits = [];
  listeners.get("pushsubscriptionchange")({
    oldSubscription: {
      endpoint: "https://push.example/rotated-old",
      options: { applicationServerKey: new Uint8Array(65).fill(4).buffer },
    },
    waitUntil: (p) => subChangeWaits.push(p),
  });
  await Promise.all(subChangeWaits);
  const resubCall = fetchedCalls.find((c) => c.url === "/api/push/resubscribe");
  assert.ok(resubCall, "SW must call /api/push/resubscribe on subscription rotation");
  const resubBody = JSON.parse(resubCall.init.body);
  assert.equal(resubBody.subscription.endpoint, "https://push.example/rotated-new");
  assert.equal(resubBody.oldEndpoint, "https://push.example/rotated-old");
});

test("suppressed or hung Notification.requestPermission does not lock toggle in pending permanently", async () => {
  const browser = installBrowser({ initialPermission: "default" });
  globalThis.Notification.requestPermission = () => new Promise(() => {});
  const m = await load();

  const result = await m.enableReminderNotifications("en", { permissionTimeoutMs: 50 });
  assert.equal(result.ok, false);
  assert.equal(result.state, "off");
  assert.equal(result.reason, "permissionDismissed");

  // Confirm canonical registration always passes updateViaCache: 'none' once permission is granted.
  globalThis.Notification.requestPermission = async () => "granted";
  const enabled = await m.enableReminderNotifications("en");
  assert.equal(enabled.ok, true);
  assert.deepEqual(browser.registerCalls, [
    { scriptURL: "/sw.js", options: { scope: "/", updateViaCache: "none" } },
  ]);
});
