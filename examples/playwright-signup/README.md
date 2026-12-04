# Playwright: sign-up, magic link and "no email" tests

Three tests against your app, each with its own tag on one shared test inbox:

- `sign up with the emailed code`: fills the form, waits for the verification email, types its OTP.
- `sign in with a magic link`: opens the magic link from the email.
- `an unknown address gets no reset email`: asserts nothing arrives within 10 s.

## Run

```sh
npm install
export MXF_API_KEY=mf_live_…           # Dashboard > API keys, role member or higher
export MXF_INBOX_ID=…              # optional: a test inbox id; without it each worker creates one
export APP_URL=http://localhost:3000
npx playwright test
```

Adjust the selectors in `tests/signup.spec.ts` to your app.

## How it works

- `tests/fixtures.ts` gives each worker one `inbox` and each test a `mailbox` with a fresh tag (`uniqueTag("pw")`) and its address `inbox+tag@mx-inbox.dev`. Parallel tests and retries never see each other's mail. The tag is purged after the test.
- `inbox.address(tag)` marks the start of the test. `waitForEmail` only sees mail received after it (minus 5 s for clock skew).
- `waitForEmail` keeps waiting in 25 s server calls up to its `timeout`. The Playwright test timeout (90 s in `playwright.config.ts`) must be longer than that.
- Without SMTP in your app, send mail with `inbox.sendTestEmail({ from, subject, text })` to try the flow.
