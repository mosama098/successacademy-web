import { createConfiguredEasyKashCustomerRepository, createConfiguredEasyKashProvider } from "@/features/payments/server/easykash-factory";
import { createEasyKashCallbackHandler } from "@/features/payments/server/easykash-callback-handler";
import { createSharedEasyKashCallbackRouter } from "@/features/payments/server/shared-easykash-callback-router";
import { emitConfiguredNotificationEvent } from "@/features/payments/server/notification-webhook";
import { createConfiguredOrderService } from "@/features/payments/server/service-factory";
import { drainMetaPurchaseForOrder } from "@/features/payments/server/meta-purchase-delivery";

export const runtime = "nodejs";

const originalSuccessAcademyHandler = createEasyKashCallbackHandler({
  createService: createConfiguredOrderService,
  createProvider: createConfiguredEasyKashProvider,
  createCustomerRepository: createConfiguredEasyKashCustomerRepository,
  emitNotification: emitConfiguredNotificationEvent,
  drainMetaPurchase: drainMetaPurchaseForOrder,
});

// Continue to receive all merchant callbacks at the existing URL. Only
// TAWWARHA UUID-v4 references are relayed; legacy references use the exact
// existing Success Academy payment handler.
export const POST = createSharedEasyKashCallbackRouter(originalSuccessAcademyHandler);
