import { test as base } from "@playwright/test";
import { createClient, uniqueTag, type Inbox } from "@mx-forwarder/sdk";

const mxf = createClient(); // MXF_API_KEY

/** One inbox per worker; a fresh tag per test keeps parallel tests and retries apart. */
export const test = base.extend<{ mailbox: { tag: string; to: string } }, { inbox: Inbox }>({
  inbox: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const id = process.env.MXF_INBOX_ID;
      if (id) return use(await mxf.getInbox(id));
      const inbox = await mxf.createInbox({ label: "playwright" });
      await use(inbox);
      // Inboxes count toward the plan's address limit. Deleting needs an admin key.
      await inbox.delete().catch((err) => console.warn(`could not delete test inbox ${inbox.id}: ${err.message}`));
    },
    { scope: "worker" },
  ],
  mailbox: async ({ inbox }, use) => {
    const tag = uniqueTag("pw");
    await use({ tag, to: inbox.address(tag) });
    await inbox.purge({ tag });
  },
});

export { expect } from "@playwright/test";
