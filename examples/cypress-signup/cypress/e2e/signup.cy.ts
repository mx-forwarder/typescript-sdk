describe("sign up", () => {
  let mailbox: { tag: string; to: string };

  beforeEach(() => {
    cy.task<{ tag: string; to: string }>("mxf:address", "signup").then((m) => (mailbox = m));
  });

  afterEach(() => {
    cy.task("mxf:purge", mailbox.tag);
  });

  it("verifies with the emailed code", () => {
    cy.visit("/signup");
    cy.get("input[name=email]").type(mailbox.to);
    cy.contains("button", "Sign up").click();

    cy.task<string>("mxf:code", { tag: mailbox.tag, subject: "Verify" }).then((code) => {
      cy.get("input[name=code]").type(code);
      cy.contains("button", "Verify").click();
      cy.contains("Welcome").should("be.visible");
    });
  });

  it("resets the password from the emailed link", () => {
    cy.visit("/forgot-password");
    cy.get("input[name=email]").type(mailbox.to);
    cy.contains("button", "Send reset link").click();

    cy.task<string>("mxf:link", { tag: mailbox.tag, subject: "Reset" }).then((link) => {
      cy.visit(link);
      cy.get("input[name=password]").type("a-new-long-password");
      cy.contains("button", "Save").click();
    });
  });

  it("sends nothing for a second sign-up with the same address", () => {
    cy.visit("/signup?already-registered=1");
    cy.get("input[name=email]").type(mailbox.to);
    cy.contains("button", "Sign up").click();
    cy.task("mxf:none", { tag: mailbox.tag, subject: "Verify" });
  });
});
