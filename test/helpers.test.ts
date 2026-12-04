import { describe, expect, it } from "vitest";
import { getCode, getLink, isValidTag, uniqueTag } from "../src";
import { mail } from "./helpers";

describe("getCode", () => {
  it("returns the best extracted code", () => {
    expect(getCode(mail({ id: "e1", codes: ["482913", "1234"] }))).toBe("482913");
  });

  it("throws when there is none", () => {
    expect(() => getCode(mail({ id: "e1", subject: "Welcome" }))).toThrow(/No code found in email e1/);
  });

  it("with a pattern, picks a matching code, else searches subject and text", () => {
    expect(getCode(mail({ id: "e1", codes: ["2026", "AB12CD"] }), { pattern: /^[A-Z0-9]{6}$/ })).toBe("AB12CD");
    expect(getCode(mail({ id: "e2", text_body: "Your PIN: 7-7-1-2" }), { pattern: /PIN: ([\d-]+)/ })).toBe("7-7-1-2");
    expect(getCode(mail({ id: "e3", subject: "Code X9Y8" }), { pattern: /X\d+Y\d+/g })).toBe("X9Y8");
    expect(() => getCode(mail({ id: "e4", text_body: "nothing" }), { pattern: /\d{6}/ })).toThrow(/No code matching/);
  });
});

describe("getLink", () => {
  const email = mail({
    id: "e1",
    links: [
      { url: "https://acme.example/help", text: "Help", action: false, kind: "other" },
      { url: "https://acme.example/verify?t=abc", text: "Verify email", action: true, kind: "verify" },
      { url: "https://acme.example/reset?t=def", text: "Reset password", action: true, kind: "reset" },
      { url: "https://acme.example/unsubscribe", text: "Unsubscribe", action: false, kind: "unsubscribe" },
    ],
  });

  it("defaults to the first action link", () => {
    expect(getLink(email)).toBe("https://acme.example/verify?t=abc");
  });

  it("matches a URL substring, a RegExp, or kind/text", () => {
    expect(getLink(email, "/help")).toBe("https://acme.example/help");
    expect(getLink(email, /reset\?t=/)).toBe("https://acme.example/reset?t=def");
    expect(getLink(email, { kind: "reset" })).toBe("https://acme.example/reset?t=def");
    expect(getLink(email, { text: "unsubscribe" })).toBe("https://acme.example/unsubscribe");
    expect(getLink(email, { text: /^verify/i, action: true })).toBe("https://acme.example/verify?t=abc");
  });

  it("throws, listing the links without their query, when nothing matches", () => {
    expect(() => getLink(email, { kind: "magic_link" })).toThrow(/links: other https:\/\/acme.example\/help, verify https:\/\/acme.example\/verify,/);
    expect(() => getLink(email, { kind: "magic_link" })).not.toThrow(/t=abc|t=def/);
    expect(() => getLink(mail({ id: "e2" }))).toThrow(/links: none/);
    expect(() => getLink(email, "https://acme.example/reset?t=SECRET-TOKEN")).not.toThrow(/SECRET-TOKEN/);
    expect(() => getLink(email, { url: "https://x.example/?t=SECRET-TOKEN", kind: "verify" })).not.toThrow(/SECRET-TOKEN/);
  });

  it("a /g RegExp matches every time", () => {
    const re = /verify/g;
    expect(getLink(email, re)).toBe(getLink(email, re));
  });
});

describe("tags", () => {
  it("rejects non-strings", () => {
    for (const t of [5, null, undefined, {}]) expect(isValidTag(t), String(t)).toBe(false);
  });

  it("uniqueTag is valid, keeps a cleaned prefix and differs each call", () => {
    const a = uniqueTag("Sign up: Test #3");
    const b = uniqueTag("Sign up: Test #3");
    expect(a).toMatch(/^sign-up-test-3-/);
    expect(isValidTag(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(isValidTag(uniqueTag("x".repeat(200)))).toBe(true);
    expect(isValidTag(uniqueTag("!!!"))).toBe(true);
  });
});
