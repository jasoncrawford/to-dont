import { test, expect, Page } from '@playwright/test';
import {
  setupPage, addTodo, getStoredTodos, getTodoByText, getTodoTexts, completeTodo,
  setVirtualTime, CMD,
} from './helpers';

async function openMenu(page: Page, text: string) {
  const todo = await getTodoByText(page, text);
  await todo.hover();
  await todo.locator('.menu-btn').click();
  return page.locator('.context-menu');
}

async function snooze(page: Page, text: string, option: string | RegExp) {
  const menu = await openMenu(page, text);
  await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
  await menu.locator('.context-submenu').getByRole('menuitem', { name: option }).click();
  await expect(page.locator('.context-menu')).toHaveCount(0);
}

async function stored(page: Page, text: string) {
  return (await getStoredTodos(page)).find((t: any) => t.text === text);
}

test.describe('Snooze', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await addTodo(page, 'Task A');
    await addTodo(page, 'Task B');
  });

  test('menu has a Snooze submenu with presets and Custom', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
    const sub = menu.locator('.context-submenu');
    await expect(sub).toBeVisible();
    for (const label of ['Tomorrow', '2 days', '3 days', 'Next week', '1 week', '2 weeks', 'Custom…']) {
      await expect(sub.getByRole('menuitem', { name: new RegExp(`^${label}`) })).toBeVisible();
    }
  });

  test('clicking Snooze also opens the submenu', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).click();
    await expect(menu.locator('.context-submenu')).toBeVisible();
    await expect(page.locator('.context-menu')).toHaveCount(1);
  });

  test('snoozing hides the item from Active and records the snooze', async ({ page }) => {
    const before = await stored(page, 'Task A');
    await snooze(page, 'Task A', /^Tomorrow/);

    await expect(page.locator('.todo-item')).toHaveCount(1);
    expect(await getTodoTexts(page)).toEqual(['Task B']);

    const item = await stored(page, 'Task A');
    const now = await page.evaluate(() => window.getVirtualNow());
    const expected = new Date(now);
    expected.setDate(expected.getDate() + 1);
    expected.setHours(8, 0, 0, 0);
    expect(item.snoozedUntil).toBe(expected.getTime());
    expect(item.snoozeCount).toBe(1);
    expect(item.createdAt).toBe(before.createdAt);
  });

  test('snoozed items are listed in the Snoozed view with their wake time', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await page.locator('#snoozedViewBtn').click();
    await expect(page.locator('#snoozedViewBtn')).toHaveClass(/\bactive\b/);
    await expect(page.locator('#activeViewBtn')).not.toHaveClass(/\bactive\b/);
    await expect(page.locator('.todo-item')).toHaveCount(1);
    const item = page.locator('.todo-item');
    await expect(item.locator('.text')).toHaveText('Task A');
    await expect(item.locator('.date')).toContainText('Tomorrow');
  });

  test('Snoozed view is sorted by wake time', async ({ page }) => {
    await snooze(page, 'Task A', /^2 weeks/);
    await snooze(page, 'Task B', /^Tomorrow/);
    await page.locator('#snoozedViewBtn').click();
    expect(await getTodoTexts(page)).toEqual(['Task B', 'Task A']);
  });

  test('snoozed item returns to Active when its time comes', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await expect(page.locator('.todo-item')).toHaveCount(1);
    await setVirtualTime(page, 2);
    expect(await getTodoTexts(page)).toEqual(['Task A', 'Task B']);
    await page.locator('#snoozedViewBtn').click();
    await expect(page.locator('.todo-item')).toHaveCount(0);
  });

  test('returning item has its fade clock reset', async ({ page }) => {
    await snooze(page, 'Task A', /^2 weeks/);
    await setVirtualTime(page, 15);
    // Task B (never snoozed) has faded away; Task A is back and fresh
    expect(await getTodoTexts(page)).toEqual(['Task A']);
    const item = await stored(page, 'Task A');
    expect(item.archived).toBe(false);
    const opacity = await (await getTodoByText(page, 'Task A')).evaluate(el => parseFloat(getComputedStyle(el).opacity));
    expect(opacity).toBeGreaterThan(0.85);
    // Date column still shows the original creation date
    const createdLabel = await page.evaluate((ts) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' }), item.createdAt);
    await expect((await getTodoByText(page, 'Task A')).locator('.date')).toHaveText(createdLabel);
  });

  test('returning important item has its escalation reset', async ({ page }) => {
    const todo = await getTodoByText(page, 'Task A');
    await todo.hover();
    await todo.locator('.menu-btn').click();
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Mark important' }).click();
    await setVirtualTime(page, 10);
    await expect(await getTodoByText(page, 'Task A')).not.toHaveClass(/important-level-1\b/);
    await snooze(page, 'Task A', /^Tomorrow/);
    await setVirtualTime(page, 12);
    await expect(await getTodoByText(page, 'Task A')).toHaveClass(/important-level-1\b/);
  });

  test('Unsnooze returns the item immediately with a fresh clock', async ({ page }) => {
    await setVirtualTime(page, 10);
    await snooze(page, 'Task A', /^2 weeks/);
    await page.locator('#snoozedViewBtn').click();
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Unsnooze' }).click();
    await expect(page.locator('.todo-item')).toHaveCount(0);

    await page.locator('#activeViewBtn').click();
    expect(await getTodoTexts(page)).toEqual(['Task A', 'Task B']);
    const item = await stored(page, 'Task A');
    const now = await page.evaluate(() => window.getVirtualNow());
    expect(item.snoozedUntil).toBeLessThanOrEqual(now);
    expect(item.snoozedUntil).toBeGreaterThan(now - 60_000);
    expect(item.snoozeCount).toBe(1);
    // Clock reset: still around after another 10 days, unlike Task B
    await setVirtualTime(page, 20);
    expect(await getTodoTexts(page)).toEqual(['Task A']);
  });

  test('Unsnooze is only offered for snoozed items', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await expect(menu.getByRole('menuitem', { name: 'Unsnooze' })).toHaveCount(0);
  });

  test('snooze count increments each time', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await page.locator('#snoozedViewBtn').click();
    await snooze(page, 'Task A', /^2 weeks/);
    expect((await stored(page, 'Task A')).snoozeCount).toBe(2);
  });

  test('Custom opens a date/time picker', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
    await menu.locator('.context-submenu').getByRole('menuitem', { name: 'Custom…' }).click();
    const picker = page.locator('.snooze-picker');
    await expect(picker).toBeVisible();

    const { value, ts } = await page.evaluate(() => {
      const d = new Date(window.getVirtualNow() + 3 * 24 * 60 * 60 * 1000);
      d.setHours(9, 30, 0, 0);
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
        ts: d.getTime(),
      };
    });
    await picker.locator('input[type="datetime-local"]').fill(value);
    await picker.getByRole('button', { name: 'Snooze' }).click();
    await expect(picker).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBe(ts);
    expect(await getTodoTexts(page)).toEqual(['Task B']);
  });

  test('Custom picker closes on Escape without snoozing', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
    await menu.locator('.context-submenu').getByRole('menuitem', { name: 'Custom…' }).click();
    await page.locator('.snooze-picker input').press('Escape');
    await expect(page.locator('.snooze-picker')).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBeNull();
  });

  test('completed items cannot be snoozed', async ({ page }) => {
    await completeTodo(page, 'Task A');
    const menu = await openMenu(page, 'Task A');
    await expect(menu.getByRole('menuitem', { name: 'Snooze', exact: true })).toHaveCount(0);
  });

  test('snoozed important items are hidden from Important view', async ({ page }) => {
    const todo = await getTodoByText(page, 'Task A');
    await todo.hover();
    await todo.locator('.menu-btn').click();
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Mark important' }).click();
    await page.locator('#importantViewBtn').click();
    await expect(page.locator('.todo-item')).toHaveCount(1);
    await snooze(page, 'Task A', /^Tomorrow/);
    await expect(page.locator('.todo-item')).toHaveCount(0);
  });

  test('snoozing a faded item brings it back later', async ({ page }) => {
    await setVirtualTime(page, 15);
    await page.locator('#fadedViewBtn').click();
    await snooze(page, 'Task A', /^Tomorrow/);
    await expect((await stored(page, 'Task A')).archived).toBe(false);
    await page.locator('#snoozedViewBtn').click();
    expect(await getTodoTexts(page)).toEqual(['Task A']);
    await setVirtualTime(page, 17);
    await page.locator('#activeViewBtn').click();
    expect(await getTodoTexts(page)).toEqual(['Task A']);
  });

  test('snooze can be undone', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await expect(page.locator('.todo-item')).toHaveCount(1);
    await page.keyboard.press(`${CMD}+z`);
    expect(await getTodoTexts(page)).toEqual(['Task A', 'Task B']);
  });

  test('Backspace at start merges past a hidden snoozed item', async ({ page }) => {
    await addTodo(page, 'Task C');
    await snooze(page, 'Task B', /^Tomorrow/);
    const c = (await getTodoByText(page, 'Task C')).locator('.text');
    await c.click();
    await c.press('Home');
    await c.press('Backspace');
    expect(await getTodoTexts(page)).toEqual(['Task ATask C']);
    expect((await stored(page, 'Task B'))).toBeTruthy();
  });

  test('Done view offers no snooze', async ({ page }) => {
    await completeTodo(page, 'Task A');
    await page.locator('#doneViewBtn').click();
    const menu = await openMenu(page, 'Task A');
    await expect(menu.getByRole('menuitem', { name: /snooze/i })).toHaveCount(0);
  });
});

test.describe('Snooze on touch devices', () => {
  test.use({ hasTouch: true });

  test('swipe tray has a snooze button that opens the snooze menu', async ({ page }) => {
    await setupPage(page);
    await addTodo(page, 'Task A');
    const btn = page.locator('.todo-item .swipe-btn-snooze');
    await expect(btn).toHaveCount(1);
    await btn.dispatchEvent('click');
    const sub = page.locator('.context-menu .context-submenu');
    await expect(sub).toBeVisible();
    await sub.getByRole('menuitem', { name: /^Tomorrow/ }).click();
    await expect(page.locator('.todo-item')).toHaveCount(0);
  });
});
