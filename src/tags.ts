/** The server's tag rule; testdata/conformance.json keeps the SDKs on it. */
export const TAG_PATTERN = /^[a-z0-9._-]{1,64}$/;

export function isValidTag(tag: unknown): tag is string {
  return typeof tag === "string" && TAG_PATTERN.test(tag);
}

/** Throws on an invalid tag: the server rejects it rather than sanitising, so the SDK does too. */
export function assertTag(tag: unknown, what = "tag"): string {
  if (!isValidTag(tag)) {
    throw new TypeError(`Invalid ${what} ${JSON.stringify(tag)}: 1-64 characters of a-z, 0-9, '.', '_' and '-'`);
  }
  return tag;
}

/** A fresh valid tag, e.g. `signup-lq2x9k-4f7a1c`. The prefix is lowercased and cleaned. */
export function uniqueTag(prefix = "t"): string {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
  const clean = prefix
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64 - suffix.length - 1);
  return clean ? `${clean}-${suffix}` : suffix;
}

/** The tag of `local+tag@domain`, or null. */
export function tagOfAddress(address: string): string | null {
  const at = address.lastIndexOf("@");
  const local = at === -1 ? address : address.slice(0, at);
  const plus = local.indexOf("+");
  return plus === -1 ? null : local.slice(plus + 1).toLowerCase();
}
