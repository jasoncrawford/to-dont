import { test, expect, Page } from '@playwright/test';
import { addTodo, createSection, CMD, getStoredTodos } from './helpers';

// Runs against the production build served by `vite preview` with the headers
// from vercel.json (see the `security-headers` project in playwright.config.ts),
// so a Content-Security-Policy that breaks the app fails here, not in prod.

async function recordViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', e => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${e.violatedDirective} blocked ${e.blockedURI || '(inline)'} at ${e.sourceFile}:${e.lineNumber}`,
      );
    });
  });
  const consoleCsp: string[] = [];
  page.on('console', msg => {
    if (/Content Security Policy/i.test(msg.text())) consoleCsp.push(msg.text());
  });
  return async () => [
    ...(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)),
    ...consoleCsp,
  ];
}

async function openFresh(page: Page) {
  await page.goto('/?test-mode=1');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('decay-todos-view-mode', 'active');
  });
  await page.reload();
  await page.waitForSelector('.new-item', { state: 'visible' });
}

test('serves the security headers from vercel.json', async ({ page }) => {
  const response = await page.goto('/');
  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy']).toContain('camera=()');
});

test('the app runs under the policy without violations', async ({ page }) => {
  const violations = await recordViolations(page);
  await openFresh(page);

  await addTodo(page, 'First item');
  await addTodo(page, 'Second item!');
  await createSection(page, 'A section');
  await addTodo(page, 'Third item');

  // Link creation via Cmd+K
  const first = page.locator('.todo-item .text').first();
  await first.click();
  await first.press('End');
  for (let i = 0; i < 4; i++) await first.press('Shift+ArrowLeft');
  await page.keyboard.press(`${CMD}+k`);
  await page.locator('.link-editor input').fill('https://example.com');
  await page.locator('.link-editor input').press('Enter');

  // Context menu
  await page.locator('.todo-item').nth(1).click({ button: 'right' });
  await page.keyboard.press('Escape');

  // Drag and drop reorder (clones rows and styles them inline)
  const handle = await page.locator('.todo-item').first().locator('.drag-handle').boundingBox();
  const target = await page.locator('.todo-item').last().boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle!.x + handle!.width / 2, target!.y + target!.height + 5, { steps: 10 });
  await page.mouse.up();

  // Every view
  for (const view of ['important', 'snoozed', 'faded', 'done', 'active']) {
    await page.locator(`#${view}ViewBtn`).click();
  }

  await expect(async () => {
    expect((await getStoredTodos(page)).length).toBeGreaterThanOrEqual(3);
  }).toPass();
  expect(await violations()).toEqual([]);
});

test('the service worker registers under the policy', async ({ page }) => {
  const violations = await recordViolations(page);
  await page.goto('/');
  const scope = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return registration.active ? registration.scope : null;
  });
  expect(scope).toBe(new URL('/', page.url()).href);
  expect(await violations()).toEqual([]);
});

test('the PWA manifest loads under the policy', async ({ page }) => {
  await page.goto('/');
  const cdp = await page.context().newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest');
  expect(manifest.errors).toEqual([]);
  expect(manifest.data).toContain("To-Don't");
});

test('the browser queues violation reports for the csp endpoint', async ({ page }) => {
  // Chrome sends Reporting API reports from its network service about a minute
  // later, out of reach of page.route, so watch its report queue over CDP.
  // Delivery to /api/csp-report is covered by tests/csp-report-api.spec.ts.
  const cdp = await page.context().newCDPSession(page);
  const queued: { type: string; destination: string; body: Record<string, unknown> }[] = [];
  cdp.on('Network.reportingApiReportAdded', ({ report }) => queued.push(report));
  await cdp.send('Network.enableReportingApi', { enable: true });

  await page.goto('/');
  await page.evaluate(() => fetch('https://blocked.invalid/').catch(() => {}));

  await expect.poll(() => queued.filter(r => r.type === 'csp-violation').length).toBeGreaterThan(0);
  const report = queued.find(r => r.type === 'csp-violation')!;
  expect(report.destination).toBe('csp');
  expect(report.body.effectiveDirective).toBe('connect-src');
  expect(report.body.blockedURL).toBe('https://blocked.invalid/');
});
