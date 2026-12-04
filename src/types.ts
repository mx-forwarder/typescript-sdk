export type LinkKind = "verify" | "magic_link" | "reset" | "invite" | "token" | "unsubscribe" | "other";

export interface ExtractedLink {
  url: string;
  text: string;
  /** A one-shot flow link (verify, sign in, reset, invite). Never unsubscribe or footer noise. */
  action: boolean;
  kind: LinkKind;
}

/** An email as `GET /api/emails/wait` returns it. Fields the API adds later pass through. */
export interface Email {
  id: string;
  address_id: string;
  tag: string | null;
  message_id: string | null;
  envelope_from: string;
  envelope_to: string;
  from_addr: string | null;
  to_addr: string | null;
  subject: string | null;
  text_body: string | null;
  html_body: string | null;
  spf_result: string | null;
  dkim_result: string | null;
  dmarc_result: string | null;
  size_bytes: number;
  /** When the email worker accepted the mail (UTC ISO-8601, ms). */
  received_at: string;
  /** When it became queryable. */
  stored_at: string | null;
  /** OTP-like codes, best first. */
  codes: string[];
  links: ExtractedLink[];
  [key: string]: unknown;
}

export interface EmailFilters {
  /** Exact tag (`inbox+tag@…`). Defaults to the inbox handle's tag, if it has one. */
  tag?: string;
  tagPrefix?: string;
  /** Envelope recipient or any To/Cc address, case-insensitive. */
  to?: string;
  /** A string matches the From address or envelope sender exactly (server side); a RegExp is tested on the From address (client side). */
  from?: string | RegExp;
  /** A string is "subject contains" (server side); a RegExp is tested client side. */
  subject?: string | RegExp;
  /** Full-text search. */
  q?: string;
  hasAttachments?: boolean;
  /** Any other check, client side. */
  match?: (email: Email) => boolean;
}

/** Date, epoch milliseconds, ISO-8601 string, or a `next` cursor from the API. */
export type Since = Date | number | string;

export interface WaitOptions {
  /** Total time to wait, in ms. Default 60 000. Calls are split into server waits of at most 25 s. */
  timeout?: number;
  /** Default: when `address(tag)` was first called for this tag on this handle (or the handle was made), minus 5 s. */
  since?: Since;
}

export interface WaitManyOptions extends WaitOptions {
  /** How many matching emails to wait for (1 to 100). Default 1. */
  count?: number;
}

export interface ExpectNoEmailOptions {
  /** How long nothing may arrive, in ms. Default 5 000. */
  within?: number;
  since?: Since;
}

export interface PurgeOptions {
  /** Only this tag. Default: the handle's tag, or the whole inbox. Pass null for the whole inbox. */
  tag?: string | null;
  /** Only mail received at or before this time. */
  before?: Date | number | string;
}

export interface PurgeResult {
  deleted: number;
  /** Set when the purge continues in the background (over 1,000 emails); the rows are hidden already. */
  job_id?: string;
  before: string;
}

export interface TestEmail {
  from: string;
  /** Defaults to the inbox address (with the tag). */
  to?: string | string[];
  cc?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
}

export interface IngestOptions {
  /** Delivered as `inbox+tag@…`. Default: the handle's tag. */
  tag?: string;
}

export interface IngestResult {
  email_id: string;
}

/** The API's `limit_reached` (timed-out wait, or expect=none): mail was refused, not missing. */
export type LimitReached = "daily" | "monthly" | "storage" | (string & {});
