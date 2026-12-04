import { describe, expect, it } from "vitest";
import { DEFAULT_BASE_URL, UnexpectedEmailError, createClient, getCode, getLink, uniqueTag } from "../src";

// Gated: MXF_E2E_BASE_URL=<staging dashboard> MXF_API_KEY=<admin key> npm test
const BASE_URL = process.env.MXF_E2E_BASE_URL;
const API_KEY = process.env.MXF_API_KEY;

const VERIFY = {
  from: "Acme <app@acme.example>",
  subject: "Verify your email",
  text: "Your verification code is 482913.",
  html: '<p>Your verification code is <b>482913</b>.</p><p><a href="https://app.acme.example/verify?token=abc123">Verify email</a></p>',
};

describe.runIf(BASE_URL && API_KEY)("@mx-forwarder/sdk against staging", () => {
  it("create → address(tag) → send → wait → code and link → expectNoEmail → purge → delete", { timeout: 180_000 }, async () => {
    if (new URL(BASE_URL!).host === new URL(DEFAULT_BASE_URL).host) throw new Error("MXF_E2E_BASE_URL is production: e2e runs against staging only");
    const mxf = createClient({ baseUrl: BASE_URL, apiKey: API_KEY });
    const inbox = await mxf.createInbox({ label: "sdk staging e2e" });
    try {
      const tag = uniqueTag("sdk-e2e");
      const to = inbox.address(tag);
      await inbox.expectNoEmail({ tag }, { within: 2_000 });

      await inbox.sendTestEmail(VERIFY, { tag });
      // Through the deployed queue and processing worker.
      const email = await inbox.waitForEmail({ to, subject: /verify/i }, { timeout: 60_000 });
      expect(email).toMatchObject({ tag, subject: "Verify your email" });
      expect(getCode(email)).toBe("482913");
      expect(getLink(email)).toBe("https://app.acme.example/verify?token=abc123");

      await expect(inbox.expectNoEmail({ tag }, { within: 0 })).rejects.toBeInstanceOf(UnexpectedEmailError);
      await inbox.expectNoEmail({ tag, subject: /reset/i }, { within: 3_000 });

      const purged = await inbox.purge({ tag });
      expect(purged.deleted).toBe(1);
      await inbox.expectNoEmail({ tag }, { within: 0 });
    } finally {
      await inbox.delete();
    }
    await expect(mxf.getInbox(inbox.id)).rejects.toMatchObject({ status: 404 });
  });
});
