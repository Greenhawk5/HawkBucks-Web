import { createServerFn } from "@tanstack/react-start";

/**
 * Push subscription server functions.
 * Browser -> server function -> HAWKBUCKS_API Service Binding -> Worker.
 * VAPID private material never enters this file or the client bundle.
 */
export const loadPushPublicKey = createServerFn({ method: "GET" }).handler(async () => {
  const { fetchPushPublicKeyServer } = await import("./push.server");
  return fetchPushPublicKeyServer();
});

export interface PushSubscribeInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  language?: string;
  timezone?: string | null;
  expirationTime?: number | null;
}

export const subscribePush = createServerFn({ method: "POST" })
  .validator((input: PushSubscribeInput) => input)
  .handler(async ({ data }) => {
    const { subscribePushServer } = await import("./push.server");
    return subscribePushServer(data);
  });

export const unsubscribePush = createServerFn({ method: "POST" })
  .validator((input: { endpoint: string }) => input)
  .handler(async ({ data }) => {
    const { unsubscribePushServer } = await import("./push.server");
    return unsubscribePushServer(data);
  });

export const checkPushStatus = createServerFn({ method: "POST" })
  .validator((input: { endpoint: string }) => input)
  .handler(async ({ data }) => {
    const { checkPushStatusServer } = await import("./push.server");
    return checkPushStatusServer(data);
  });
