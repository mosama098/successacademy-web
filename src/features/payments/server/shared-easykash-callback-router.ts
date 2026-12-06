import "server-only";

// EasyKash permits one merchant callback URL. Preserve Success Academy's
// existing callback and relay only TAWWARHA's distinct UUID-v4 references.
// Success Academy's references are UUID-v4 + '-' + 16 hexadecimal characters.
// The TAWWARHA endpoint must independently verify HMAC and provider inquiry.
const TAWWARHA_CALLBACK_URL = "https://tawwarha.successacademy.training/api/easykash/callback";
const TAWWARHA_REFERENCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CALLBACK_BYTES = 64 * 1024;
const FORWARD_TIMEOUT_MS = 10_000;

type CallbackHandler = (request: Request) => Promise<Response>;

/**
 * Reference format only selects the destination; it is NOT authorization.
 * Both payment handlers independently validate the payment.
 */
export function createSharedEasyKashCallbackRouter(
  successAcademyHandler: CallbackHandler,
  forward: typeof fetch = fetch,
): CallbackHandler {
  return async function POST(request: Request): Promise<Response> {
    // Inspect a clone; the original request is preserved for legacy handling.
    let rawBody: string;
    try {
      rawBody = await request.clone().text();
    } catch {
      return successAcademyHandler(request);
    }
    if (Buffer.byteLength(rawBody, "utf8") > MAX_CALLBACK_BYTES) {
      return successAcademyHandler(request);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return successAcademyHandler(request);
    }
    const reference = payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).customerReference
      : null;
    if (typeof reference !== "string" || !TAWWARHA_REFERENCE.test(reference)) {
      return successAcademyHandler(request);
    }

    // Fixed HTTPS endpoint; never forward user headers, cookies or credentials.
    // Do not follow redirects; send the unchanged HMAC-signed JSON payload.
    let response: Response;
    try {
      response = await forward(TAWWARHA_CALLBACK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawBody,
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });
    } catch {
      // A forwarding error must never mark a Success Academy order paid.
      return Response.json({ ok: false, error: "tawwarha_callback_unavailable" }, noStore(503));
    }
    if (response.status >= 300 && response.status < 400) {
      return Response.json({ ok: false, error: "tawwarha_callback_redirect_rejected" }, noStore(502));
    }
    return new Response(response.body, {
      status: response.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  };
}

function noStore(status: number) {
  return { status, headers: { "Cache-Control": "no-store" } };
}
