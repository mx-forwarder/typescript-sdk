import type { Email, ExtractedLink, LinkKind } from "./types";

export interface CodeOptions {
  /**
   * Pick the first extracted code matching this; if none does, search the subject and text body
   * with it (group 1 if it has one). For formats the extractor misses.
   */
  pattern?: RegExp;
}

/** The best OTP-like code of an email. Throws when there is none. */
export function getCode(email: Email, opts: CodeOptions = {}): string {
  const { pattern } = opts;
  if (!pattern) {
    if (email.codes.length) return email.codes[0];
    throw new Error(`No code found in email ${email.id} (${describe(email)})`);
  }
  const extracted = email.codes.find((c) => matches(pattern, c));
  if (extracted) return extracted;
  for (const text of [email.subject, email.text_body]) {
    const m = text ? new RegExp(pattern.source, pattern.flags.replace("g", "")).exec(text) : null;
    if (m) return m[1] ?? m[0];
  }
  throw new Error(`No code matching ${pattern} in email ${email.id} (${describe(email)})`);
}

export interface LinkMatch {
  kind?: LinkKind;
  /** Tested on the URL. A string means "URL contains". */
  url?: string | RegExp;
  /** Tested on the anchor text. */
  text?: string | RegExp;
  action?: boolean;
}

/**
 * A link of an email: by default the first action link (verify, magic link, reset, invite).
 * A string or RegExp is tested on the URL. Throws when nothing matches.
 */
export function getLink(email: Email, match?: string | RegExp | LinkMatch): string {
  const want: LinkMatch = match === undefined ? { action: true } : typeof match === "string" || match instanceof RegExp ? { url: match } : match;
  const found = email.links.find((l) => linkMatches(l, want));
  if (found) return found.url;
  // Never the full URLs: they carry sign-in and reset tokens, and this lands in CI logs.
  const links = email.links.slice(0, 10).map((l) => `${l.kind} ${withoutQuery(l.url)}`);
  throw new Error(`No link matching ${label(match)} in email ${email.id} (${describe(email)}); links: ${links.length ? links.join(", ") : "none"}`);
}

function linkMatches(l: ExtractedLink, m: LinkMatch): boolean {
  if (m.kind !== undefined && l.kind !== m.kind) return false;
  if (m.action !== undefined && l.action !== m.action) return false;
  if (m.url !== undefined && !(typeof m.url === "string" ? l.url.includes(m.url) : matches(m.url, l.url))) return false;
  if (m.text !== undefined && !(typeof m.text === "string" ? l.text.toLowerCase().includes(m.text.toLowerCase()) : matches(m.text, l.text))) return false;
  return true;
}

/** RegExp.test without the lastIndex state a /g regex carries between calls. */
export function matches(re: RegExp, value: string): boolean {
  re.lastIndex = 0;
  return re.test(value);
}

/** The matcher without its URL: a full reset URL passed as a matcher would carry its token into logs. */
function label(match: string | RegExp | LinkMatch | undefined): string {
  if (match === undefined) return "{ action: true }";
  if (typeof match === "string" || match instanceof RegExp) return "the given URL";
  return JSON.stringify({ ...match, ...(match.url !== undefined ? { url: "<given>" } : {}) }, (_k, v) => (v instanceof RegExp ? String(v) : v));
}

function withoutQuery(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return "<unparsable URL>";
  }
}

function describe(email: Email): string {
  return `subject ${JSON.stringify(email.subject)}`;
}
