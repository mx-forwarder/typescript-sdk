import type { Email } from "../src";

export interface Req {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: unknown;
}

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** A fetch answering from a script, in order; records every request. */
export function mockFetch(replies: (Reply | ((req: Req) => Reply))[]) {
  const calls: Req[] = [];
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const req: Req = {
      method: init?.method ?? "GET",
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    calls.push(req);
    const next = replies.shift();
    if (!next) throw new Error(`unexpected request ${req.method} ${req.path}`);
    const r = typeof next === "function" ? next(req) : next;
    const body = r.body === undefined ? null : typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status, headers: r.headers });
  };
  return { fetch, calls, pending: () => replies.length };
}

export function mail(fields: Partial<Email> & { id: string }): Email {
  return {
    address_id: "inb_1",
    tag: null,
    message_id: null,
    envelope_from: "app@acme.example",
    envelope_to: "qa@mx-inbox.dev",
    from_addr: "app@acme.example",
    to_addr: "qa@mx-inbox.dev",
    subject: "Hello",
    text_body: null,
    html_body: null,
    spf_result: null,
    dkim_result: null,
    dmarc_result: null,
    size_bytes: 100,
    received_at: "2026-11-21T10:00:00.000Z",
    stored_at: "2026-11-21T10:00:01.000Z",
    codes: [],
    links: [],
    ...fields,
  };
}

/** A clock the test moves by hand. */
export function clock(start = Date.parse("2026-11-21T10:00:00.000Z")) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms), iso: (offset = 0) => new Date(t + offset).toISOString() };
}
