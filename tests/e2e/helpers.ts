import { expect, type APIRequestContext, type Page } from '@playwright/test';

export async function login(page: Page, role: 'parent' | 'family_admin') {
  await page.goto('/login');
  await page.getByRole('button', { name: role === 'parent' ? /Sunita/ : /Rahul/ }).click();
  await page.waitForURL(role === 'parent' ? '**/shop' : '**/family');
}

export async function resetScenario(request: APIRequestContext, baseURL: string, scenario = 'baseline') {
  const r = await request.post('/api/v1/demo/scenario', { headers: { Origin: baseURL }, data: { scenario, reset: true } });
  expect(r.ok()).toBeTruthy();
}

/** Type an utterance, as a person without a working microphone would. */
export async function type(page: Page, text: string) {
  const input = page.getByRole('textbox', { name: /लिखकर बताइए|Or type it/ });
  await input.fill(text);
  await page.getByRole('button', { name: /^(भेजें|Send)$/ }).click();
}

export async function waitForKin(page: Page, re: RegExp) {
  await expect(page.locator('[lang] p.enter').first()).toContainText(re, { timeout: 20_000 });
}
