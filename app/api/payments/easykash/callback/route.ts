import { createConfiguredEasyKashCustomerRepository, createConfiguredEasyKashProvider } from "@/features/payments/server/easykash-factory";
import { createEasyKashCallbackHandler } from "@/features/payments/server/easykash-callback-handler";
import { emitConfiguredNotificationEvent } from "@/features/payments/server/notification-webhook";
import { createConfiguredOrderService } from "@/features/payments/server/service-factory";
import { drainMetaPurchaseForOrder } from "@/features/payments/server/meta-purchase-delivery";
import { configuredRelayStore, handlePausedSharedCallback, handleSharedCallback } from "@/features/payments/server/shared-easykash-relay";

export const runtime = "nodejs";

const legacyCallback = createEasyKashCallbackHandler({
  createService: createConfiguredOrderService,
  createProvider: createConfiguredEasyKashProvider,
  createCustomerRepository: createConfiguredEasyKashCustomerRepository,
  emitNotification: emitConfiguredNotificationEvent,
  drainMetaPurchase: drainMetaPurchaseForOrder,
});

export async function POST(request: Request) {
  if (process.env.TAWWARHA_SHARED_CALLBACK_ENABLED !== "1")
    return process.env.EASYKASH_HMAC_SECRET
      ? handlePausedSharedCallback(request,legacyCallback,process.env.EASYKASH_HMAC_SECRET)
      : legacyCallback(request);
  if (!process.env.EASYKASH_HMAC_SECRET) return legacyCallback(request);
  try {
    return await handleSharedCallback(request, {legacy:legacyCallback,store:configuredRelayStore(),
      merchantSecret:process.env.EASYKASH_HMAC_SECRET,deliverySecret:process.env.TAWWARHA_RELAY_DELIVERY_SECRET||""});
  } catch { return Response.json({ok:false,error:"relay_unavailable"},{status:503,headers:{"Cache-Control":"no-store"}}); }
}
