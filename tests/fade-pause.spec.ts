import { test, expect, Page } from '@playwright/test';
import { setupPage, addTodo, getTodoByText, toggleImportant, setVirtualTime, getStoredTodos } from './helpers';

const SETTINGS_ITEM_ID = '00000000-0000-4000-8000-000000000000';

async function advanceDays(page: Page, days: number) {
  for (let i = 0; i < days; i++) await page.locator('#advanceDay').click();
}

async function opacityOf(page: Page, text: string): Promise<number> {
  const todo = await getTodoByText(page, text);
  return todo.evaluate(el => parseFloat(window.getComputedStyle(el).opacity));
}

test.describe('Pause fading', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test('button toggles between pausing and resuming', async ({ page }) => {
    const btn = page.locator('#pauseFadingBtn');
    await expect(btn).toHaveText('Pause fading');
    await btn.click();
    await expect(btn).toHaveText('Resume fading');
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await btn.click();
    await expect(btn).toHaveText('Pause fading');
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  test('items do not fade while paused', async ({ page }) => {
    await addTodo(page, 'Vacation task');
    await page.locator('#pauseFadingBtn').click();

    await setVirtualTime(page, 7);

    expect(await opacityOf(page, 'Vacation task')).toBeCloseTo(1, 1);
  });

  test('items do not auto-archive while paused', async ({ page }) => {
    await addTodo(page, 'Long vacation task');
    await page.locator('#pauseFadingBtn').click();

    await setVirtualTime(page, 20);

    await expect(page.locator('.todo-item .text', { hasText: 'Long vacation task' })).toBeVisible();
    const todos = await getStoredTodos(page);
    expect(todos.find((t: any) => t.text === 'Long vacation task').archived).toBe(false);
  });

  test('important items do not escalate while paused', async ({ page }) => {
    await addTodo(page, 'Important task');
    await toggleImportant(page, 'Important task');
    await page.locator('#pauseFadingBtn').click();

    await setVirtualTime(page, 10);

    const todo = await getTodoByText(page, 'Important task');
    await expect(todo).toHaveClass(/important-level-1/);
  });

  test('fading picks up where it left off after resuming', async ({ page }) => {
    await addTodo(page, 'Paused midway');
    await setVirtualTime(page, 7);
    const before = await opacityOf(page, 'Paused midway');
    expect(before).toBeLessThan(0.8);

    await page.locator('#pauseFadingBtn').click();
    await advanceDays(page, 10);
    expect(await opacityOf(page, 'Paused midway')).toBeCloseTo(before, 2);

    await page.locator('#pauseFadingBtn').click();
    // 7 unpaused days so far; still visible, not archived
    expect(await opacityOf(page, 'Paused midway')).toBeCloseTo(before, 2);

    // 7 more unpaused days reach 14: archived
    await advanceDays(page, 7);
    await expect(page.locator('.todo-item .text', { hasText: 'Paused midway' })).toHaveCount(0);
  });

  test('pause is stored as a synced settings event, not an item', async ({ page }) => {
    await page.locator('#pauseFadingBtn').click();

    const unpushed = await page.evaluate(() => (window as any).EventLog.getUnpushedEvents());
    const settings = unpushed.filter((e: any) => e.itemId === SETTINGS_ITEM_ID);
    expect(settings).toHaveLength(1);
    expect(settings[0].field).toBe('fadePauses');
    expect(settings[0].value).toEqual([{ start: expect.any(Number), end: null }]);

    expect(await getStoredTodos(page)).toEqual([]);
  });

  test('pause survives reload and log compaction', async ({ page }) => {
    await addTodo(page, 'Task');
    await page.locator('#pauseFadingBtn').click();

    // Mark everything synced so compaction replaces it all with snapshots
    await page.evaluate(() => {
      const events = JSON.parse(localStorage.getItem('decay-events') || '[]');
      for (const e of events) e.seq = 1;
      localStorage.setItem('decay-events', JSON.stringify(events));
      (window as any).EventLog.compactEvents();
    });

    await page.reload();
    await expect(page.locator('#pauseFadingBtn')).toHaveText('Resume fading');
    expect((await getStoredTodos(page)).map((t: any) => t.text)).toEqual(['Task']);
  });

  test('a pause from another device takes effect', async ({ page }) => {
    await page.evaluate((itemId) => {
      (window as any).EventLog.appendRemoteEvents([{
        id: crypto.randomUUID(),
        itemId,
        type: 'field_changed',
        field: 'fadePauses',
        value: [{ start: (window as any).getVirtualNow(), end: null }],
        timestamp: (window as any).getVirtualNow(),
        clientId: 'other-device',
        seq: 5,
      }]);
      (window as any).render();
    }, SETTINGS_ITEM_ID);

    await expect(page.locator('#pauseFadingBtn')).toHaveText('Resume fading');
  });
});
