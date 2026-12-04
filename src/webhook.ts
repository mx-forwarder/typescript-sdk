export const WEBHOOK_DELIVERY_ID_HEADER = "X-MailForwarder-Delivery-ID";
export const WEBHOOK_TIMESTAMP_HEADER = "X-MailForwarder-Timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "X-MailForwarder-Signature-V2";
/** How far the timestamp may be from the local clock, either way. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/** A Fetch `Headers`, or a plain object such as Node's `req.headers` (any key case). */
export type WebhookHeaders = Headers | Record<string, string | string[] | undefined>;

export interface VerifyWebhookOptions {
  /** Default 300. */
  toleranceSeconds?: number;
  /** Epoch ms. For tests. */
  now?: () => number;
}

const encoder = new TextEncoder();

/**
 * True when the webhook was signed by MX Forwarder with `secret` within the tolerance.
 * `body` must be the raw request body as received: re-serialised JSON will not match.
 * During a secret rotation the header carries two signatures; either one passes.
 * Returns a Promise: `if (!verifyWebhook(...))` without `await` never rejects anything.
 */
export async function verifyWebhook(
  body: string | Uint8Array | ArrayBuffer,
  headers: WebhookHeaders,
  secret: string | undefined,
  opts: VerifyWebhookOptions = {}
): Promise<boolean> {
  const tolerance = opts.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
  // NaN would make every age check pass.
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new RangeError("toleranceSeconds must be a finite number, 0 or more");
  // A parsed object would otherwise become an empty body.
  if (typeof body !== "string" && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
    throw new TypeError("verifyWebhook needs the raw body: a string, Uint8Array/Buffer or ArrayBuffer");
  }
  // An empty key would accept bodies anyone can sign.
  if (!secret) return false;
  const deliveryId = header(headers, WEBHOOK_DELIVERY_ID_HEADER) ?? "";
  const timestamp = header(headers, WEBHOOK_TIMESTAMP_HEADER) ?? "";
  const signatures = header(headers, WEBHOOK_SIGNATURE_HEADER) ?? "";
  if (!deliveryId || !/^[0-9]+$/.test(timestamp)) return false;
  const nowSeconds = (opts.now ?? Date.now)() / 1000;
  const age = Math.abs(nowSeconds - Number(timestamp));
  if (!(age <= tolerance)) return false;

  const raw = typeof body === "string" ? encoder.encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body);
  const prefix = encoder.encode(`${deliveryId}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + raw.length);
  signed.set(prefix);
  signed.set(raw, prefix.length);
  const expected = await hmacSha256Hex(secret, signed);

  let ok = false;
  for (const part of signatures.split(",")) {
    const entry = part.trim();
    // No early exit: every entry is compared.
    if (entry.startsWith("v2=") && constantTimeEqual(entry.slice(3), expected)) ok = true;
  }
  return ok;
}

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
  // Every key that matches, in any case: a rotation's second signature may sit under another spelling.
  const want = name.toLowerCase();
  const found: string[] = [];
  for (const [key, value] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
    if (key.toLowerCase() === want && value !== undefined) found.push(...(Array.isArray(value) ? value : [value]));
  }
  return found.length ? found.join(",") : undefined;
}

async function hmacSha256Hex(secret: string, data: Uint8Array<ArrayBuffer>): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto is not available: use Node 20+, or a runtime with crypto.subtle");
  const key = await subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await subtle.sign("HMAC", key, data));
  let hex = "";
  for (const b of mac) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
