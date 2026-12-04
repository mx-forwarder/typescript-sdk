# Changelog

## 0.1.0 (unreleased)

- Test inboxes: `createInbox`, `getInbox`, `address(tag)`, `waitForEmail(s)`, `expectNoEmail`, `sendTestEmail`, `ingest`, `purge`, `delete`.
- Helpers: `getCode`, `getLink`, `uniqueTag`, `isValidTag`, `assertTag`, `tagOfAddress`.
- `verifyWebhook` for the `X-MailForwarder-Signature-V2` header, including secret rotation.
