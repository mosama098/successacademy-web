import { configuredRelayStore, handleRelayRegistration } from "@/features/payments/server/shared-easykash-relay";

export const runtime="nodejs";
export async function POST(request: Request) {
  if (process.env.TAWWARHA_SHARED_CALLBACK_ENABLED!=="1" || !process.env.EASYKASH_HMAC_SECRET ||
      !process.env.TAWWARHA_RELAY_DELIVERY_SECRET) return Response.json({registered:false},{status:503});
  try { return await handleRelayRegistration(request,configuredRelayStore(),process.env.TAWWARHA_RELAY_REGISTER_SECRET||""); }
  catch { return Response.json({registered:false,error:"registration_unavailable"},{status:503}); }
}
