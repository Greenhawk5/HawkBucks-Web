// Web Push service worker. Scope: root (/sw.js). No offline caching, no PWA precache.

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function sanitizeRelativeUrl(raw, fallback = "/vbucks-missions") {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
  return trimmed.slice(0, 240);
}

self.addEventListener("push", (event) => {
  // Fallback copy synchronized with PUSH_STRINGS.en.
  const fallback = {
    title: "New Missions Available Today!",
    body: "New Missions are waiting for you on HawkBucks. Visit us today to explore the available Missions!",
    url: "/vbucks-missions",
    cta: "View Missions",
    tag: "hawkbucks-missions",
  };
  let isTestPayload = false;
  let data = { ...fallback };
  try {
    const incoming = event.data ? event.data.json() : null;
    if (incoming && typeof incoming === "object") {
      isTestPayload = Boolean(incoming.test);
      if (typeof incoming.title === "string" && incoming.title.trim()) {
        data.title = incoming.title.trim().slice(0, 120);
      }
      if (typeof incoming.body === "string" && incoming.body.trim()) {
        data.body = incoming.body.trim().slice(0, 200);
      }
      data.url = sanitizeRelativeUrl(incoming.url, fallback.url);
      if (typeof incoming.cta === "string" && incoming.cta.trim()) {
        data.cta = incoming.cta.trim().slice(0, 40);
      }
      if (typeof incoming.tag === "string" && incoming.tag.trim()) {
        data.tag = incoming.tag.trim().slice(0, 80);
      }
    }
  } catch {
    // Keep generic fallback; never leak parse errors.
  }

  const options = {
    body: data.body,
    icon: "/icon-192.png",
    badge: "/favicon.png",
    tag: data.tag,
    renotify: true,
    data: { url: data.url || "/" },
  };

  if (
    typeof Notification !== "undefined" &&
    typeof Notification.maxActions === "number" &&
    Notification.maxActions > 0 &&
    data.cta
  ) {
    options.actions = [{ action: "view", title: data.cta }];
  }

  const work = self.registration.showNotification(data.title, options).then(async () => {
    try {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const win of windows) {
        try {
          win.postMessage({
            type: "hawkbucks:push-received",
            title: data.title,
            body: data.body,
            cta: data.cta,
            url: data.url,
            tag: data.tag,
            test: isTestPayload,
            receivedAt: Date.now(),
          });
        } catch {
          // Telemetry postMessage to individual tab is best-effort.
        }
      }
    } catch {
      // Telemetry lookup must never fail notification handling.
    }
  });

  event.waitUntil(work);
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  const url = sanitizeRelativeUrl(raw, "/vbucks-missions");

  const promise = self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then(async (windows) => {
      for (const win of windows) {
        try {
          const u = new URL(win.url);
          if (u.pathname === url && "focus" in win) {
            return win.focus();
          }
        } catch {
          // Ignore unparseable client URLs.
        }
      }
      for (const win of windows) {
        try {
          if ("navigate" in win && "focus" in win) {
            const navigated = await win.navigate(url);
            return (navigated || win).focus();
          }
        } catch {
          // Fall through to openWindow.
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return undefined;
    });

  event.waitUntil(promise);
});

function base64UrlToUint8Array(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

self.addEventListener("pushsubscriptionchange", (event) => {
  const work = (async () => {
    try {
      const oldSub = event.oldSubscription;
      const oldEndpoint =
        oldSub && typeof oldSub.endpoint === "string" ? oldSub.endpoint : undefined;

      let nextSub = event.newSubscription || null;
      if (!nextSub) {
        let appServerKey = oldSub?.options?.applicationServerKey ?? null;
        if (!appServerKey) {
          const keyRes = await fetch("/api/push/public-key", { credentials: "same-origin" });
          if (keyRes.ok) {
            const keyData = await keyRes.json();
            if (typeof keyData?.publicKey === "string" && keyData.publicKey) {
              appServerKey = base64UrlToUint8Array(keyData.publicKey).buffer;
            }
          }
        }
        if (!appServerKey) return;
        nextSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey,
        });
      }

      const subJson = typeof nextSub.toJSON === "function" ? nextSub.toJSON() : null;
      if (!subJson?.endpoint || !subJson?.keys?.p256dh || !subJson?.keys?.auth) return;

      await fetch("/api/push/resubscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          subscription: {
            endpoint: subJson.endpoint,
            keys: subJson.keys,
            expirationTime: subJson.expirationTime ?? null,
          },
          oldEndpoint,
        }),
      });

      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const win of windows) {
        try {
          win.postMessage({ type: "hawkbucks:push-subscription-changed" });
        } catch {
          // Ignore postMessage failure.
        }
      }
    } catch {
      // Browser SW lifecycle cannot surface prompts; client status reconciles on next visit.
    }
  })();
  event.waitUntil(work);
});
