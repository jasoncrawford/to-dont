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

async function openCustom(page: Page, text: string) {
  const menu = await openMenu(page, text);
  await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
  await menu.locator('.context-submenu').getByRole('menuitem', { name: 'Pick a date…' }).click();
  return page.locator('.snooze-picker');
}

// YYYY-MM-DD for the local date `days` after the virtual now
async function dayKey(page: Page, days: number): Promise<string> {
  return page.evaluate((days) => {
    const n = new Date(window.getVirtualNow());
    const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + days);
    const pad = (x: number) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, days);
}

async function wakeAt(page: Page, days: number, hour: number): Promise<number> {
  return page.evaluate(([days, hour]) => {
    const n = new Date(window.getVirtualNow());
    return new Date(n.getFullYear(), n.getMonth(), n.getDate() + days, Math.floor(hour), Math.round((hour % 1) * 60)).getTime();
  }, [days, hour]);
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

  test('menu has a Snooze submenu with presets and Pick a date', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
    const sub = menu.locator('.context-submenu');
    await expect(sub).toBeVisible();
    for (const label of ['Tomorrow', '2 days', '3 days', 'Next week', '1 week', '2 weeks', 'Pick a date…']) {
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
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Unsnooze' }).click();
    await page.locator('#activeViewBtn').click();
    await snooze(page, 'Task A', /^2 weeks/);
    expect((await stored(page, 'Task A')).snoozeCount).toBe(2);
  });

  test('snoozed items offer Unsnooze but not Snooze', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await page.locator('#snoozedViewBtn').click();
    const menu = await openMenu(page, 'Task A');
    await expect(menu.getByRole('menuitem', { name: 'Unsnooze' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Snooze', exact: true })).toHaveCount(0);
  });

  test('snoozed items are styled as snoozed', async ({ page }) => {
    await snooze(page, 'Task A', /^Tomorrow/);
    await page.locator('#snoozedViewBtn').click();
    await expect(page.locator('.todo-item')).toHaveClass(/\bsnoozed\b/);
    await page.locator('#activeViewBtn').click();
    await expect(page.locator('.todo-item')).not.toHaveClass(/\bsnoozed\b/);
  });

  test('menu hints omit the default 8 AM time', async ({ page }) => {
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Snooze', exact: true }).hover();
    const hints = await menu.locator('.context-submenu .menu-hint').allTextContents();
    expect(hints.length).toBeGreaterThan(3);
    for (const h of hints) expect(h).not.toMatch(/8\s*AM/);
  });

  test('Pick a date opens a calendar with no text entry, defaulting to tomorrow 8 AM', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    await expect(picker).toBeVisible();
    await expect(picker.locator('input[type="datetime-local"], input[type="date"]')).toHaveCount(0);
    await expect(picker.getByLabel('Time', { exact: true })).toHaveValue(/^8:00\s?AM$/);
    const tomorrow = await dayKey(page, 1);
    await expect(picker.locator(`[data-date="${tomorrow}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(picker.getByRole('button', { name: '8 AM' })).toHaveAttribute('aria-pressed', 'true');
    // Pressing Enter accepts the default
    await page.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBe(await wakeAt(page, 1, 8));
  });

  test('Date picker: choose a day and a time', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    const key = await dayKey(page, 3);
    // The day may be in next month's page
    if (await picker.locator(`[data-date="${key}"]`).count() === 0) {
      await picker.getByRole('button', { name: 'Next month' }).click();
    }
    await picker.locator(`[data-date="${key}"]`).click();
    await picker.getByRole('button', { name: '3 PM' }).click();
    await expect(picker.locator('.snooze-picker-summary')).toContainText('3 PM');
    await picker.getByRole('button', { name: 'Snooze', exact: true }).click();
    await expect(picker).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBe(await wakeAt(page, 3, 15));
    expect(await getTodoTexts(page)).toEqual(['Task B']);
  });

  test('Date picker: past days are disabled', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    const yesterday = await dayKey(page, -1);
    const cell = picker.locator(`[data-date="${yesterday}"]`);
    if (await cell.count()) await expect(cell).toBeDisabled();
  });

  test('Date picker: month navigation', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    await expect(picker.getByRole('button', { name: 'Previous month' })).toBeDisabled();
    const title = await picker.locator('.snooze-picker-month').textContent();
    await picker.getByRole('button', { name: 'Next month' }).click();
    await expect(picker.locator('.snooze-picker-month')).not.toHaveText(title!);
    await picker.getByRole('button', { name: 'Previous month' }).click();
    await expect(picker.locator('.snooze-picker-month')).toHaveText(title!);
  });

  test('Date picker: arrow keys move the selected day', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBe(await wakeAt(page, 9, 8));
  });

  test('Date picker shows the whole current month, past days disabled', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    const firstOfMonth = (await dayKey(page, 0)).slice(0, 8) + '01';
    const first = picker.locator(`[data-date="${firstOfMonth}"]`);
    await expect(first).toHaveCount(1);
    if (firstOfMonth !== await dayKey(page, 0)) await expect(first).toBeDisabled();
  });

  test('Date picker: type any time', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    const field = picker.getByLabel('Time', { exact: true });
    await field.fill('10:45');
    await expect(picker.locator('.snooze-picker-summary')).toContainText('10:45');
    // Arrow keys in the field edit text rather than moving the day
    await field.press('ArrowLeft');
    await field.press('Enter');
    await expect(picker).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBe(await wakeAt(page, 1, 10.75));
  });

  test('Date picker: quick times fill the time field', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    await picker.getByRole('button', { name: '6 PM' }).click();
    await expect(picker.getByLabel('Time', { exact: true })).toHaveValue(/^6:00\s?PM$/);
    await expect(picker.getByRole('button', { name: '6 PM' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Date picker: an unreadable time disables Snooze', async ({ page }) => {
    const picker = await openCustom(page, 'Task A');
    await picker.getByLabel('Time', { exact: true }).fill('banana');
    await expect(picker.getByRole('button', { name: 'Snooze', exact: true })).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(picker).toBeVisible();
    expect((await stored(page, 'Task A')).snoozedUntil).toBeNull();
  });

  test('Date picker closes on Escape without snoozing', async ({ page }) => {
    await openCustom(page, 'Task A');
    await page.keyboard.press('Escape');
    await expect(page.locator('.snooze-picker')).toHaveCount(0);
    expect((await stored(page, 'Task A')).snoozedUntil).toBeNull();
  });

  test('marking a snoozed item done also unsnoozes it', async ({ page }) => {
    await snooze(page, 'Task A', /^2 weeks/);
    await page.locator('#snoozedViewBtn').click();
    await completeTodo(page, 'Task A');
    await expect(page.locator('.todo-item')).toHaveCount(0);

    const item = await stored(page, 'Task A');
    const now = await page.evaluate(() => window.getVirtualNow());
    expect(item.completed).toBe(true);
    expect(item.snoozedUntil).toBeLessThanOrEqual(now);
    expect(item.snoozeCount).toBe(1);

    // Marking it not done later doesn't re-snooze it
    await page.locator('#doneViewBtn').click();
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Mark not done' }).click();
    await page.locator('#activeViewBtn').click();
    expect(await getTodoTexts(page)).toEqual(['Task A', 'Task B']);
  });

  test('marking a snoozed item done yesterday also unsnoozes it', async ({ page }) => {
    await snooze(page, 'Task A', /^2 weeks/);
    await page.locator('#snoozedViewBtn').click();
    const menu = await openMenu(page, 'Task A');
    await menu.getByRole('menuitem', { name: 'Mark done yesterday' }).click();
    await expect(page.locator('.todo-item')).toHaveCount(0);

    const item = await stored(page, 'Task A');
    const now = await page.evaluate(() => window.getVirtualNow());
    expect(item.completed).toBe(true);
    expect(item.snoozedUntil).toBeLessThanOrEqual(now);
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

  test('swipe tray on a snoozed item unsnoozes it', async ({ page }) => {
    await setupPage(page);
    await addTodo(page, 'Task A');
    await page.locator('.todo-item .swipe-btn-snooze').dispatchEvent('click');
    await page.locator('.context-menu .context-submenu').getByRole('menuitem', { name: /^Tomorrow/ }).click();
    await page.locator('#snoozedViewBtn').click();
    const btn = page.locator('.todo-item .swipe-btn-unsnooze');
    await expect(btn).toHaveCount(1);
    await expect(page.locator('.todo-item .swipe-btn-snooze')).toHaveCount(0);
    await btn.dispatchEvent('click');
    await expect(page.locator('.todo-item')).toHaveCount(0);
  });
});
