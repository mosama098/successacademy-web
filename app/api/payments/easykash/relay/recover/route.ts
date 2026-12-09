import { configuredRelayStore, handleRelayRecovery, handleRelayStatus } from "@/features/payments/server/shared-easykash-relay";

export const runtime="nodejs";
export async function GET(request: Request) {
  if (process.env.TAWWARHA_SHARED_CALLBACK_ENABLED!=="1") return Response.json({ok:false},{status:503});
  try { return await handleRelayStatus(request,configuredRelayStore(),process.env.TAWWARHA_RELAY_RECOVERY_SECRET||""); }
  catch { return Response.json({ok:false,error:"recovery_unavailable"},{status:503}); }
}
export async function POST(request: Request) {
  if (process.env.TAWWARHA_SHARED_CALLBACK_ENABLED!=="1") return Response.json({ok:false},{status:503});
  try { return await handleRelayRecovery(request,configuredRelayStore(),{
    recoverySecret:process.env.TAWWARHA_RELAY_RECOVERY_SECRET||"",
    merchantSecret:process.env.EASYKASH_HMAC_SECRET||"",
    apiKey:process.env.EASYKASH_API_KEY||"",
    deliverySecret:process.env.TAWWARHA_RELAY_DELIVERY_SECRET||"",
  }); }
  catch { return Response.json({ok:false,error:"recovery_unavailable"},{status:503}); }
}
