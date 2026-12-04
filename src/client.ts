import { Http, type FetchLike } from "./http";
import { Inbox, assertInboxId } from "./inbox";
import { assertTag } from "./tags";

export const DEFAULT_BASE_URL = "https://mx-forwarder.com";

export interface ClientOptions {
  /** Default: the MXF_API_KEY environment variable. */
  apiKey?: string;
  /** Default: MXF_BASE_URL, else https://mx-forwarder.com. */
  baseUrl?: string;
  /** Default: the global fetch. */
  fetch?: FetchLike;
  /** For tests of the SDK itself. */
  now?: () => number;
  /** For tests of the SDK itself. */
  sleep?: (ms: number) => Promise<void>;
}

export const INVALID_API_KEY = "The API key contains a space, line break, control or non-ASCII character. Check MXF_API_KEY.";

export interface CreateInboxOptions {
  label?: string;
  /** Default tag for the returned handle: address(), waits, purge and ingest use it unless told otherwise. */
  tag?: string;
  /** Optional: also deliver each email to this webhook. */
  webhookUrl?: string;
}

interface AddressRow {
  id: string;
  local_part: string;
  domain?: string;
  email?: string;
  kind?: string;
  label?: string | null;
}

export class MxForwarder {
  readonly baseUrl: string;
  readonly #http: Http;
  readonly #now: () => number;
  readonly #sleep: ((ms: number) => Promise<void>) | undefined;

  constructor(opts: ClientOptions = {}) {
    const env = processEnv();
    // Only an absent key falls back to the environment: an explicit "" must not pick up another key.
    const apiKey = opts.apiKey === undefined ? env.MXF_API_KEY || undefined : opts.apiKey;
    if (!apiKey) throw new Error("MX Forwarder API key missing: pass { apiKey } or set MXF_API_KEY");
    // Visible ASCII only: runtimes quote an invalid header value, key included, in their error.
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new TypeError(INVALID_API_KEY);
    const rawBaseUrl = opts.baseUrl ?? (env.MXF_BASE_URL || DEFAULT_BASE_URL);
    const baseUrl = rawBaseUrl.replace(/\/+$/, "");
    let url: URL | undefined;
    try {
      url = new URL(baseUrl);
    } catch {
      // handled below
    }
    // Not echoed: a pasted URL can carry a key.
    // URL parsing drops whitespace that concatenation would keep.
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || /[?#\s\x00-\x1f]/.test(rawBaseUrl)) {
      throw new TypeError("Invalid baseUrl: it must be an http(s) URL without credentials, query or fragment");
    }
    const fetchImpl = opts.fetch ?? (globalThis.fetch as FetchLike | undefined);
    if (!fetchImpl) throw new Error("No fetch available: use Node 20+ or pass { fetch }");
    this.baseUrl = baseUrl;
    this.#http = new Http(baseUrl, apiKey, fetchImpl);
    this.#now = opts.now ?? Date.now;
    this.#sleep = opts.sleep;
  }

  /** Creates a test inbox (needs a key with write access). */
  async createInbox(opts: CreateInboxOptions = {}): Promise<Inbox> {
    if (opts.tag !== undefined) assertTag(opts.tag);
    const res = await this.#http.request<{ address?: unknown; webhook_secret?: unknown }>("POST", "/api/addresses", {
      body: { kind: "test", ...(opts.label !== undefined ? { label: opts.label } : {}), ...(opts.webhookUrl ? { webhook_url: opts.webhookUrl } : {}) },
    });
    const row = addressRow(res.body, "POST /api/addresses");
    // The server returns the secret only here (and on rotate): GET never does.
    const secret = res.body.webhook_secret;
    return this.#handle(row, opts.tag, typeof secret === "string" ? secret : undefined);
  }

  /** Loads an existing test inbox by id. */
  async getInbox(id: string, opts: { tag?: string } = {}): Promise<Inbox> {
    assertInboxId(id);
    if (opts.tag !== undefined) assertTag(opts.tag);
    const res = await this.#http.request<{ address?: unknown }>("GET", `/api/addresses/${encodeURIComponent(id)}`);
    const row = addressRow(res.body, `GET /api/addresses/${id}`);
    if (row.id !== id) throw new Error(`GET /api/addresses/${id}: the response is for another address`);
    if (row.kind !== undefined && row.kind !== "test") {
      throw new Error(`Address ${id} is a forwarding address, not a test inbox`);
    }
    return this.#handle(row, opts.tag);
  }

  /** A handle without a request. address() needs `email`; waits, purge and ingest only need the id. */
  inbox(id: string, opts: { email?: string; tag?: string } = {}): Inbox {
    return new Inbox(this.#http, { id, email: opts.email, tag: opts.tag }, this.#now, this.#sleep);
  }

  #handle(row: AddressRow, tag: string | undefined, webhookSecret?: string): Inbox {
    const email = row.email ?? (row.domain ? `${row.local_part}@${row.domain}` : undefined);
    return new Inbox(this.#http, { id: row.id, email, label: row.label ?? null, tag, webhookSecret }, this.#now, this.#sleep);
  }
}

/** A 2xx that isn't an address (an HTML page at a wrong baseUrl) fails here, not later. */
function addressRow(body: { address?: unknown } | undefined, what: string): AddressRow {
  const row = body && typeof body === "object" ? body.address : undefined;
  if (!row || typeof row !== "object" || Array.isArray(row) || typeof (row as AddressRow).id !== "string") {
    throw new Error(`${what}: unexpected response, not an address: check baseUrl`);
  }
  return row as AddressRow;
}

export function createClient(opts: ClientOptions = {}): MxForwarder {
  return new MxForwarder(opts);
}

function processEnv(): Record<string, string | undefined> {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env ?? {};
}
