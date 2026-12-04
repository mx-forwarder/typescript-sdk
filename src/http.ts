import { MxfError } from "./errors";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpResponse<T> {
  status: number;
  body: T;
  headers: Headers;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Objects are sent as JSON. */
  body?: unknown;
  contentType?: string;
  /** Statuses returned instead of thrown (2xx always are). */
  accept?: number[];
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export const USER_AGENT = "mx-forwarder-typescript/0.1.0";

export class Http {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike
  ) {}

  /** For text that ends up in errors and logs. */
  redact(text: string): string {
    return text.split(this.apiKey).join("[redacted]");
  }

  /** Every string (and key) of a decoded error body. */
  redactValue(value: unknown): unknown {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map((v) => this.redactValue(v));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [this.redact(k), this.redactValue(v)]));
    }
    return value;
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<HttpResponse<T>> {
    // Concatenated, so a path prefix in baseUrl (a gateway) is kept.
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json", "User-Agent": USER_AGENT };
    let body: BodyInit | undefined;
    if (typeof opts.body === "string" || opts.body instanceof Uint8Array) {
      body = opts.body as BodyInit;
      headers["Content-Type"] = opts.contentType ?? "message/rfc822";
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers["Content-Type"] = "application/json";
    }

    const res = await this.fetchImpl(url.toString(), {
      method,
      headers,
      body,
      // A followed redirect would replay the key or the message to another URL.
      redirect: "manual",
      signal: AbortSignal.timeout(Math.ceil(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)),
    });
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      await res.body?.cancel().catch(() => undefined);
      throw new MxfError(res.status, `${method} ${url.pathname} → ${res.status}: redirect refused (check baseUrl)`);
    }
    const text = await res.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (res.ok || opts.accept?.includes(res.status)) return { status: res.status, body: parsed as T, headers: res.headers };

    const obj = parsed && typeof parsed === "object" ? (parsed as { error?: unknown; code?: unknown }) : {};
    // Redacted before truncating: a cut key would no longer match.
    const message = typeof obj.error === "string" ? obj.error : typeof parsed === "string" && parsed ? this.redact(parsed).slice(0, 200) : res.statusText;
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new MxfError(
      res.status,
      this.redact(`${method} ${url.pathname} → ${res.status}: ${message}`),
      typeof obj.code === "string" ? this.redact(obj.code) : undefined,
      this.redactValue(parsed),
      res.headers.has("retry-after") && Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
    );
  }
}
