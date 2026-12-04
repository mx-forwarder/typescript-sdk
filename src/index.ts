export { MxForwarder, createClient, DEFAULT_BASE_URL, type ClientOptions, type CreateInboxOptions } from "./client";
export { Inbox, CLOCK_SKEW_MS, MAX_SERVER_WAIT_MS } from "./inbox";
export { getCode, getLink, type CodeOptions, type LinkMatch } from "./helpers";
export { TAG_PATTERN, isValidTag, assertTag, uniqueTag, tagOfAddress } from "./tags";
export { MxfError, WaitTimeoutError, UnexpectedEmailError } from "./errors";
export {
  verifyWebhook,
  WEBHOOK_DELIVERY_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
  WEBHOOK_TOLERANCE_SECONDS,
  type VerifyWebhookOptions,
  type WebhookHeaders,
} from "./webhook";
export type { FetchLike } from "./http";
export type {
  Email,
  EmailFilters,
  ExpectNoEmailOptions,
  ExtractedLink,
  IngestOptions,
  IngestResult,
  LimitReached,
  LinkKind,
  PurgeOptions,
  PurgeResult,
  Since,
  TestEmail,
  WaitManyOptions,
  WaitOptions,
} from "./types";
