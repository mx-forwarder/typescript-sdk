import { describe, expect, it, vi } from "vitest";
import { MxfError, UnexpectedEmailError, WaitTimeoutError, createClient } from "../src";
import { clock, mail, mockFetch, type Reply, type Req } from "./helpers";

const EMAIL = "qa-7f3k2@mx-inbox.dev";

function setup(replies: (Reply | ((req: Req) => Reply))[], opts: { tag?: string } = {}) {
  const c = clock();
  const m = mockFetch(replies);
  // Pauses move the fake clock instead of waiting.
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void (sleeps.push(ms), c.advance(ms));
  const mxf = createClient({ apiKey: "mxf_test", baseUrl: "https://api.example/", fetch: m.fetch, now: c.now, sleep });
  const inbox = mxf.inbox("inb_1", { email: EMAIL, tag: opts.tag });
  return { c, m, mxf, inbox, sleeps };
}

const ok = (emails: unknown[], next = "s9"): Reply => ({ status: 200, body: { emails, next } });
const timedOut = (emails: unknown[] = [], extra: Record<string, unknown> = {}): Reply => ({ status: 408, body: { emails, next: "s9", waited_ms: 25000, ...extra } });

describe("client", () => {
  it("needs an API key, from options or MXF_API_KEY", () => {
    const saved = process.env.MXF_API_KEY;
    delete process.env.MXF_API_KEY;
    try {
      expect(() => createClient({ fetch: async () => new Response() })).toThrow(/MXF_API_KEY/);
      process.env.MXF_API_KEY = "from-env";
      expect(() => createClient({ fetch: async () => new Response() })).not.toThrow();
    } finally {
      if (saved === undefined) delete process.env.MXF_API_KEY;
      else process.env.MXF_API_KEY = saved;
    }
  });

  it("an explicit empty key is an error, not a fallback to MXF_API_KEY", () => {
    vi.stubEnv("MXF_API_KEY", "mf_live_env");
    expect(() => createClient({ apiKey: "" })).toThrow(/API key missing/);
    vi.unstubAllEnvs();
  });

  it("refuses a key with whitespace or control characters, without echoing it", () => {
    for (const apiKey of ["mf_live_abc\n", "mf_live a", "mf_live_é"]) {
      const err = (() => {
        try {
          createClient({ apiKey });
        } catch (e) {
          return e as Error;
        }
      })();
      expect(err?.message).toMatch(/contains a space, line break/);
      expect(err?.message).not.toContain("mf_live");
    }
  });

  it("keeps a path prefix in baseUrl and refuses a query, fragment or other scheme", async () => {
    const m = mockFetch([{ status: 200, body: { address: { id: "a1", kind: "test", local_part: "qa", domain: "mx-inbox.dev" } } }]);
    await createClient({ apiKey: "k", baseUrl: "https://gw.example/mxf/", fetch: m.fetch }).getInbox("a1");
    expect(m.calls[0].path).toBe("/mxf/api/addresses/a1");
    for (const baseUrl of ["https://gw.example?x=1", "https://gw.example#a", "ftp://gw.example"]) expect(() => createClient({ apiKey: "k", baseUrl })).toThrow(TypeError);
  });

  it("refuses redirects and redacts the key from API errors", async () => {
    const r = mockFetch([{ status: 307, headers: { location: "https://evil.example/" } }]);
    await expect(createClient({ apiKey: "k", fetch: r.fetch }).getInbox("a1")).rejects.toMatchObject({ status: 307, message: /redirect refused/ });
    const e = mockFetch([{ status: 400, body: { error: "bad header Bearer mf_live_SECRET", code: "x" } }]);
    const err = await createClient({ apiKey: "mf_live_SECRET", fetch: e.fetch }).getInbox("a1").catch((x) => x);
    expect(err.message).not.toContain("SECRET");
    expect(JSON.stringify(err.body)).not.toContain("SECRET");
  });

  it("a 200 that is not an address is a clear error", async () => {
    const m = mockFetch([{ status: 200, body: "<html>login</html>" }]);
    await expect(createClient({ apiKey: "k", fetch: m.fetch }).getInbox("a1")).rejects.toThrow(/not an address: check baseUrl/);
  });

  it("refuses an empty or dot-segment inbox id", () => {
    const mxf = createClient({ apiKey: "k", fetch: mockFetch([]).fetch });
    for (const id of ["", ".", "..", "a/b"]) expect(() => mxf.inbox(id)).toThrow(TypeError);
  });

  it("rejects an invalid baseUrl", () => {
    expect(() => createClient({ apiKey: "k", baseUrl: "not a url" })).toThrow(/baseUrl/);
  });

  it("sends the key as a Bearer token to baseUrl, trailing slash or not", async () => {
    const { m, inbox } = setup([ok([mail({ id: "e1" })])]);
    await inbox.waitForEmail();
    expect(m.calls[0].headers.get("authorization")).toBe("Bearer mxf_test");
    expect(m.calls[0].path).toBe("/api/emails/wait");
  });

  it("createInbox posts kind=test and returns a handle with the address", async () => {
    const m = mockFetch([
      { status: 201, body: { address: { id: "inb_9", local_part: "qa-1", email: "qa-1@mx-inbox.dev", kind: "test", label: "signup" }, webhook_secret: "s" } },
    ]);
    const mxf = createClient({ apiKey: "k", fetch: m.fetch });
    const inbox = await mxf.createInbox({ label: "signup", tag: "run-1" });
    expect(m.calls[0]).toMatchObject({ method: "POST", path: "/api/addresses" });
    expect(JSON.parse(m.calls[0].body as string)).toEqual({ kind: "test", label: "signup" });
    expect(inbox).toMatchObject({ id: "inb_9", label: "signup", tag: "run-1", email: "qa-1@mx-inbox.dev", webhookSecret: "s" });
    expect(inbox.address()).toBe("qa-1+run-1@mx-inbox.dev");
  });

  it("createInbox refuses an invalid default tag before any request", async () => {
    const m = mockFetch([]);
    await expect(createClient({ apiKey: "k", fetch: m.fetch }).createInbox({ tag: "Run 1" })).rejects.toThrow(TypeError);
    expect(m.calls).toHaveLength(0);
  });

  it("getInbox builds the address from local_part and domain, and refuses a forwarding address", async () => {
    const m = mockFetch([
      { status: 200, body: { address: { id: "inb_2", local_part: "qa-2", domain: "mx-inbox.dev", kind: "test", label: null } } },
      { status: 200, body: { address: { id: "fwd_1", local_part: "invoices", domain: "mx-forwarder.com", kind: "forward" } } },
    ]);
    const mxf = createClient({ apiKey: "k", fetch: m.fetch });
    expect((await mxf.getInbox("inb_2")).email).toBe("qa-2@mx-inbox.dev");
    await expect(mxf.getInbox("fwd_1")).rejects.toThrow(/not a test inbox/);
  });

  it("API errors become MxfError with status, code and body", async () => {
    const { inbox } = setup([{ status: 403, body: { error: "Insufficient permissions", code: "forbidden" } }]);
    const err = await inbox.purge().catch((e) => e);
    expect(err).toBeInstanceOf(MxfError);
    expect(err).toMatchObject({ status: 403, code: "forbidden" });
    expect(err.message).toContain("Insufficient permissions");
  });
});

describe("address(tag)", () => {
  it("adds the tag; no tag gives the bare address", () => {
    const { inbox } = setup([]);
    expect(inbox.address("signup-42")).toBe("qa-7f3k2+signup-42@mx-inbox.dev");
    expect(inbox.address()).toBe(EMAIL);
  });

  it.each(["", "Upper", "has space", "a+b", "x".repeat(65), "ü"])("throws on invalid tag %j, like the server", (tag) => {
    const { inbox } = setup([]);
    expect(() => inbox.address(tag)).toThrow(TypeError);
  });

  it("needs the email for a handle made from an id alone", () => {
    const mxf = createClient({ apiKey: "k", fetch: mockFetch([]).fetch });
    expect(() => mxf.inbox("inb_1").address("t")).toThrow(/getInbox/);
  });

  it("the handle's tag is the default", () => {
    const { inbox } = setup([], { tag: "ci-7" });
    expect(inbox.address()).toBe("qa-7f3k2+ci-7@mx-inbox.dev");
  });
});

describe("since", () => {
  it("is the first address(tag) call minus 5 s, per tag", async () => {
    const { c, m, inbox } = setup([ok([mail({ id: "e1" })]), ok([mail({ id: "e2" })])]);
    const t0 = c.iso(-5000);
    inbox.address("a");
    c.advance(60_000);
    inbox.address("a"); // a later call keeps the first start
    const t1 = c.iso(-5000);
    inbox.address("b");
    await inbox.waitForEmail({ tag: "a" });
    await inbox.waitForEmail({ to: inbox.address("b") });
    expect(m.calls[0].query.since).toBe(t0);
    expect(m.calls[1].query.since).toBe(t1);
  });

  it("without address() it is when the handle was made, minus 5 s", async () => {
    const { c, m, inbox } = setup([ok([mail({ id: "e1" })])]);
    const made = c.iso(-5000);
    c.advance(10_000);
    await inbox.waitForEmail({ subject: "Verify" });
    expect(m.calls[0].query.since).toBe(made);
  });

  it("an explicit since wins: Date, epoch ms or a cursor", async () => {
    const { m, inbox } = setup([ok([mail({ id: "e1" })]), ok([mail({ id: "e2" })]), ok([mail({ id: "e3" })])]);
    await inbox.waitForEmail({}, { since: new Date("2026-01-01T00:00:00Z") });
    await inbox.waitForEmail({}, { since: Date.parse("2026-01-02T00:00:00Z") });
    await inbox.waitForEmail({}, { since: "s42" });
    expect(m.calls.map((r) => r.query.since)).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "s42"]);
  });
});

describe("waitForEmail", () => {
  it("maps filters to server parameters, scoped to the inbox", async () => {
    const { m, inbox } = setup([ok([mail({ id: "e1" })])]);
    await inbox.waitForEmail({ tag: "run-1", from: "app@acme.example", subject: "Verify", q: "code", hasAttachments: false }, { timeout: 10_000 });
    expect(m.calls[0].query).toMatchObject({
      address_id: "inb_1",
      tag: "run-1",
      from: "app@acme.example",
      subject: "Verify",
      q: "code",
      has_attachments: "false",
      count: "1",
      timeout: "10",
    });
  });

  it("returns the email with codes and links", async () => {
    const { inbox } = setup([ok([mail({ id: "e1", codes: ["482913"] })])]);
    expect((await inbox.waitForEmail()).codes).toEqual(["482913"]);
  });

  it("splits a long timeout into server waits of at most 25 s", async () => {
    const { c, m, inbox } = setup([
      () => (c.advance(25_000), timedOut()),
      () => (c.advance(25_000), timedOut()),
      ok([mail({ id: "e1" })]),
    ]);
    await inbox.waitForEmail({}, { timeout: 60_000 });
    expect(m.calls.map((r) => r.query.timeout)).toEqual(["25", "25", "10"]);
  });

  it("408 continues from the original since and dedupes partial results by id", async () => {
    const { c, m, inbox } = setup([
      () => (c.advance(25_000), timedOut([mail({ id: "e1" })])),
      ok([mail({ id: "e1" }), mail({ id: "e2" })]),
    ]);
    inbox.address("t");
    const emails = await inbox.waitForEmails({ tag: "t" }, { count: 2 });
    expect(emails.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(m.calls[0].query.since).toBe(m.calls[1].query.since);
    expect(m.calls.map((r) => r.query.count)).toEqual(["2", "2"]);
  });

  it("RegExp filters run client side: skipped emails widen the next wait", async () => {
    const { m, inbox } = setup([
      ok([mail({ id: "e1", subject: "Welcome" })]),
      ok([mail({ id: "e1", subject: "Welcome" }), mail({ id: "e2", subject: "Verify your email" })]),
    ]);
    const email = await inbox.waitForEmail({ subject: /verify/i, from: /acme\.example$/ });
    expect(email.id).toBe("e2");
    expect(m.calls[0].query.subject).toBeUndefined();
    expect(m.calls[0].query.from).toBeUndefined();
    expect(m.calls.map((r) => r.query.count)).toEqual(["1", "2"]);
  });

  it("a match function filters too", async () => {
    const { inbox } = setup([ok([mail({ id: "e1" })]), ok([mail({ id: "e1" }), mail({ id: "e2", codes: ["1234"] })])]);
    expect((await inbox.waitForEmail({ match: (e) => e.codes.length > 0 })).id).toBe("e2");
  });

  it("times out with WaitTimeoutError, the partial list and limit_reached", async () => {
    const { c, inbox } = setup([() => (c.advance(5_000), timedOut([mail({ id: "e1" })], { limit_reached: "daily" }))]);
    const err = await inbox.waitForEmails({}, { count: 2, timeout: 5_000 }).catch((e) => e);
    expect(err).toBeInstanceOf(WaitTimeoutError);
    expect(err.received.map((e: { id: string }) => e.id)).toEqual(["e1"]);
    expect(err.limitReached).toBe("daily");
    expect(err.message).toMatch(/daily cap/);
  });

  it("timeout 0 still asks once", async () => {
    const { m, inbox } = setup([timedOut()]);
    await expect(inbox.waitForEmail({}, { timeout: 0 })).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].query.timeout).toBe("0");
  });

  it("retries 429 after Retry-After and transient 503s", async () => {
    const { m, inbox } = setup([
      { status: 429, body: { error: "Too many concurrent waits", code: "too_many_waits" }, headers: { "Retry-After": "0.01" } },
      { status: 503, body: "upstream" },
      ok([mail({ id: "e1" })]),
    ]);
    expect((await inbox.waitForEmail()).id).toBe("e1");
    expect(m.calls).toHaveLength(3);
  });

  it("a timeout whose last check went unanswered carries that error as cause", async () => {
    const { c, inbox } = setup([() => (c.advance(5_000), { status: 503, body: "upstream" }), { status: 503, body: "upstream" }]);
    const err = await inbox.waitForEmail({}, { timeout: 5_000 }).catch((e) => e);
    expect(err).toBeInstanceOf(WaitTimeoutError);
    expect(err.cause).toMatchObject({ status: 503 });
    expect(err.message).toMatch(/did not answer the last check/);
  });

  it("past the deadline after a failure, checks once more", async () => {
    const { c, m, inbox } = setup([() => (c.advance(5_000), { status: 503, body: "upstream" }), ok([mail({ id: "e1" })])]);
    expect((await inbox.waitForEmail({}, { timeout: 5_000 })).id).toBe("e1");
    expect(m.calls.map((r) => r.query.timeout)).toEqual(["5", "0"]);
  });

  it("retries a fetch failure (TypeError with cause), throws any other TypeError at once", async () => {
    const netFail = () => {
      throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
    };
    const bug = () => {
      throw new TypeError("x is not a function");
    };
    const a = setup([netFail, ok([mail({ id: "e1" })])]);
    expect((await a.inbox.waitForEmail()).id).toBe("e1");
    const b = setup([bug]);
    await expect(b.inbox.waitForEmail()).rejects.toThrow("x is not a function");
    expect(b.m.calls).toHaveLength(1);
  });

  it("throws other API errors at once", async () => {
    const { m, inbox } = setup([{ status: 400, body: { error: "Invalid tag" } }]);
    await expect(inbox.waitForEmail()).rejects.toMatchObject({ status: 400 });
    expect(m.calls).toHaveLength(1);
  });

  it("validates tags in filters before any request", async () => {
    const { m, inbox } = setup([]);
    await expect(inbox.waitForEmail({ tag: "Bad Tag" })).rejects.toThrow(TypeError);
    await expect(inbox.waitForEmail({ tagPrefix: "a/b" })).rejects.toThrow(TypeError);
    await expect(inbox.waitForEmail({ to: "qa+BAD TAG@mx-inbox.dev" })).rejects.toThrow(TypeError);
    expect(m.calls).toHaveLength(0);
  });

  it("uses the handle's tag unless the filter names a tag, prefix or recipient", async () => {
    const { m, inbox } = setup([ok([mail({ id: "e1" })]), ok([mail({ id: "e2" })]), ok([mail({ id: "e3" })])], { tag: "ci-7" });
    await inbox.waitForEmail();
    await inbox.waitForEmail({ tagPrefix: "ci" });
    await inbox.waitForEmail({ tag: "other" });
    expect(m.calls.map((r) => r.query.tag)).toEqual(["ci-7", undefined, "other"]);
  });

  it("refuses a count over 100", async () => {
    const { inbox } = setup([]);
    await expect(inbox.waitForEmails({}, { count: 101 })).rejects.toThrow(RangeError);
  });
});

describe("expectNoEmail", () => {
  it("resolves on 200 with nothing (expect=none)", async () => {
    const { c, m, inbox } = setup([() => (c.advance(3_000), { status: 200, body: { emails: [], next: "s1", waited_ms: 3000 } })]);
    await inbox.expectNoEmail({ tag: "t" }, { within: 3_000 });
    expect(m.calls[0].query).toMatchObject({ expect: "none", timeout: "3", tag: "t" });
    expect(m.calls[0].query.count).toBeUndefined();
  });

  it("throws UnexpectedEmailError on 409", async () => {
    const { inbox } = setup([{ status: 409, body: { emails: [mail({ id: "e1", subject: "Reset" })], next: "s2" } }]);
    const err = await inbox.expectNoEmail().catch((e) => e);
    expect(err).toBeInstanceOf(UnexpectedEmailError);
    expect(err.emails[0].id).toBe("e1");
  });

  it("with a RegExp filter, an email that doesn't match is not a failure", async () => {
    const { c, inbox } = setup([ok([mail({ id: "e1", subject: "Welcome" })]), () => (c.advance(5_000), timedOut([mail({ id: "e1", subject: "Welcome" })]))]);
    await expect(inbox.expectNoEmail({ subject: /reset/i })).resolves.toBeUndefined();
  });

  it("with a RegExp filter, a matching email fails", async () => {
    const { inbox } = setup([ok([mail({ id: "e1", subject: "Reset your password" })])]);
    await expect(inbox.expectNoEmail({ subject: /reset/i })).rejects.toBeInstanceOf(UnexpectedEmailError);
  });

  // The server never answered, so nothing was checked: passing would be a false negative.
  const tooMany = (c: ReturnType<typeof clock>) => () => (
    c.advance(2_500), { status: 429, body: { error: "Too many concurrent waits", code: "too_many_waits" }, headers: { "Retry-After": "0.01" } }
  );
  const down = (c: ReturnType<typeof clock>) => () => (c.advance(2_500), { status: 503, body: "upstream" });

  it.each([
    ["429", tooMany, 429],
    ["503", down, 503],
  ])("rejects when every check until the deadline is a %s", async (_name, reply, status) => {
    const c = clock();
    const m = mockFetch([reply(c), reply(c), reply(c)]);
    const inbox = createClient({ apiKey: "k", baseUrl: "https://api.example", fetch: m.fetch, now: c.now }).inbox("inb_1", { email: EMAIL });
    await expect(inbox.expectNoEmail({ tag: "t" }, { within: 5_000 })).rejects.toMatchObject({ status });
    expect(m.calls).toHaveLength(3);
    expect(m.calls[2].query.timeout).toBe("0");
  });

  it.each([
    ["429", tooMany, 429],
    ["503", down, 503],
  ])("with a RegExp filter, rejects when every check until the deadline is a %s", async (_name, reply, status) => {
    const c = clock();
    const m = mockFetch([reply(c), reply(c), reply(c)]);
    const inbox = createClient({ apiKey: "k", baseUrl: "https://api.example", fetch: m.fetch, now: c.now }).inbox("inb_1", { email: EMAIL });
    await expect(inbox.expectNoEmail({ subject: /reset/i }, { within: 5_000 })).rejects.toMatchObject({ status });
  });

  it("a failure followed by a 200 at the deadline passes", async () => {
    const { c, m, inbox } = setup([
      () => (c.advance(5_000), { status: 503, body: "upstream" }),
      { status: 200, body: { emails: [], next: "s1", waited_ms: 0 } },
    ]);
    await expect(inbox.expectNoEmail({ tag: "t" }, { within: 5_000 })).resolves.toBeUndefined();
    expect(m.calls).toHaveLength(2);
  });

  it("with a RegExp filter, a capped account is not 'no email'", async () => {
    const { c, inbox } = setup([() => (c.advance(5_000), timedOut([], { limit_reached: "monthly" }))]);
    const err = await inbox.expectNoEmail({ subject: /reset/i }).catch((e) => e);
    expect(err).toBeInstanceOf(WaitTimeoutError);
    expect(err.limitReached).toBe("monthly");
  });

  it("server-filtered: a 200 with limit_reached is not 'no email'", async () => {
    const { c, m, inbox } = setup([() => (c.advance(5_000), { status: 200, body: { emails: [], next: "s1", waited_ms: 5_000, limit_reached: "monthly" } })]);
    const err = await inbox.expectNoEmail({ tag: "t" }).catch((e) => e);
    expect(err).toBeInstanceOf(WaitTimeoutError);
    expect(err.limitReached).toBe("monthly");
    expect(err.message).toMatch(/monthly cap/);
    expect(m.calls[0].query.expect).toBe("none");
  });
});

describe("wait loop hardening", () => {
  it("expect=none: a 408 is not 'no email', and a 200 that isn't a wait answer is never a pass", async () => {
    const a = setup([{ status: 408, body: { error: "request timed out" } }]);
    const errA = await a.inbox.expectNoEmail({}, { within: 0 }).catch((e) => e);
    expect(errA).toMatchObject({ status: 408 });
    const b = setup([{ status: 200, body: {} }, { status: 200, body: "<html>" }]);
    await expect(b.inbox.expectNoEmail({}, { within: 0 })).rejects.toThrow(/unexpected response/);
  });

  it("a normal wait: a 409 is an error, a malformed 200 is retried", async () => {
    const a = setup([{ status: 409, body: { emails: [] } }]);
    await expect(a.inbox.waitForEmail({}, { timeout: 0 })).rejects.toMatchObject({ status: 409 });
    const b = setup([{ status: 200, body: { emails: "nope" } }, ok([mail({ id: "e1" })])]);
    expect((await b.inbox.waitForEmail()).id).toBe("e1");
  });

  it("an unexpected 2xx is an error at once, never a pass", async () => {
    const { m, inbox } = setup([{ status: 204 }]);
    await expect(inbox.expectNoEmail({}, { within: 5_000 })).rejects.toMatchObject({ status: 204 });
    expect(m.calls).toHaveLength(1);
  });

  it("retries a 500", async () => {
    const { m, inbox } = setup([{ status: 500, body: { error: "Database error" } }, ok([mail({ id: "e1" })])]);
    expect((await inbox.waitForEmail()).id).toBe("e1");
    expect(m.calls).toHaveLength(2);
  });

  it("never pauses past the deadline, and Retry-After 0 means the 5 s default", async () => {
    const tooMany = (retryAfter: string): Reply => ({ status: 429, body: { error: "busy" }, headers: { "Retry-After": retryAfter } });
    const a = setup([tooMany("3600"), tooMany("3600")]);
    await expect(a.inbox.waitForEmail({}, { timeout: 1_000 })).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(a.sleeps).toEqual([1_000]);
    const b = setup([tooMany("0"), ok([mail({ id: "e1" })])]);
    await b.inbox.waitForEmail({}, { timeout: 60_000 });
    expect(b.sleeps).toEqual([5_000]);
  });

  it("an early 408 with nothing new pauses 250 ms instead of spinning", async () => {
    const { m, inbox, sleeps } = setup([timedOut(), timedOut(), ok([mail({ id: "e1" })])]);
    await inbox.waitForEmail({}, { timeout: 10_000 });
    expect(sleeps).toEqual([250, 250]);
    expect(m.calls).toHaveLength(3);
  });

  it("a RegExp filter keeps checking past the deadline while the server returns full pages", async () => {
    const { c, m, inbox } = setup([
      () => (c.advance(5_000), ok([mail({ id: "e1", subject: "Welcome" })])),
      ok([mail({ id: "e1", subject: "Welcome" }), mail({ id: "e2", subject: "Reset your password" })]),
    ]);
    await expect(inbox.expectNoEmail({ subject: /reset/i }, { within: 5_000 })).rejects.toBeInstanceOf(UnexpectedEmailError);
    expect(m.calls.map((r) => r.query.count)).toEqual(["1", "2"]);
  });

  it("expectNoEmail: an early empty answer before the deadline is not enough, it checks again at the deadline", async () => {
    const { c, m, inbox } = setup([
      () => (c.advance(4_900), { status: 200, body: { emails: [], next: "s1" } }),
      { status: 409, body: { emails: [mail({ id: "e1", subject: "Reset" })] } },
    ]);
    await expect(inbox.expectNoEmail({}, { within: 5_000 })).rejects.toBeInstanceOf(UnexpectedEmailError);
    // The first answer covered 4.9 of the 5 s; the second check covers the rest.
    expect(m.calls.map((r) => r.query.timeout)).toEqual(["5", "0.1"]);
  });

  it("expectNoEmail: a 200 that carries emails is a failure", async () => {
    const { inbox } = setup([{ status: 200, body: { emails: [mail({ id: "e1" })] } }]);
    await expect(inbox.expectNoEmail({}, { within: 0 })).rejects.toBeInstanceOf(UnexpectedEmailError);
  });

  it("a full page of duplicates does not keep a filtered wait alive past the deadline", async () => {
    const page = ok([mail({ id: "e1", subject: "Welcome" })]);
    const { c, m, inbox } = setup([() => (c.advance(1_000), page), () => (c.advance(1_000), ok([mail({ id: "e1", subject: "Welcome" }), mail({ id: "e1", subject: "Welcome" })])), page, page]);
    await expect(inbox.waitForEmail({ subject: /reset/i }, { timeout: 1_500 })).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(m.calls.length).toBeLessThanOrEqual(3);
  });

  it("a sender RegExp falls back to the envelope sender when from_addr is empty", async () => {
    const { inbox } = setup([ok([mail({ id: "e1", from_addr: "", envelope_from: "app@acme.example" })])]);
    expect((await inbox.waitForEmail({ from: /acme\.example$/ })).id).toBe("e1");
  });

  it("getInbox checks the id before any request, and that the answer is that address", async () => {
    const m = mockFetch([{ status: 200, body: { address: { id: "other", kind: "test", local_part: "qa", domain: "mx-inbox.dev" } } }]);
    const mxf = createClient({ apiKey: "k1", fetch: m.fetch });
    await expect(mxf.getInbox("..")).rejects.toThrow(TypeError);
    expect(m.calls).toHaveLength(0);
    await expect(mxf.getInbox("a1")).rejects.toThrow(/another address/);
  });

  it("an invalid baseUrl is not echoed (it may carry a key)", () => {
    for (const baseUrl of ["https://gw.example/?", "https://gw.example/#", "https://gw.example/?api_key=mf_live_SECRET", "https://gw.example ", "https://gw.example/mxf/\t", "https://user:hunter2@gw.example"]) {
      expect(() => createClient({ apiKey: "mf_live_SECRET", baseUrl })).toThrow(/^Invalid baseUrl: it must be/);
    }
  });

  it("redacts a key that straddles the 200-character cut of a text error body", async () => {
    const key = "mf_live_0123456789abcdef";
    const m = mockFetch([{ status: 502, body: "x".repeat(190) + key }]);
    const err = await createClient({ apiKey: key, fetch: m.fetch }).getInbox("a1").catch((x) => x);
    expect(err.message).not.toContain("mf_live_01");
  });

  it("redacts a key with a quote in a decoded error body", async () => {
    const key = 'mf_live_a"b';
    const m = mockFetch([{ status: 400, body: { error: `echo ${key}`, code: key, nested: [{ v: key }] } }]);
    const err = await createClient({ apiKey: key, fetch: m.fetch }).getInbox("a1").catch((x) => x);
    expect(JSON.stringify([err.message, err.code, err.body])).not.toContain('a\\"b');
    expect(err.body.nested[0].v).toBe("[redacted]");
  });

  it("refuses a negative or non-finite timeout", async () => {
    const { m, inbox } = setup([]);
    await expect(inbox.waitForEmail({}, { timeout: -1 })).rejects.toThrow(RangeError);
    await expect(inbox.expectNoEmail({}, { within: Number.NaN })).rejects.toThrow(RangeError);
    expect(m.calls).toHaveLength(0);
  });

  it("address() without a known email throws before recording the start", () => {
    const { mxf } = setup([]);
    const bare = mxf.inbox("inb_2");
    expect(() => bare.address("t")).toThrow(/no address yet/);
  });
});

describe("purge, ingest, delete", () => {
  it("purge sends the handle's tag by default; null purges the whole inbox", async () => {
    const { m, inbox } = setup(
      [
        { status: 200, body: { deleted: 3, before: "x" } },
        { status: 202, body: { deleted: 1000, job_id: "j1", before: "x" } },
      ],
      { tag: "ci-7" }
    );
    expect(await inbox.purge()).toEqual({ deleted: 3, before: "x" });
    expect(await inbox.purge({ tag: null, before: new Date("2026-11-21T00:00:00Z") })).toMatchObject({ job_id: "j1" });
    expect(m.calls[0]).toMatchObject({ method: "DELETE", path: "/api/addresses/inb_1/emails", query: { tag: "ci-7" } });
    expect(m.calls[1].query).toEqual({ before: "2026-11-21T00:00:00.000Z" });
  });

  it("sendTestEmail posts JSON with the tag", async () => {
    const { m, inbox } = setup([{ status: 202, body: { email_id: "e1" } }]);
    expect(await inbox.sendTestEmail({ from: "app@acme.example", subject: "Verify", text: "code 482913" }, { tag: "run-1" })).toEqual({ email_id: "e1" });
    expect(m.calls[0]).toMatchObject({ method: "POST", path: "/api/addresses/inb_1/messages", query: { tag: "run-1" } });
    expect(m.calls[0].headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(m.calls[0].body as string)).toEqual({ from: "app@acme.example", subject: "Verify", text: "code 482913" });
  });

  it("ingest posts raw RFC 822", async () => {
    const { m, inbox } = setup([{ status: 202, body: { email_id: "e1" } }]);
    await inbox.ingest("From: a@b.example\r\nSubject: x\r\n\r\nhi\r\n");
    expect(m.calls[0].headers.get("content-type")).toBe("message/rfc822");
    expect(m.calls[0].query).toEqual({});
  });

  it("ingest refusals surface the API code", async () => {
    const { inbox } = setup([{ status: 403, body: { error: "Daily limit reached", code: "daily_limit" } }]);
    await expect(inbox.ingest("From: a@b.example\r\n\r\nx")).rejects.toMatchObject({ status: 403, code: "daily_limit" });
  });

  it("delete removes the inbox", async () => {
    const { m, inbox } = setup([{ status: 200, body: { success: true } }]);
    await inbox.delete();
    expect(m.calls[0]).toMatchObject({ method: "DELETE", path: "/api/addresses/inb_1" });
  });
});
