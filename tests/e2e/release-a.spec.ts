import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { login, resetScenario, type, waitForKin } from './helpers';

test.describe.configure({ mode: 'serial' });

test('public page explains Kin and links to the demo', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('a[href="/shop"]').first()).toBeVisible();
});

test('parent completes the baseline demo order by typing and buttons (A04, A12, A19)', async ({ page, baseURL }) => {
  await login(page, 'parent');
  await resetScenario(page.request, baseURL!);
  await page.goto('/shop?voice=off');
  await page.getByRole('button', { name: /^(शुरू करें|Start)/ }).click();
  await waitForKin(page, /नमस्ते|Namaste/);
  await type(page, 'Ek kilo atta, ek litre doodh aur chai patti. Chaar sau ke andar, shaam chhe baje tak.');
  await waitForKin(page, /टोन्ड|toned/);
  await page.getByRole('button', { name: 'टोन्ड' }).click(); // the same domain path as saying it
  await waitForKin(page, /टाटा टी/);
  await page.getByRole('button', { name: /^हाँ$/ }).click();
  await waitForKin(page, /250 ग्राम/);
  await page.getByRole('button', { name: /^हाँ$/ }).click();
  await waitForKin(page, /₹287/);
  await expect(page.getByText('₹303').first()).toBeVisible();
  await page.getByRole('button', { name: /डेमो स्टोर B से/ }).click();
  const confirm = page.getByRole('button', { name: /डेमो ऑर्डर कन्फ़र्म/ });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('₹287').last()).toBeVisible();
  // Main controls are reachable and the confirmation is not clipped at this width.
  await confirm.scrollIntoViewIfNeeded();
  const box = await confirm.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(200);
  expect(box!.height).toBeGreaterThanOrEqual(48);
  for (const name of [/फिर से/, /धीरे/]) {
    const b = await page.getByRole('button', { name }).boundingBox();
    expect(b!.height).toBeGreaterThanOrEqual(48);
  }
  // A generic yes is not consent.
  await type(page, 'haan');
  await waitForKin(page, /साफ़ कहिए/);
  await confirm.click();
  await expect(page.getByText(/D-\d{4}/).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/डेमो ऑर्डर/).first()).toBeVisible();
});

test('family approves an exact exception in a separate session; parent sees it (A06, A11)', async ({ browser, baseURL }) => {
  const parentCtx = await browser.newContext();
  const familyCtx = await browser.newContext();
  const parent = await parentCtx.newPage();
  const family = await familyCtx.newPage();
  await login(parent, 'parent');
  await resetScenario(parent.request, baseURL!);
  await parent.goto('/shop?voice=off');
  await parent.getByRole('button', { name: /^(शुरू करें|Start)/ }).click();
  await waitForKin(parent, /नमस्ते/);
  await type(parent, 'ek kilo atta, do packet ek litre amul taaza doodh aur 250 gram tata tea ka ek packet. chaar sau ke andar');
  await waitForKin(parent, /₹347/);
  await parent.getByRole('button', { name: /डेमो स्टोर B से/ }).click();
  await waitForKin(parent, /राहुल से पूछें/);
  await parent.getByRole('button', { name: /राहुल से पूछें/ }).click();
  await waitForKin(parent, /राहुल को भेज दिया/);

  await login(family, 'family_admin');
  await expect(family.getByText('Amul Taaza toned milk 1 L × 2')).toBeVisible({ timeout: 10_000 });
  await expect(family.getByText('₹347').first()).toBeVisible();
  await family.getByRole('button', { name: /Approve ₹347/ }).click();
  await expect(family.getByText('Approved').first()).toBeVisible({ timeout: 10_000 });

  // The parent's page polls and presents the refreshed review; approval did not place an order.
  await expect(parent.getByRole('button', { name: /डेमो ऑर्डर कन्फ़र्म/ })).toBeVisible({ timeout: 25_000 });
  await expect(parent.getByText(/D-\d{4}/)).toHaveCount(0);
  await parentCtx.close();
  await familyCtx.close();
});

test('keyboard: skip link first, visible focus, and no serious axe violations on /shop and /family', async ({ page }) => {
  await login(page, 'parent');
  await page.goto('/shop?voice=off');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  const shop = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(shop.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await login(page, 'family_admin');
  const fam = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(fam.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});

test('role spoofing: the family session cannot open the parent basket API (A16)', async ({ page, baseURL }) => {
  await login(page, 'family_admin');
  const r = await page.request.post('/api/v1/requests', { headers: { Origin: baseURL! }, data: {} });
  expect(r.status()).toBe(403);
  const cross = await page.request.post('/api/v1/requests', { headers: { Origin: 'https://evil.example' }, data: {} });
  expect(cross.status()).toBe(403);
});
