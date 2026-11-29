// E2E: signup (demo), connect mock account, create/schedule a post,
// update the bio page ("banner"). Phase 9, Prompt 9.5.
//
// Demo mode only: sign-in is the local demo session, the "connected
// account" is the providers list in Settings (no real platform
// account exists), and scheduling creates a draft/scheduled post in
// localStorage — nothing is published to a platform.
import { expect, test } from "@playwright/test";

async function signInDemo(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "ডেমো হিসেবে ঢুকুন" }).click();
  await expect(page.getByRole("heading", { name: "ড্যাশবোর্ড" })).toBeVisible();
}

test("signup via demo sign-in lands on the dashboard", async ({ page }) => {
  await signInDemo(page);
  await expect(page.getByText("ডেমো মোড")).toBeVisible();
});

test("connect mock account: Settings shows the platform accounts list", async ({ page }) => {
  await signInDemo(page);
  await page.getByRole("button", { name: "সেটিংস" }).click();
  await expect(page.getByRole("heading", { name: "প্ল্যাটফর্ম অ্যাকাউন্ট" })).toBeVisible();
  await expect(page.getByText("Facebook")).toBeVisible();
  await expect(page.getByText("YouTube")).toBeVisible();
});

test("create and schedule a post from the Composer", async ({ page }) => {
  await signInDemo(page);
  await page.getByRole("button", { name: "কম্পোজার" }).click();
  await page.getByPlaceholder("আপনার পোস্ট এখানে লিখুন…").fill("শীতের সেল চলছে — e2e পরীক্ষা");
  await page.getByRole("button", { name: "খসড়া সংরক্ষণ" }).click();
  await expect(page.getByText("খসড়া সংরক্ষিত হয়েছে")).toBeVisible();
  // Schedule it: pick a date + time, then Schedule.
  await page.locator('input[type="date"]').first().fill("2026-12-01");
  await page.locator('input[type="time"]').first().fill("10:30");
  await page.getByRole("button", { name: "শিডিউল করুন" }).click();
  await expect(page.getByRole("button", { name: "ক্যালেন্ডার" })).toBeVisible();
  await page.getByRole("button", { name: "ক্যালেন্ডার" }).click();
  await expect(page.getByText("শীতের সেল চলছে")).toBeVisible();
});

test("update the bio page title and add a link", async ({ page }) => {
  await signInDemo(page);
  await page.getByRole("button", { name: "বায়ো পেজ" }).click();
  await expect(page.getByRole("heading", { name: "বায়ো পেজ" })).toBeVisible();
  await page.getByPlaceholder("পেজের শিরোনাম").fill("আমার লিংক — e2e");
  await page.getByPlaceholder("লিংকের নাম").fill("দোকান");
  await page.getByPlaceholder("লিংকের URL").fill("https://example.com/shop");
  await page.getByRole("button", { name: "লিংক যোগ করুন" }).click();
  await expect(page.getByText("আমার লিংক — e2e")).toBeVisible();
  await expect(page.getByText("দোকান", { exact: false }).first()).toBeVisible();
});
