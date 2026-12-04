# @mx-forwarder/sdk

[![CI](https://github.com/mx-forwarder/typescript-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/mx-forwarder/typescript-sdk/actions/workflows/ci.yml)

The TypeScript and JavaScript SDK for [MX Forwarder](https://mx-forwarder.com).

- **Test inboxes** for end-to-end tests: trigger a flow that sends email, wait for it, read the OTP code or magic link, or assert that nothing was sent.
- **Webhook verification**: check that a webhook really came from MX Forwarder.

No runtime dependencies (`fetch` and Web Crypto only). ESM and CommonJS, with types. Node 20+; it should also run on Bun, Deno and Cloudflare Workers, but CI tests Node only.

Also available for [Python](https://github.com/mx-forwarder/python-sdk) and [Go](https://github.com/mx-forwarder/go-sdk). Full guide: https://mx-forwarder.com/docs/testing

```sh
npm install --save-dev @mx-forwarder/sdk
```

## Quick start

Create an API key in Dashboard > API keys (a `member` key can create inboxes, wait, ingest and purge) and set `MXF_API_KEY`.

```ts
import { createClient, getCode, uniqueTag } from "@mx-forwarder/sdk";

const mxf = createClient(); // reads MXF_API_KEY
const inbox = await mxf.getInbox(process.env.MXF_INBOX_ID!); // or: await mxf.createInbox({ label: "signup e2e" })

const to = inbox.address(uniqueTag("signup")); // qa-7f3k2+signup-…@mx-inbox.dev; the test starts now
await signUp(to); // your app sends the email
const email = await inbox.waitForEmail({ to, subject: /verify/i }, { timeout: 60_000 });
const code = getCode(email); // "482913"
```

## Tags

`inbox+tag@mx-inbox.dev` is delivered to `inbox` with tag `tag`. Tags are free and unlimited, so give each test (or each parallel CI run) its own tag instead of its own inbox. A tag is 1-64 characters of `a-z 0-9 . _ -`. The SDK throws on anything else, as the server rejects it: it is never "cleaned up", so two test ids can't collide. `uniqueTag(prefix)` makes a valid, unique one.

### Simulate a bounce

Mail to `inbox+reject@mx-inbox.dev`, or a tag starting with `reject-` (e.g. `inbox.address(uniqueTag("reject"))`), is refused at SMTP with a permanent error, like a hard bounce. Nothing is stored or counted. Over HTTP ingest the same tag throws `MxfError` with status 422 and code `simulated_rejection`. A forwarding address never simulates it, and an unknown inbox answers as usual.

## API

### `createClient(options?)`

| Option | Default |
|---|---|
| `apiKey` | `MXF_API_KEY` |
| `baseUrl` | `MXF_BASE_URL`, else `https://mx-forwarder.com` |
| `fetch` | global `fetch` |

- `await mxf.createInbox({ label?, tag?, webhookUrl? })`: creates a test inbox. `tag` becomes the handle's default tag. `inbox.webhookSecret` holds the signing secret: the API returns it only at creation.
- `await mxf.getInbox(id, { tag? })`: loads an existing test inbox.
- `mxf.inbox(id, { email?, tag? })`: a handle without a request. `address()` needs `email`.

### Inbox

- `inbox.address(tag?)`: `local+tag@domain`. It records when the test started (see [Since](#since-and-clock-skew)).
- `await inbox.waitForEmail(filters?, { timeout?, since? })`: the first matching email. `timeout` defaults to 60 s. Throws `WaitTimeoutError` on timeout.
- `await inbox.waitForEmails(filters?, { count, timeout?, since? })`: `count` emails, oldest first.
- `await inbox.expectNoEmail(filters?, { within?, since? })`: resolves if nothing matching arrives within `within` (default 5 s). Otherwise it throws `UnexpectedEmailError`. It only passes once the server has answered for the whole window: if the last check before the deadline got a 429, 5xx or network error, it rejects with that error. On an account at its daily, monthly or storage cap it rejects with `WaitTimeoutError` (`error.limitReached` set): mail is being refused, so "none arrived" proves nothing.
- `await inbox.sendTestEmail({ from, subject, text?, html?, to?, cc? }, { tag? })`: HTTP ingest. The email goes through the same pipeline as MX mail.
- `await inbox.ingest(rawRfc822, { tag? })`: HTTP ingest of a raw message.
- `await inbox.purge({ tag?, before? })`: deletes the handle's tag (or `tag`; `null` for the whole inbox).
- `await inbox.delete()`: deletes the inbox (admin key).

Filters (all combine):

| Filter | Matches |
|---|---|
| `tag`, `tagPrefix` | the tag. The default is the handle's tag. |
| `to` | the envelope recipient or any To/Cc address, case-insensitive |
| `from` | string: the exact From or envelope sender. RegExp: tested on From. |
| `subject` | string: "subject contains". RegExp: tested on the subject. |
| `q` | full-text search |
| `hasAttachments` | boolean |
| `match` | `(email) => boolean` |

Strings filter on the server. RegExp and `match` are checked in the SDK, which skips non-matching emails and keeps waiting.

### Helpers

- `getCode(email, { pattern? })`: the best extracted OTP code. With `pattern`, it takes the first extracted code matching it, else searches the subject and text with it. Throws when there is none.
- `getLink(email, match?)`: the first action link (verify, magic link, reset, invite). Pass a string (URL contains), a RegExp, or `{ kind, url, text, action }`. Throws when nothing matches.
- `email.codes`, `email.links`: everything extracted.

## Verifying webhooks

Every webhook carries `X-MailForwarder-Delivery-ID`, `X-MailForwarder-Timestamp` and `X-MailForwarder-Signature-V2`. `verifyWebhook` checks the HMAC-SHA256 signature with your address's webhook secret, and that the timestamp is within 5 minutes of your clock.

Pass the raw body exactly as received. A body parsed as JSON and serialised again will not match.

```ts
import { verifyWebhook } from "@mx-forwarder/sdk";

// Fetch-style handlers: Cloudflare Workers, Next.js route handlers, Hono, Bun, Deno
export async function POST(req: Request) {
  const body = new Uint8Array(await req.arrayBuffer());
  if (!(await verifyWebhook(body, req.headers, process.env.WEBHOOK_SECRET))) {
    return new Response("invalid signature", { status: 401 });
  }
  const email = JSON.parse(new TextDecoder().decode(body));
  // ...
  return new Response(null, { status: 200 });
}
```

```ts
// Express: keep the raw body for this route
app.post("/webhooks/email", express.raw({ type: "*/*" }), async (req, res) => {
  if (!(await verifyWebhook(req.body, req.headers, process.env.WEBHOOK_SECRET))) return res.sendStatus(401);
  const email = JSON.parse(req.body.toString("utf8"));
  // ...
  res.sendStatus(200);
});
```

- It returns a Promise. Always `await` it: `if (!verifyWebhook(...))` without `await` is never true, so it accepts every request. TypeScript and the `@typescript-eslint/no-misused-promises` rule catch most of these.
- It returns `false` for an empty or unset secret, so a missing environment variable never accepts everything. It also returns `false` when the delivery id or timestamp header is missing.
- The secret is shown once, when the address is created: in the dashboard, or as `inbox.webhookSecret` from `createInbox`.
- After you rotate the secret, the header carries two signatures (new and previous) for 24 hours, and either one passes. Deploy the new secret any time in that window.
- Options: `{ toleranceSeconds }` (default 300).
- The legacy `X-MailForwarder-Signature` header (body only, no timestamp) is not checked: it does not protect against replays.

## How waiting works

Each server wait lasts at most 25 s. `waitForEmail` repeats them until its own timeout. Every call starts again from the original `since`, and emails already seen are skipped by id, so nothing between two calls is lost. A `408` from the server (its wait timed out) is not an error: the SDK just continues. When the account hit its daily, monthly or storage cap, the timeout error says so (`error.limitReached`), so refused mail isn't read as "no email". A `429` (too many concurrent waits) is retried after `Retry-After` (5 s when it is missing), and a 500/502/503/504, network error or malformed answer after 1 s. Pauses never run past your timeout. When the deadline passes on such a failure, the SDK checks once more; if that fails too, the timeout error carries it as `error.cause`. With a RegExp or `match` filter, the SDK keeps checking past the deadline while the server still returns full pages, so a matching email already in the inbox is never missed.

Requests never follow redirects, and errors never include your API key.

Playwright's default test timeout is 30 s, shorter than a 60 s wait: set `timeout: 90_000` in `playwright.config.ts`.

## Since and clock skew

A wait only sees mail received after `since`. By default, `since` is the first time `inbox.address(tag)` was called for that tag on this handle, or when the handle was made. Pass `{ since }` (a Date, epoch ms, ISO string or a `next` cursor) to override it. The SDK subtracts 5 s from your clock, because the server compares `since` with its own receive time. The overlap is harmless: emails are deduplicated by id, and a unique tag per test keeps older mail out.

## Examples

Playwright, Cypress and plain-HTTP (curl) versions of a sign-up test are in [`examples/`](examples) and on https://mx-forwarder.com/docs/testing.

## Development

```sh
npm ci
npm run typecheck
npm test               # unit and conformance tests
npm run pack:smoke     # packs the tarball and imports it from ESM, CJS and TypeScript
```

`testdata/conformance.json` holds test cases shared with the Python and Go SDKs (webhook signatures, tags, code and link helpers). Keep the copies identical.

The staging test runs only with `MXF_E2E_BASE_URL` and `MXF_API_KEY` set, and refuses production.

`npm publish` fails unless `MXF_PUBLISH=1` is set, a guard against accidental publishes.

## License

[MIT](LICENSE)
