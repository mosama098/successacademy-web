import { configuredRelayStore, handleRelayDrain } from "@/features/payments/server/shared-easykash-relay";

export const runtime="nodejs";
export async function POST(request: Request) {
  if (process.env.TAWWARHA_SHARED_CALLBACK_ENABLED!=="1") return Response.json({ok:false},{status:503});
  try { return await handleRelayDrain(request,configuredRelayStore(),process.env.TAWWARHA_RELAY_DELIVERY_SECRET||"",
    process.env.TAWWARHA_RELAY_DRAIN_SECRET||""); }
  catch { return Response.json({ok:false,error:"relay_unavailable"},{status:503}); }
}
