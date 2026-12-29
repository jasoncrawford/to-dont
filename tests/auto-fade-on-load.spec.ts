import { test, expect, Page } from '@playwright/test';
import { setupPage, getStoredTodos } from './helpers';

// Issue #226: auto-fading is derived from the fading rules, so a fade that a
// device made but hasn't pushed (e.g. by out-of-date code whose pushes the
// server refused) is dropped on load and worked out again with current code
// and state. Fades the user chose (archiving completed items) are kept, as
// are fades the server already has.

const DAY = 24 * 60 * 60 * 1000;

function event(itemId: string, type: string, field: string | null, value: unknown, timestamp: number, seq: number | null) {
  return { id: crypto.randomUUID(), itemId, type, field, value, timestamp, clientId: 'old-code', seq };
}

async function loadWithEvents(page: Page, events: unknown[]) {
  await page.evaluate((events) => {
    localStorage.setItem('decay-events', JSON.stringify(events));
    localStorage.removeItem('decay-todos');
  }, events);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
}

test.describe('Auto-fade on load', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test('drops unpushed auto-fades of uncompleted items on load', async ({ page }) => {
    const now = Date.now();
    const recent = crypto.randomUUID();
    await loadWithEvents(page, [
      // Made 3 days ago: current rules keep it, but old code faded it
      event(recent, 'item_created', null, { text: 'Recent task', position: 'n' }, now - 3 * DAY, 1),
      event(recent, 'field_changed', 'archived', true, now - 1000, null),
    ]);

    await expect(page.locator('.todo-item .text', { hasText: 'Recent task' })).toBeVisible();
    const todos = await getStoredTodos(page);
    expect(todos.find((t: any) => t.id === recent).archived).toBe(false);
    const events = await page.evaluate(() => JSON.parse(localStorage.getItem('decay-events') || '[]'));
    expect(events.some((e: any) => e.field === 'archived')).toBe(false);
  });

  test('keeps pushed fades and archived completed items', async ({ page }) => {
    const now = Date.now();
    const pushed = crypto.randomUUID();
    const done = crypto.randomUUID();
    await loadWithEvents(page, [
      event(pushed, 'item_created', null, { text: 'Pushed fade', position: 'n' }, now - 3 * DAY, 1),
      event(pushed, 'field_changed', 'archived', true, now - 2000, 2),
      event(done, 'item_created', null, { text: 'Done task', position: 'o' }, now - 3 * DAY, 3),
      event(done, 'field_changed', 'completed', true, now - 3000, 4),
      event(done, 'field_changed', 'archived', true, now - 1000, null),
    ]);

    await expect(page.locator('.new-item')).toBeVisible();
    const todos = await getStoredTodos(page);
    expect(todos.find((t: any) => t.id === pushed).archived).toBe(true);
    expect(todos.find((t: any) => t.id === done).archived).toBe(true);
    await expect(page.locator('.todo-item .text', { hasText: 'Pushed fade' })).toHaveCount(0);
    await expect(page.locator('.todo-item .text', { hasText: 'Done task' })).toHaveCount(0);
  });

  test('still auto-fades old items when sync is not in use', async ({ page }) => {
    const now = Date.now();
    const old = crypto.randomUUID();
    await loadWithEvents(page, [
      event(old, 'item_created', null, { text: 'Old task', position: 'n' }, now - 15 * DAY, null),
    ]);

    await expect.poll(async () => (await getStoredTodos(page)).find((t: any) => t.id === old)?.archived).toBe(true);
  });
});
