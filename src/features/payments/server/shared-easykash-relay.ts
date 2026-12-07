import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const CALLBACK_FIELDS = ["ProductCode", "Amount", "ProductType", "PaymentMethod", "status", "easykashRef", "customerReference"] as const;
const MAX_AGE_MS = 5 * 60_000;
const RELAY_URL = "https://tawwarha.successacademy.training/api/easykash/relay";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RelayRegistration = { customerReference: string; kind: "course" | "shipping"; amountEgp: number; emailHash: string };
export type RelayJob = { customerReference: string; callbackJson: string; leaseId: string };
export type RelayEnqueueResult = { queued: boolean; duplicate: boolean; reviewRequired: boolean; observedPending: boolean };
export interface RelayStore {
  register(record: RelayRegistration & { nonce: string }): Promise<void>;
  find(reference: string): Promise<boolean>;
  enqueue(reference: string, callbackJson: string, gatewayReference: string): Promise<RelayEnqueueResult>;
  claim(reference?: string): Promise<RelayJob | null>;
  complete(reference: string, leaseId: string, delivered: boolean): Promise<void>;
}

function safeEqualHex(actual: string, expected: string) {
  if (!/^[a-f0-9]{64}$/i.test(actual)) return false;
  const a=Buffer.from(actual,"hex"),b=Buffer.from(expected,"hex");
  return a.length===b.length && timingSafeEqual(a,b);
}

export function verifyGatewayCallback(rawBody: string, merchantSecret: string) {
  if (merchantSecret.length<16 || rawBody.length>64*1024) return null;
  let payload: Record<string,unknown>;
  try { payload=JSON.parse(rawBody); } catch { return null; }
  if (!payload || typeof payload!=="object" || Array.isArray(payload) || CALLBACK_FIELDS.some(key=>
    typeof payload[key]!=="string" && typeof payload[key]!=="number")) return null;
  const signature=payload.signatureHash;
  if (typeof signature!=="string" || !/^[a-f0-9]{128}$/i.test(signature)) return null;
  const expected=createHmac("sha512",merchantSecret).update(CALLBACK_FIELDS.map(key=>String(payload[key])).join("")).digest("hex");
  if (!timingSafeEqual(Buffer.from(signature,"hex"),Buffer.from(expected,"hex"))) return null;
  const reference=payload.customerReference, gatewayReference=payload.easykashRef;
  if (typeof reference!=="string" || reference.length>128 || !reference ||
      typeof gatewayReference!=="string" || !gatewayReference || gatewayReference.length>256) return null;
  return {reference,gatewayReference,status:String(payload.status).toUpperCase(),payload};
}

export function signRelayMessage(body: string, timestamp: string, nonce: string, secret: string) {
  return createHmac("sha256",secret).update(`${timestamp}\n${nonce}\n${body}`).digest("hex");
}

export function verifyRelayMessage(request: Request, body: string, secret: string, now=Date.now()) {
  const timestamp=request.headers.get("x-tawwarha-relay-timestamp")||"";
  const nonce=request.headers.get("x-tawwarha-relay-nonce")||"";
  const signature=request.headers.get("x-tawwarha-relay-signature")||"";
  if (secret.length<32 || !/^\d{13}$/.test(timestamp) || Math.abs(now-Number(timestamp))>MAX_AGE_MS ||
      !UUID.test(nonce) || !safeEqualHex(signature,signRelayMessage(body,timestamp,nonce,secret))) return null;
  return nonce;
}

function json(value: unknown,status=200) { return Response.json(value,{status,headers:{"Cache-Control":"no-store"}}); }
function replayLegacy(request: Request, rawBody: string, legacy: (request: Request)=>Promise<Response>) {
  return legacy(new Request(request.url,{method:"POST",headers:request.headers,body:rawBody}));
}

export async function handlePausedSharedCallback(request: Request, legacy: (request: Request)=>Promise<Response>,
  merchantSecret: string) {
  const rawBody=await request.text();
  const verified=verifyGatewayCallback(rawBody,merchantSecret);
  // A signed bare UUID cannot be a historical Success Academy EasyKash attempt.
  // Keep it retryable if routing is paused while TAWWARHA links remain pending.
  if (verified && UUID.test(verified.reference)) return json({ok:false,error:"relay_paused"},503);
  return replayLegacy(request,rawBody,legacy);
}

export async function handleSharedCallback(request: Request, options: {
  legacy: (request: Request)=>Promise<Response>; store: RelayStore; merchantSecret: string;
  deliverySecret: string; fetchImpl?: typeof fetch;
}) {
  const rawBody=await request.text();
  if (!rawBody || rawBody.length>64*1024) return json({ok:false,error:"invalid_callback"},400);
  const verified=verifyGatewayCallback(rawBody,options.merchantSecret);
  if (!verified) return replayLegacy(request,rawBody,options.legacy);
  if (!UUID.test(verified.reference)) return replayLegacy(request,rawBody,options.legacy);
  try {
    if (!await options.store.find(verified.reference)) return replayLegacy(request,rawBody,options.legacy);
    const result=await options.store.enqueue(verified.reference,rawBody,verified.gatewayReference);
    // The spreadsheet commit is the acknowledgement boundary. Delivery can fail
    // without losing this authenticated callback; a drain retries it later.
    if (result.reviewRequired) return json({ok:true,reviewRequired:true});
    if (result.observedPending) return json({ok:true,pending:true});
    try { await drainRelayOnce(options.store,options.deliverySecret,options.fetchImpl,verified.reference); } catch {}
    return json({ok:true,queued:true,duplicate:result.duplicate});
  } catch {
    return json({ok:false,error:"relay_storage_unavailable"},503);
  }
}

export async function handleRelayRegistration(request: Request, store: RelayStore, secret: string, now=Date.now()) {
  const body=await request.text();
  if (!body || body.length>4096) return json({registered:false},400);
  const nonce=verifyRelayMessage(request,body,secret,now);
  if (!nonce) return json({registered:false,error:"unauthorized"},401);
  let value: unknown;
  try { value=JSON.parse(body); } catch { return json({registered:false},400); }
  if (!value || typeof value!=="object" || Array.isArray(value)) return json({registered:false},400);
  const record=value as Record<string,unknown>;
  if (!UUID.test(String(record.customerReference||"")) || !["course","shipping"].includes(String(record.kind)) ||
      !Number.isSafeInteger(record.amountEgp) || Number(record.amountEgp)<1 || Number(record.amountEgp)>1_000_000 ||
      typeof record.emailHash!=="string" || !/^[a-f0-9]{64}$/.test(record.emailHash)) return json({registered:false},400);
  try {
    await store.register({customerReference:String(record.customerReference),kind:record.kind as "course"|"shipping",
      amountEgp:Number(record.amountEgp),emailHash:record.emailHash,nonce});
    return json({registered:true},201);
  } catch { return json({registered:false,error:"registration_unavailable"},503); }
}

export async function drainRelayOnce(store: RelayStore, secret: string, fetchImpl: typeof fetch=fetch, reference?: string) {
  if (secret.length<32) throw new Error("relay_configuration_invalid");
  const job=await store.claim(reference);
  if (!job) return false;
  const body=JSON.stringify({customerReference:job.customerReference,gatewayCallback:job.callbackJson});
  const timestamp=String(Date.now()),nonce=randomUUID();
  let delivered=false;
  try {
    const response=await fetchImpl(RELAY_URL,{method:"POST",headers:{"Content-Type":"application/json",
      "X-Tawwarha-Relay-Timestamp":timestamp,"X-Tawwarha-Relay-Nonce":nonce,
      "X-Tawwarha-Relay-Signature":signRelayMessage(body,timestamp,nonce,secret)},
      body,cache:"no-store",signal:AbortSignal.timeout(8000)});
    const reply=await response.json().catch(()=>null);
    delivered=response.ok && reply?.received===true;
  } catch { delivered=false; }
  await store.complete(job.customerReference,job.leaseId,delivered);
  return delivered;
}

export async function handleRelayDrain(request: Request, store: RelayStore, secret: string, drainSecret: string,
  fetchImpl: typeof fetch=fetch) {
  const supplied=request.headers.get("x-success-academy-relay-drain-secret")||"";
  if (secret.length<32 || drainSecret.length<32 || supplied.length!==drainSecret.length ||
      !timingSafeEqual(Buffer.from(supplied),Buffer.from(drainSecret))) return json({ok:false},401);
  let attempted=0,delivered=0;
  try {
    for (let i=0;i<10;i++) {
      const job=await store.claim();
      if (!job) break;
      attempted++;
      const body=JSON.stringify({customerReference:job.customerReference,gatewayCallback:job.callbackJson});
      const timestamp=String(Date.now()),nonce=randomUUID();
      let success=false;
      try {
        const response=await fetchImpl(RELAY_URL,{method:"POST",headers:{"Content-Type":"application/json",
          "X-Tawwarha-Relay-Timestamp":timestamp,"X-Tawwarha-Relay-Nonce":nonce,
          "X-Tawwarha-Relay-Signature":signRelayMessage(body,timestamp,nonce,secret)},body,
          cache:"no-store",signal:AbortSignal.timeout(8000)});
        success=response.ok && (await response.json().catch(()=>null))?.received===true;
      } catch {}
      await store.complete(job.customerReference,job.leaseId,success);
      if (success) delivered++;
    }
    return json({ok:true,attempted,delivered});
  } catch { return json({ok:false,error:"relay_storage_unavailable",attempted,delivered},503); }
}

export class GoogleSheetsRelayStore implements RelayStore {
  constructor(private readonly url: string,private readonly secret: string,private readonly fetchImpl: typeof fetch=fetch) {
    if (!url.startsWith("https://") || secret.length<16) throw new Error("relay_configuration_invalid");
  }
  async register(record: RelayRegistration & {nonce:string}) { await this.execute("register_easykash_relay",record); }
  async find(reference: string) { return (await this.execute("find_easykash_relay",{customerReference:reference})).registered===true; }
  async enqueue(reference: string, callbackJson: string, gatewayReference: string) {
    const result=await this.execute("enqueue_easykash_relay",{customerReference:reference,callbackJson,gatewayReference});
    if (typeof result.queued!=="boolean" || typeof result.duplicate!=="boolean" ||
        typeof result.reviewRequired!=="boolean" || typeof result.observedPending!=="boolean")
      throw new Error("relay_storage_invalid");
    return result as RelayEnqueueResult;
  }
  async claim(reference?: string) {
    const result=await this.execute("claim_easykash_relay",{customerReference:reference||null});
    if (result.job===null) return null;
    if (!result.job || typeof result.job!=="object") throw new Error("relay_storage_invalid");
    const job=result.job as Record<string,unknown>;
    if (typeof job.customerReference!=="string" || typeof job.callbackJson!=="string" || typeof job.leaseId!=="string") throw new Error("relay_storage_invalid");
    return job as RelayJob;
  }
  async complete(reference: string,leaseId: string,delivered: boolean) {
    await this.execute("complete_easykash_relay",{customerReference:reference,leaseId,delivered});
  }
  private async execute(action: string,payload: Record<string,unknown>) {
    const response=await this.fetchImpl(this.url,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({domain:"payments",secret:this.secret,action,payload}),cache:"no-store",signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error("relay_storage_unavailable");
    const result=await response.json().catch(()=>null);
    if (!result || result.success!==true || !result.data || typeof result.data!=="object") throw new Error("relay_storage_unavailable");
    return result.data as Record<string,unknown>;
  }
}

export function configuredRelayStore() {
  return new GoogleSheetsRelayStore(process.env.PAYMENTS_SHEETS_WEBHOOK_URL||"",
    process.env.PAYMENTS_SHEETS_WEBHOOK_SECRET||"");
}
