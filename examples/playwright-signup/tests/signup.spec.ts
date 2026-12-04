import { getCode, getLink } from "@mx-forwarder/sdk";
import { expect, test } from "./fixtures";

test("sign up with the emailed code", async ({ page, inbox, mailbox }) => {
  await page.goto("/signup");
  await page.getByLabel("Email").fill(mailbox.to);
  await page.getByRole("button", { name: "Sign up" }).click();

  const email = await inbox.waitForEmail({ tag: mailbox.tag, subject: /verify/i }, { timeout: 60_000 });
  await page.getByLabel("Code").fill(getCode(email));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("Welcome")).toBeVisible();
});

test("sign in with a magic link", async ({ page, inbox, mailbox }) => {
  await page.goto("/signin");
  await page.getByLabel("Email").fill(mailbox.to);
  await page.getByRole("button", { name: "Email me a link" }).click();

  const email = await inbox.waitForEmail({ tag: mailbox.tag }, { timeout: 60_000 });
  await page.goto(getLink(email, { kind: "magic_link" }));
  await expect(page.getByText("Signed in")).toBeVisible();
});

test("an unknown address gets no reset email", async ({ page, inbox, mailbox }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(mailbox.to);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("If that account exists")).toBeVisible();

  await inbox.expectNoEmail({ tag: mailbox.tag }, { within: 10_000 });
});
