import { MxfError, UnexpectedEmailError, WaitTimeoutError } from "./errors";
import { matches } from "./helpers";
import type { Http } from "./http";
import { assertTag, tagOfAddress } from "./tags";
import type {
  Email,
  EmailFilters,
  ExpectNoEmailOptions,
  IngestOptions,
  IngestResult,
  LimitReached,
  PurgeOptions,
  PurgeResult,
  Since,
  TestEmail,
  WaitManyOptions,
  WaitOptions,
} from "./types";

/** Clock-skew allowance: `since` is taken this far before the local clock. Dedupe by id makes the overlap harmless. */
export const CLOCK_SKEW_MS = 5_000;
/** The server's cap on one wait. */
export const MAX_SERVER_WAIT_MS = 25_000;
export const MAX_COUNT = 100;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_WITHIN_MS = 5_000;
/** Slack over the server-side wait before the request itself is abandoned. */
const REQUEST_GRACE_MS = 15_000;
/** The wait is a safe GET, so a 500 (a database hiccup) is retried too. */
const TRANSIENT = new Set([500, 502, 503, 504]);
const TRANSIENT_PAUSE_MS = 1_000;
/** Floor between checks the server answered early with nothing new. */
const NO_PROGRESS_PAUSE_MS = 250;
/** An answer this much sooner than the wait asked for (at most a tenth of it) counts as early. */
const EARLY_SLACK_MS = 1_000;

interface WaitBody {
  emails: Email[];
  next: string;
  waited_ms?: number;
  limit_reached?: LimitReached;
}

export interface InboxInit {
  id: string;
  email?: string;
  label?: string | null;
  tag?: string;
  webhookSecret?: string;
}

export class Inbox {
  readonly id: string;
  readonly label: string | null;
  /** Default tag for address(), waits, purge and ingest on this handle. */
  readonly tag: string | undefined;
  /** The webhook signing secret, only on a handle from createInbox: the API returns it once, at creation. For verifyWebhook. */
  readonly webhookSecret: string | undefined;
  readonly #email: string | undefined;
  readonly #http: Http;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #created: number;
  /** First address() call per tag ("" = untagged). */
  readonly #since = new Map<string, number>();

  constructor(http: Http, init: InboxInit, now: () => number = Date.now, sleepFn: (ms: number) => Promise<void> = sleep) {
    assertInboxId(init.id);
    this.#http = http;
    this.#now = now;
    this.#sleep = sleepFn;
    this.id = init.id;
    this.webhookSecret = init.webhookSecret;
    this.#email = init.email?.toLowerCase();
    this.label = init.label ?? null;
    this.tag = init.tag === undefined ? undefined : assertTag(init.tag);
    this.#created = now() - CLOCK_SKEW_MS;
  }

  /** The inbox address, `local@domain`. */
  get email(): string {
    if (!this.#email) {
      throw new Error(`Inbox ${this.id} has no address yet: use await mxf.getInbox(id), or mxf.inbox(id, { email })`);
    }
    return this.#email;
  }

  /**
   * `local+tag@domain` (or the bare address with no tag and no handle tag). Throws on an invalid
   * tag. Records when the test started: waits on this tag only see mail from then on (minus 5 s).
   */
  address(tag: string | undefined = this.tag): string {
    if (tag !== undefined) assertTag(tag);
    const email = this.email;
    const key = tag ?? "";
    if (!this.#since.has(key)) this.#since.set(key, this.#now() - CLOCK_SKEW_MS);
    if (tag === undefined) return email;
    const [local, domain] = email.split("@");
    return `${local}+${tag}@${domain}`;
  }

  /** The first email matching `filters` received since the test started. */
  async waitForEmail(filters: EmailFilters = {}, opts: WaitOptions = {}): Promise<Email> {
    const [email] = await this.waitForEmails(filters, { ...opts, count: 1 });
    return email;
  }

  /** `count` matching emails, oldest first. Throws WaitTimeoutError with the partial list on timeout. */
  async waitForEmails(filters: EmailFilters = {}, opts: WaitManyOptions = {}): Promise<Email[]> {
    const count = opts.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) throw new RangeError(`count must be 1 to ${MAX_COUNT}`);
    const timeout = duration(opts.timeout ?? DEFAULT_TIMEOUT_MS, "timeout");
    const query = this.#query(filters);
    const since = this.#sinceFor(filters, query.tag, opts.since);
    const keep = clientFilter(filters);
    const deadline = this.#now() + timeout;

    const seen = new Set<string>();
    const found: Email[] = [];
    let limitReached: LimitReached | undefined;
    let failed: unknown;
    let lastChance = false;
    // When the last valid answer arrived: one from before the deadline doesn't cover the whole window.
    let answeredAt = -Infinity;
    // A 200 as long as asked for under a client-side filter: more candidates may be waiting.
    let saturated = false;
    for (let first = true; ; first = false) {
      const remaining = deadline - this.#now();
      if (!first && remaining <= 0 && !saturated) {
        if (failed === undefined && answeredAt >= deadline) break;
        // Unanswered, or answered early: one immediate check, then give up.
        if (lastChance) break;
        lastChance = true;
      }
      // Every call restarts from the original since, so the server returns what we saw first again.
      const want = seen.size + (count - found.length);
      if (want > MAX_COUNT) {
        throw new Error(`Over ${MAX_COUNT - count} emails matched the server-side filters but not the client-side ones (RegExp or match): narrow them with tag, to or a subject string`);
      }
      const res = await this.#wait(since, query, { count: want, deadline });
      saturated = false;
      if ("failed" in res) {
        failed = res.failed;
        continue;
      }
      failed = undefined;
      answeredAt = res.answeredAt;
      const before = seen.size;
      for (const email of res.body.emails) {
        if (seen.has(email.id)) continue;
        seen.add(email.id);
        if (!keep || keep(email)) found.push(email);
      }
      if (found.length >= count) return found.slice(0, count);
      if (res.status === 408) limitReached = res.body.limit_reached ?? limitReached;
      // Only while pages bring new ids: a page of duplicates must not keep the loop alive.
      saturated = keep !== null && res.status === 200 && res.body.emails.length >= want && seen.size > before;
      // Nothing new from an answer that came early (rows purged meanwhile, a mock, a proxy): don't spin.
      if (!saturated && seen.size === before && (res.status === 200 || res.early)) await this.#pause(NO_PROGRESS_PAUSE_MS, deadline);
    }
    const why = limitReached ? capped(limitReached) : "";
    const unanswered = failed === undefined ? "" : `; the server did not answer the last check (${errorMessage(failed)})`;
    throw new WaitTimeoutError(
      `Timed out after ${timeout} ms waiting for ${count} email(s) in ${this.id} matching ${describeFilters(filters, query.tag)}: got ${found.length}${why}${unanswered}`,
      found,
      limitReached,
      failed
    );
  }

  /**
   * Resolves when no matching email arrives (since the test started) within `within` ms; otherwise
   * throws UnexpectedEmailError. Rejects with the API error when the server never confirmed the
   * whole window (429, 5xx, network), and with WaitTimeoutError (limitReached set) when an account
   * cap refuses mail, since then no email can arrive.
   */
  async expectNoEmail(filters: EmailFilters = {}, opts: ExpectNoEmailOptions = {}): Promise<void> {
    const within = duration(opts.within ?? DEFAULT_WITHIN_MS, "within");
    const query = this.#query(filters);
    const since = this.#sinceFor(filters, query.tag, opts.since);
    const fail = (emails: Email[]) =>
      new UnexpectedEmailError(
        `Expected no email in ${this.id} matching ${describeFilters(filters, query.tag)}, got ${emails.length}: ${emails.map((e) => JSON.stringify(e.subject)).join(", ")}`,
        emails
      );

    if (clientFilter(filters)) {
      // RegExp or match filters: the server can't say "none", so look for one and invert.
      try {
        const emails = await this.waitForEmails(filters, { count: 1, timeout: within, since });
        throw fail(emails);
      } catch (err) {
        if (!(err instanceof WaitTimeoutError)) throw err;
        if (err.cause !== undefined) throw err.cause;
        if (err.limitReached) throw err;
        return;
      }
    }

    // Passes only on a 200 at or after the deadline; since is fixed, so that answer covers the whole window.
    const deadline = this.#now() + within;
    let failed: unknown;
    let lastChance = false;
    let answeredAt = -Infinity;
    for (let first = true; ; first = false) {
      const remaining = deadline - this.#now();
      if (!first && remaining <= 0) {
        if (failed === undefined && answeredAt >= deadline) return;
        if (lastChance) throw failed ?? new Error(`expectNoEmail: no answer from the server at the deadline for ${this.id}`);
        lastChance = true;
      }
      const res = await this.#wait(since, query, { count: 1, deadline, expectNone: true });
      if ("failed" in res) {
        failed = res.failed;
        continue;
      }
      failed = undefined;
      answeredAt = res.answeredAt;
      if (res.status === 409 || res.body.emails.length > 0) throw fail(res.body.emails);
      // Mail is being refused, so "none arrived" proves nothing.
      if (res.body.limit_reached) {
        throw new WaitTimeoutError(
          `Can't confirm no email in ${this.id} matching ${describeFilters(filters, query.tag)}${capped(res.body.limit_reached)}`,
          [],
          res.body.limit_reached
        );
      }
      if (res.early) await this.#pause(NO_PROGRESS_PAUSE_MS, deadline);
    }
  }

  /** Deletes this inbox's mail: the handle's tag (or `tag`), optionally only mail received at or before `before`. */
  async purge(opts: PurgeOptions = {}): Promise<PurgeResult> {
    const tag = opts.tag === undefined ? this.tag : opts.tag;
    const res = await this.#http.request<PurgeResult>("DELETE", `/api/addresses/${encodeURIComponent(this.id)}/emails`, {
      query: { tag: tag === null || tag === undefined ? undefined : assertTag(tag), before: opts.before === undefined ? undefined : toTime(opts.before) },
    });
    return res.body;
  }

  /** Sends a message through HTTP ingest (no SMTP needed); it goes through the same pipeline as MX mail. */
  async sendTestEmail(message: TestEmail, opts: IngestOptions = {}): Promise<IngestResult> {
    const tag = this.#tagOption(opts);
    const res = await this.#http.request<IngestResult>("POST", `/api/addresses/${encodeURIComponent(this.id)}/messages`, {
      query: { tag },
      body: message,
    });
    return res.body;
  }

  /** Ingests a raw RFC 822 message. */
  async ingest(raw: string | Uint8Array, opts: IngestOptions = {}): Promise<IngestResult> {
    const tag = this.#tagOption(opts);
    const res = await this.#http.request<IngestResult>("POST", `/api/addresses/${encodeURIComponent(this.id)}/messages`, {
      query: { tag },
      body: raw,
      contentType: "message/rfc822",
    });
    return res.body;
  }

  /** Deletes the inbox and its mail (needs an admin key). */
  async delete(): Promise<void> {
    await this.#http.request("DELETE", `/api/addresses/${encodeURIComponent(this.id)}`);
  }

  #tagOption(opts: IngestOptions): string | undefined {
    const tag = opts.tag ?? this.tag;
    return tag === undefined ? undefined : assertTag(tag);
  }

  /** Server-side query parameters; validates tags as the server does. */
  #query(filters: EmailFilters): Record<string, string | undefined> & { tag?: string } {
    const toTag = filters.to ? tagOfAddress(filters.to) : null;
    if (toTag !== null) assertTag(toTag, "tag in to");
    const tag = filters.tag !== undefined ? assertTag(filters.tag) : filters.to || filters.tagPrefix ? undefined : this.tag;
    return {
      address_id: this.id,
      tag,
      tag_prefix: filters.tagPrefix === undefined ? undefined : assertTag(filters.tagPrefix, "tagPrefix"),
      to: filters.to,
      from: typeof filters.from === "string" ? filters.from : undefined,
      subject: typeof filters.subject === "string" ? filters.subject : undefined,
      q: filters.q,
      has_attachments: filters.hasAttachments === undefined ? undefined : String(filters.hasAttachments),
    };
  }

  #sinceFor(filters: EmailFilters, tag: string | undefined, explicit: Since | undefined): string {
    if (explicit !== undefined) return typeof explicit === "string" ? explicit : toTime(explicit);
    const key = tag ?? (filters.to ? tagOfAddress(filters.to) : null) ?? "";
    return new Date(this.#since.get(key) ?? this.#created).toISOString();
  }

  /**
   * One server wait. A 429, transient failure or malformed answer comes back as `failed`, after a
   * pause that never runs past the deadline. `early`: answered well before the wait asked for.
   */
  async #wait(
    since: string,
    query: Record<string, string | undefined>,
    opts: { count: number; deadline: number; expectNone?: boolean }
  ): Promise<{ status: number; body: WaitBody; early: boolean; answeredAt: number } | { failed: unknown }> {
    const waitMs = Math.min(MAX_SERVER_WAIT_MS, Math.max(0, opts.deadline - this.#now()));
    const started = this.#now();
    try {
      // The server answers 200 or 408 to a wait, and 200 or 409 to expect=none: anything else is an error.
      const expected = opts.expectNone ? [200, 409] : [200, 408];
      const res = await this.#http.request<WaitBody>("GET", "/api/emails/wait", {
        query: {
          ...query,
          since,
          count: opts.expectNone ? undefined : opts.count,
          expect: opts.expectNone ? "none" : undefined,
          timeout: Math.round(waitMs) / 1000,
        },
        accept: [opts.expectNone ? 409 : 408],
        timeoutMs: waitMs + REQUEST_GRACE_MS,
      });
      // Another status (a 201 or 204 from a proxy, say) is never a pass: an error at once.
      if (!expected.includes(res.status)) throw new MxfError(res.status, `GET /api/emails/wait → ${res.status}: unexpected status`);
      if (!isWaitBody(res.body)) throw new MalformedResponse(`GET /api/emails/wait → ${res.status}: unexpected response`);
      const answeredAt = this.#now();
      return { status: res.status, body: res.body, early: answeredAt - started < waitMs - Math.min(EARLY_SLACK_MS, waitMs / 10), answeredAt };
    } catch (err) {
      const pause =
        err instanceof MxfError && err.status === 429
          ? retryAfterMs(err)
          : err instanceof MalformedResponse || (err instanceof MxfError && TRANSIENT.has(err.status)) || (!(err instanceof MxfError) && isNetworkError(err))
            ? TRANSIENT_PAUSE_MS
            : null;
      if (pause === null) throw err;
      await this.#pause(pause, opts.deadline);
      return { failed: err };
    }
  }

  /** Sleeps up to `ms`, never past the deadline. */
  async #pause(ms: number, deadline: number): Promise<void> {
    const left = deadline - this.#now();
    if (left > 0) await this.#sleep(Math.min(ms, left));
  }
}

/** encodeURIComponent keeps "." and "..", which URL parsing would resolve as path segments. */
export function assertInboxId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !id || id === "." || id === ".." || id.includes("/")) throw new TypeError(`Invalid inbox id ${JSON.stringify(id)}`);
}

/** A 2xx that isn't a wait answer (an HTML page, `{}`): never read as "no email". */
class MalformedResponse extends Error {
  override name = "MalformedResponse";
}

function isWaitBody(body: unknown): body is WaitBody {
  const emails = (body as { emails?: unknown } | null | undefined)?.emails;
  return Array.isArray(emails) && emails.every((e) => e !== null && typeof e === "object" && typeof (e as { id?: unknown }).id === "string");
}

function duration(ms: number, name: string): number {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError(`${name} must be a finite number of ms, 0 or more`);
  return ms;
}

function clientFilter(filters: EmailFilters): ((email: Email) => boolean) | null {
  const checks: ((e: Email) => boolean)[] = [];
  const { from, subject, match } = filters;
  if (from instanceof RegExp) checks.push((e) => matches(from, e.from_addr || e.envelope_from || ""));
  if (subject instanceof RegExp) checks.push((e) => matches(subject, e.subject ?? ""));
  if (match) checks.push(match);
  return checks.length ? (e) => checks.every((c) => c(e)) : null;
}

function describeFilters(filters: EmailFilters, tag: string | undefined): string {
  const shown: Record<string, unknown> = { ...filters, tag };
  delete shown.match;
  if (filters.match) shown.match = "<function>";
  return JSON.stringify(shown, (_k, v) => (v instanceof RegExp ? String(v) : v));
}

function toTime(value: Date | number | string): string {
  if (typeof value === "string") return value;
  const d = typeof value === "number" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) throw new TypeError("Invalid date");
  return d.toISOString();
}

function retryAfterMs(err: MxfError): number {
  return err.retryAfter !== undefined && Number.isFinite(err.retryAfter) && err.retryAfter > 0 ? err.retryAfter * 1000 : 5_000;
}

function isNetworkError(err: unknown): boolean {
  // Node's fetch rejects a network failure as TypeError("fetch failed", { cause }); a TypeError without cause is a bug.
  return (err instanceof TypeError && err.cause !== undefined) || (err instanceof Error && err.name === "TimeoutError");
}

function capped(limit: LimitReached): string {
  return `; the account hit its ${limit} cap, so mail is being refused`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
