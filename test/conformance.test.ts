import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TAG_PATTERN, getCode, getLink, isValidTag, tagOfAddress, verifyWebhook, type Email, type LinkMatch } from "../src";

// Shared with the Python and Go SDKs: keep the copies identical.
const vectors = JSON.parse(readFileSync(new URL("../testdata/conformance.json", import.meta.url), "utf8"));

interface WebhookCase {
  name: string;
  body_base64: string;
  delivery_id: string;
  timestamp: string;
  now: number;
  secret: string;
  signature: string;
  valid: boolean;
}

describe("conformance: webhook", () => {
  it.each(vectors.webhook.cases as WebhookCase[])("$name", async (c) => {
    const headers = {
      [vectors.webhook.headers.delivery_id]: c.delivery_id,
      [vectors.webhook.headers.timestamp]: c.timestamp,
      [vectors.webhook.headers.signature]: c.signature,
    };
    const body = Uint8Array.from(Buffer.from(c.body_base64, "base64"));
    expect(await verifyWebhook(body, headers, c.secret, { now: () => c.now * 1000 })).toBe(c.valid);
    expect(await verifyWebhook(body, new Headers(headers), c.secret, { now: () => c.now * 1000 })).toBe(c.valid);
  });
});

describe("conformance: tags", () => {
  it("uses the shared pattern", () => {
    expect(TAG_PATTERN.source).toBe(vectors.tags.pattern);
  });
  it.each(vectors.tags.valid as string[])("valid %j", (t) => expect(isValidTag(t)).toBe(true));
  it.each(vectors.tags.invalid as string[])("invalid %j", (t) => expect(isValidTag(t)).toBe(false));
  it.each(vectors.tag_of_address as { address: string; tag: string | null }[])("tagOfAddress($address)", (c) => {
    expect(tagOfAddress(c.address)).toBe(c.tag);
  });
});

describe("conformance: getCode", () => {
  it.each(vectors.get_code as { name: string; email: Email; pattern?: string; expected?: string; error?: boolean }[])("$name", (c) => {
    const run = () => getCode(c.email, c.pattern === undefined ? {} : { pattern: new RegExp(c.pattern) });
    if (c.error) expect(run).toThrow();
    else expect(run()).toBe(c.expected);
  });
});

interface LinkCase {
  name: string;
  email: Email;
  match?: { url?: string; url_pattern?: string; text?: string; text_pattern?: string; kind?: LinkMatch["kind"]; action?: boolean };
  expected?: string;
  error?: boolean;
}

describe("conformance: getLink", () => {
  it.each(vectors.get_link as LinkCase[])("$name", (c) => {
    const m = c.match;
    const match: LinkMatch | undefined = m && {
      kind: m.kind,
      action: m.action,
      url: m.url_pattern !== undefined ? new RegExp(m.url_pattern) : m.url,
      text: m.text_pattern !== undefined ? new RegExp(m.text_pattern) : m.text,
    };
    const run = () => getLink(c.email, match);
    if (c.error) expect(run).toThrow();
    else expect(run()).toBe(c.expected);
  });
});

describe("verifyWebhook input checks", () => {
  it("refuses a non-finite or negative tolerance and a parsed body", async () => {
    await expect(verifyWebhook("{}", {}, "s", { toleranceSeconds: Number.NaN })).rejects.toThrow(RangeError);
    await expect(verifyWebhook("{}", {}, "s", { toleranceSeconds: -1 })).rejects.toThrow(RangeError);
    await expect(verifyWebhook({} as unknown as string, {}, "s")).rejects.toThrow(TypeError);
  });
});

it("verifyWebhook reads a rotation signature split across header spellings", async () => {
  const c = (vectors.webhook.cases as WebhookCase[]).find((x) => x.name.startsWith("rotation: previous secret listed first"))!;
  const [first, second] = c.signature.split(",");
  const headers = {
    "x-mailforwarder-delivery-id": c.delivery_id,
    "X-MailForwarder-Timestamp": c.timestamp,
    "X-MailForwarder-Signature-V2": first,
    "x-mailforwarder-signature-v2": second,
  };
  const body = Uint8Array.from(Buffer.from(c.body_base64, "base64"));
  expect(await verifyWebhook(body, headers, c.secret, { now: () => c.now * 1000 })).toBe(true);
});
