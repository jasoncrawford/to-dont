import { test, expect, Page } from '@playwright/test';
import { setupPage, getStoredTodos } from './helpers';

// Markup whose handlers the browser runs as soon as it is parsed into the live
// document, even if the containing element is never attached (issue #182).
const PAYLOADS = [
  '<img src="x:nope" onerror="window.__xss.push(\'img\')">',
  '<video><source src="x:nope" onerror="window.__xss.push(\'source\')"></video>',
  '<svg><image href="x:nope" onerror="window.__xss.push(\'svg-image\')"></image></svg>',
];
const PAYLOAD = `Pwned ${PAYLOADS.join('')} text`;

async function resetXssLog(page: Page) {
  await page.evaluate(() => { (window as any).__xss = []; });
}

async function xssLog(page: Page): Promise<string[]> {
  // Deliberate negative wait: resource errors fire asynchronously, so give any
  // handler time to run before checking that none did.
  await page.waitForTimeout(500);
  return page.evaluate(() => (window as any).__xss);
}

test.describe('HTML parsing does not execute untrusted markup', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await resetXssLog(page);
  });

  test('sanitizeHTML parses inertly', async ({ page }) => {
    const out = await page.evaluate(async (html) => {
      const mod = await import('/src/lib/sanitize.ts');
      return mod.sanitizeHTML(html);
    }, PAYLOAD);
    expect(out).not.toContain('<img');
    expect(out).toContain('Pwned');
    expect(await xssLog(page)).toEqual([]);
  });

  test('textLengthOfHTML parses inertly', async ({ page }) => {
    const len = await page.evaluate(async (html) => {
      const mod = await import('/src/lib/sanitize.ts');
      return mod.textLengthOfHTML(html);
    }, PAYLOAD);
    expect(len).toBe('Pwned  text'.length);
    expect(await xssLog(page)).toEqual([]);
  });

  test('plainTextOfHTML parses inertly', async ({ page }) => {
    const text = await page.evaluate(async (html) => {
      const mod = await import('/src/lib/sanitize.ts');
      return mod.plainTextOfHTML(html);
    }, PAYLOAD);
    expect(text).toBe('Pwned  text');
    expect(await xssLog(page)).toEqual([]);
  });

  test('rendering, editing and arrow-splitting a synced item executes nothing', async ({ page }) => {
    await page.evaluate((html) => {
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: 'First', position: 'a' });
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: `${html} -> rest`, position: 'n' });
      window.render();
    }, PAYLOAD);
    await expect(page.locator('.todo-item')).toHaveCount(2);

    // Focus and type (initExclamationCount / input handling)
    const second = page.locator('.todo-item .text').nth(1);
    await second.click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');

    // Complete it: the arrow-split path in toggle-complete
    await page.locator('.todo-item').nth(1).locator('.checkbox').click();
    await expect.poll(async () => (await getStoredTodos(page)).length).toBe(3);

    expect(await xssLog(page)).toEqual([]);
  });
});

test('plainTextOfHTML and sanitizeHTML preserve leading whitespace', async ({ page }) => {
  await setupPage(page);
  const out = await page.evaluate(async () => {
    const mod = await import('/src/lib/sanitize.ts');
    return [mod.sanitizeHTML('  hi <b>there</b>'), mod.plainTextOfHTML('  hi')];
  });
  expect(out).toEqual(['  hi there', '  hi']);
});
