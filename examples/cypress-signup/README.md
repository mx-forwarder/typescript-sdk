# Cypress: sign-up code, reset link and "no email"

The SDK runs in Cypress's Node process through `cy.task`, so the API key never reaches the browser. Each test gets a fresh tag on one shared test inbox, and the tag is purged afterwards.

## Run

```sh
npm install
export MXF_API_KEY=mf_live_…    # Dashboard > API keys, role member or higher
export MXF_INBOX_ID=…       # a test inbox id (Dashboard, or POST /api/addresses {"kind":"test"})
export APP_URL=http://localhost:3000
npx cypress run
```

Adjust the selectors in `cypress/e2e/signup.cy.ts` to your app.

## Tasks (`cypress.config.ts`)

| Task | Argument | Returns |
|---|---|---|
| `mxf:address` | tag prefix | `{ tag, to }`: a fresh tag and `inbox+tag@mx-inbox.dev`. The test starts here. |
| `mxf:code` | `{ tag, subject? }` | the OTP code of the first matching email |
| `mxf:link` | `{ tag, subject? }` | its first action link (verify, magic link, reset) |
| `mxf:none` | `{ tag, subject? }` | `null` if nothing arrives within 10 s, else the task fails |
| `mxf:purge` | tag | `null` |

Task arguments are JSON, so `subject` is "subject contains" (no RegExp). `taskTimeout` is 90 s, longer than the 60 s wait.
