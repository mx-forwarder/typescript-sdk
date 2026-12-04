import type { Email, LimitReached } from "./types";

/** A non-success API response. */
export class MxfError extends Error {
  readonly status: number;
  /** The API's `code`, when it sent one (e.g. `too_many_waits`, `storage_full`). */
  readonly code: string | undefined;
  readonly body: unknown;
  /** Seconds, from the Retry-After header. */
  readonly retryAfter: number | undefined;

  constructor(status: number, message: string, code?: string, body?: unknown, retryAfter?: number) {
    super(message);
    this.name = "MxfError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

/**
 * waitForEmail ran out of time. `received` holds the matches seen so far (fewer than asked for).
 * `cause` is set when the last check got no answer (429, 5xx, network), so the window wasn't fully seen.
 */
export class WaitTimeoutError extends Error {
  readonly received: Email[];
  readonly limitReached: LimitReached | undefined;

  constructor(message: string, received: Email[], limitReached?: LimitReached, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WaitTimeoutError";
    this.received = received;
    this.limitReached = limitReached;
  }
}

/** expectNoEmail saw a matching email. */
export class UnexpectedEmailError extends Error {
  readonly emails: Email[];

  constructor(message: string, emails: Email[]) {
    super(message);
    this.name = "UnexpectedEmailError";
    this.emails = emails;
  }
}
