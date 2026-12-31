import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "Password123!";

async function loginThroughUi(page: Page, email: string, password: string = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText(email)).toBeVisible();
}

async function logoutThroughUi(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
}

test.describe.serial("ApexLedger v3.4 Full Role-Based E2E Suite", () => {
  test("1. Customer isolation, transfer, balance refresh, logout & cache isolation", async ({ page }) => {
    await loginThroughUi(page, "cust1@apex.test");
    await expect(page.getByText("Customer Portfolio")).toBeVisible();
    await expect(page.getByText("ACC-0001").first()).toBeVisible();

    // Staff navigation must not exist and staff routes must show 403 policy card
    await expect(page.getByRole("link", { name: "Risk Monitor" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Audit Trail" })).toHaveCount(0);
    await page.goto("/users");
    await expect(page.getByText("Role Authorization Required")).toBeVisible();
    await page.goto("/risk-monitor");
    await expect(page.getByText("Role Authorization Required")).toBeVisible();

    // Perform a valid customer transfer via masked recipient lookup + confirmation modal
    await page.goto("/transfers");
    await page.getByPlaceholder("e.g. ACC-0002").fill("ACC-0002");
    await page.getByRole("button", { name: "Verify Recipient" }).click();
    await expect(page.getByText(/Holder:/)).toBeVisible();

    await page.getByPlaceholder("0.00").fill("25.00");
    await page.getByPlaceholder("Optional payment note").fill("Playwright E2E rent");
    await page.getByRole("button", { name: /Review & Confirm Transfer/i }).click();
    await page.getByRole("button", { name: /Confirm & Post Transfer/i }).click();
    await expect(page.getByText("Latest Settlement Receipt")).toBeVisible();

    // Verify customer sees updated transaction in Transactions Explorer
    await page.goto("/transactions");
    await expect(page.getByText(/ACC-0001 → ACC-0002/).first()).toBeVisible();

    // Logout must clear cache and prevent previous user's data from appearing for next user
    await logoutThroughUi(page);
    await loginThroughUi(page, "auditor@apex.test");
    await expect(page.getByText("Audit & Hash-Chain Verification")).toBeVisible();
    await expect(page.getByText("Customer Portfolio")).toHaveCount(0);
    await logoutThroughUi(page);
  });

  test("2. Teller deposits cash and cannot freeze accounts", async ({ page }) => {
    await loginThroughUi(page, "teller@apex.test");
    await expect(page.getByText("Teller Window Operations")).toBeVisible();

    await page.goto("/accounts");
    await expect(page.getByRole("button", { name: "Freeze" })).toHaveCount(0);

    await page.goto("/deposits");
    await page.getByPlaceholder("ACC-0001", { exact: true }).fill("ACC-0001");
    await page.getByRole("button", { name: "Load Account" }).click();
    await expect(page.getByText(/Current Balance:/)).toBeVisible();

    await page.getByPlaceholder("1000.00").fill("100.00");
    await page.getByRole("button", { name: /Review & Post Deposit/i }).click();
    await page.getByRole("button", { name: /Confirm Deposit/i }).click();
    await expect(page.getByText("PKR 100.00").first()).toBeVisible();

    await logoutThroughUi(page);
  });

  test("3. Admin freezes/activates account and reverses eligible transaction", async ({ page }) => {
    await loginThroughUi(page, "admin@apex.test");
    await expect(page.getByText("Ledger Integrity:")).toBeVisible();

    await page.goto("/accounts");
    const row = page.locator("tr", { hasText: "ACC-0002" }).first();
    await row.getByRole("button", { name: "Freeze" }).click();
    await page.getByRole("button", { name: "Confirm FROZEN" }).click();
    await expect(row.getByText("FROZEN")).toBeVisible();

    await row.getByRole("button", { name: "Activate" }).click();
    await page.getByRole("button", { name: "Confirm ACTIVE" }).click();
    await expect(row.getByText("ACTIVE")).toBeVisible();

    await page.goto("/transactions");
    const postedDepositRow = page.locator("tbody tr", { hasText: "DEPOSIT" }).filter({ hasText: "POSTED" }).first();
    await postedDepositRow.click();
    await page.getByRole("button", { name: "Reverse Transaction" }).click();
    await page.getByRole("button", { name: "Post Compensating Reversal" }).click();
    await expect(page.getByText("Compensating Reversal Link")).toBeVisible();
    await page.getByRole("button", { name: "Close modal" }).click();

    await logoutThroughUi(page);
  });

  test("4. Compliance runs fraud scan, inspects layering graph, triages alert, and cannot verify audit", async ({ page }) => {
    await loginThroughUi(page, "compliance@apex.test");
    await expect(page.getByText("Compliance & Risk Console")).toBeVisible();

    // Forbidden from Auditor-only page
    await page.goto("/audit-trail");
    await expect(page.getByText("Role Authorization Required")).toBeVisible();

    await page.goto("/risk-monitor");
    await page.getByRole("button", { name: "Run Fraud Scan" }).click();
    await expect(page.getByText("VELOCITY_BURST").first()).toBeVisible();
    await expect(page.getByText("LAYERING_CHAIN").first()).toBeVisible();

    // Select a LAYERING_CHAIN alert to inspect the connected-node graph
    const layeringRow = page.locator("tbody tr", { hasText: "LAYERING_CHAIN" }).first();
    await layeringRow.click();
    await expect(page.getByText(/Connected Layering Transfer Graph/)).toBeVisible();

    await page.getByRole("button", { name: "Confirm Fraud" }).click();
    await expect(page.getByText("CONFIRMED").first()).toBeVisible();

    await logoutThroughUi(page);
  });

  test("5. Auditor verifies intact SHA-256 chain & cannot transact; session expiry & responsive viewports", async ({ page }) => {
    await loginThroughUi(page, "auditor@apex.test");
    await expect(page.getByText("SHA-256 Hash Chain & Ledger Parity Verified")).toBeVisible();

    await page.goto("/audit-trail");
    await expect(page.getByText("Verification Successful")).toBeVisible();
    await expect(page.getByText(/Head Hash:/)).toBeVisible();

    await page.goto("/transfers");
    await expect(page.getByText("Role Authorization Required")).toBeVisible();

    // Responsive checks at mobile (360px), tablet (768px), desktop (1280px)
    await page.goto("/audit-trail");
    for (const width of [360, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByText("Audit Trail & SHA-256 Verification")).toBeVisible();
    }

    // Expired/cleared cookie redirects cleanly to /login
    await page.context().clearCookies();
    await page.goto("/audit-trail");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("6. Complete non-seeded customer registration, zero-balance guidance, teller deposit & first transfer", async ({ page }) => {
    const suffix = Date.now().toString().slice(-6);
    const email = `e2e_cust_${suffix}@example.com`;
    const nationalId = `NID-E2E-${suffix}`;
    const password = "NewCustomer123!";

    // 1. Failed registration stays on /register and does not trigger success notification
    await page.goto("/register");
    await page.getByLabel("Full Name").fill("Zara Onboarding");
    await page.getByLabel("National ID").fill(nationalId);
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel(/Password/).fill("short");
    await page.getByRole("button", { name: "Create Customer Account" }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByText(/at least 8 characters/i)).toBeVisible();
    await expect(page.getByText("Account created successfully! You can now sign in to your ApexLedger account.")).toHaveCount(0);

    // 2. Valid registration redirects to /login with prominent green notification
    await page.getByLabel(/Password/).fill(password);
    await page.getByRole("button", { name: "Create Customer Account" }).click();
    await expect(page).toHaveURL(/\/login\?registered=1$/);
    await expect(
      page.getByText("Account created successfully! You can now sign in to your ApexLedger account.")
    ).toBeVisible();

    // 3. Sign in -> sees own ACTIVE account, 0.00 derived balance & zero-balance teller/admin deposit notice
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText("Customer Portfolio")).toBeVisible();
    await expect(page.getByText(/Teller or Administrator/i).first()).toBeVisible();

    const acctEl = page.locator("a[href^='/accounts?selected='] span.font-mono").first();
    const newAccountNumber = (await acctEl.innerText()).trim();
    expect(newAccountNumber).toMatch(/^ACC-[A-Z0-9]+$/);
    await expect(page.getByText("PKR 0.00").first()).toBeVisible();

    // Verify zero-balance notice on /transfers too, and verify customer cannot self-deposit
    await page.goto("/transfers");
    await expect(page.getByText(/Account requires an initial deposit/i)).toBeVisible();
    await page.goto("/deposits");
    await expect(page.getByText("Role Authorization Required")).toBeVisible();

    await logoutThroughUi(page);

    // 4. Teller deposits PKR 1,000.00 into the new customer's account
    await loginThroughUi(page, "teller@apex.test");
    await page.goto("/deposits");
    await page.getByPlaceholder("ACC-0001", { exact: true }).fill(newAccountNumber);
    await page.getByRole("button", { name: "Load Account" }).click();
    await expect(page.getByText("Zara Onboarding")).toBeVisible();
    await page.getByPlaceholder("1000.00").fill("1000.00");
    await page.getByRole("button", { name: /Review & Post Deposit/i }).click();
    await page.getByRole("button", { name: /Confirm Deposit/i }).click();
    await expect(page.getByText("PKR 1,000.00").first()).toBeVisible();
    await logoutThroughUi(page);

    // 5. New customer signs back in -> updated 1,000.00 balance -> transfers 250.00 -> sees 750.00 + tx history
    await loginThroughUi(page, email, password);
    await expect(page.getByText("PKR 1,000.00").first()).toBeVisible();

    await page.goto("/transfers");
    await page.getByPlaceholder("e.g. ACC-0002").fill("ACC-0001");
    await page.getByRole("button", { name: "Verify Recipient" }).click();
    await expect(page.getByText(/Holder:/)).toBeVisible();
    await page.getByPlaceholder("0.00").fill("250.00");
    await page.getByPlaceholder("Optional payment note").fill("Onboarded first transfer");
    await page.getByRole("button", { name: /Review & Confirm Transfer/i }).click();
    await page.getByRole("button", { name: /Confirm & Post Transfer/i }).click();
    await expect(page.getByText("Latest Settlement Receipt")).toBeVisible();

    await page.goto("/");
    await expect(page.getByText("PKR 750.00").first()).toBeVisible();
    await page.goto("/transactions");
    await expect(page.getByText(new RegExp(`${newAccountNumber} → ACC-0001`)).first()).toBeVisible();
  });
});
