import { defineConfig } from "cypress";
import { createClient, getCode, getLink, uniqueTag, type Inbox } from "@mx-forwarder/sdk";

// The SDK runs in Cypress's Node process (cy.task): the API key never reaches the browser.
// Lazy, so a missing MXF_API_KEY or MXF_INBOX_ID fails the task, not `cypress open`.
let inbox: Promise<Inbox> | undefined;
function getInbox(): Promise<Inbox> {
  const id = process.env.MXF_INBOX_ID;
  if (!id) throw new Error("Set MXF_INBOX_ID to a test inbox id");
  return (inbox ??= createClient().getInbox(id));
}

interface WaitArgs {
  tag: string;
  /** "Subject contains"; task arguments are JSON, so no RegExp. */
  subject?: string;
}

export default defineConfig({
  // waitForEmail below waits up to 60 s.
  taskTimeout: 90_000,
  e2e: {
    baseUrl: process.env.APP_URL ?? "http://localhost:3000",
    setupNodeEvents(on) {
      on("task", {
        async "mxf:address"(prefix: string | null) {
          const tag = uniqueTag(prefix ?? "cy");
          return { tag, to: (await getInbox()).address(tag) };
        },
        async "mxf:code"({ tag, subject }: WaitArgs) {
          return getCode(await (await getInbox()).waitForEmail({ tag, subject }, { timeout: 60_000 }));
        },
        async "mxf:link"({ tag, subject }: WaitArgs) {
          return getLink(await (await getInbox()).waitForEmail({ tag, subject }, { timeout: 60_000 }));
        },
        async "mxf:none"({ tag, subject }: WaitArgs) {
          await (await getInbox()).expectNoEmail({ tag, subject }, { within: 10_000 });
          return null;
        },
        async "mxf:purge"(tag: string) {
          await (await getInbox()).purge({ tag });
          return null;
        },
      });
    },
  },
});
