import { test, expect } from '@playwright/test';
import { setupPage, addTodo, getStoredTodos, getTodoByText, completeTodo, createSection, CMD } from './helpers';

test.describe('Item context menu', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await addTodo(page, 'Menu task');
  });

  test('menu button opens menu with all actions', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.hover();
    await todo.locator('.menu-btn').click();
    const menu = page.locator('.context-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('button')).toHaveText([
      'Mark important', 'Mark done', 'Mark done yesterday', 'Archive', 'Snooze', 'Delete',
    ]);
    await expect(menu.getByText('Archive')).toBeDisabled();
  });

  test('old ! and × buttons are replaced by the menu button', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await expect(todo.locator('.actions .important-btn')).toHaveCount(0);
    await expect(todo.locator('.actions button')).toHaveCount(1);
  });

  test('right-click opens the menu', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await expect(page.locator('.context-menu')).toBeVisible();
  });

  test('mark important toggles and relabels', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Mark important').click();
    await expect(page.locator('.context-menu')).toHaveCount(0);
    expect((await getStoredTodos(page))[0].important).toBe(true);
    await todo.locator('.text').click({ button: 'right' });
    await expect(page.locator('.context-menu button').first()).toHaveText('Mark not important');
  });

  test('mark done toggles and relabels', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Mark done', { exact: true }).click();
    expect((await getStoredTodos(page))[0].completed).toBe(true);
    await todo.locator('.text').click({ button: 'right' });
    await expect(page.locator('.context-menu button').nth(1)).toHaveText('Mark not done');
  });

  test('archive is enabled for done items and keeps them done', async ({ page }) => {
    await completeTodo(page, 'Menu task');
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Archive').click();
    const stored = (await getStoredTodos(page))[0];
    expect(stored.archived).toBe(true);
    expect(stored.completed).toBe(true);
    await expect(page.locator('.todo-item')).toHaveCount(0);
    await page.locator('#doneViewBtn').click();
    await expect(page.locator('.todo-item')).toHaveCount(1);
  });

  test('delete removes the item', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Delete').click();
    expect(await getStoredTodos(page)).toHaveLength(0);
  });

  test('Escape and outside click close the menu', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.keyboard.press('Escape');
    await expect(page.locator('.context-menu')).toHaveCount(0);
    await todo.locator('.text').click({ button: 'right' });
    await page.mouse.click(5, 5);
    await expect(page.locator('.context-menu')).toHaveCount(0);
  });

  test('done view menu hides important, offers not-done', async ({ page }) => {
    await completeTodo(page, 'Menu task');
    await page.locator('#doneViewBtn').click();
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await expect(page.locator('.context-menu button')).toHaveText(['Mark not done', 'Archive', 'Delete']);
  });

  test('mark done yesterday completes the item at 6pm the previous day', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Mark done yesterday').click();
    const stored = (await getStoredTodos(page))[0];
    expect(stored.completed).toBe(true);
    const expected = await page.evaluate(() => {
      const w = window as unknown as { getVirtualNow?: () => number };
      const d = new Date(w.getVirtualNow ? w.getVirtualNow() : Date.now());
      d.setDate(d.getDate() - 1);
      d.setHours(18, 0, 0, 0);
      return d.getTime();
    });
    expect(stored.completedAt).toBe(expected);

    await page.locator('#doneViewBtn').click();
    await expect(page.locator('.day-header')).toHaveText(['Yesterday']);
    const sixPm = await page.evaluate(() =>
      new Date(2000, 0, 1, 18, 0).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    await expect(page.locator('.todo-item .date')).toHaveText(sixPm);
  });

  test('mark done yesterday is not offered for done items', async ({ page }) => {
    await completeTodo(page, 'Menu task');
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await expect(page.locator('.context-menu').getByText('Mark done yesterday')).toHaveCount(0);
  });

  test('undo reverts mark done yesterday', async ({ page }) => {
    const todo = await getTodoByText(page, 'Menu task');
    await todo.locator('.text').click({ button: 'right' });
    await page.locator('.context-menu').getByText('Mark done yesterday').click();
    expect((await getStoredTodos(page))[0].completed).toBe(true);
    await page.keyboard.press(`${CMD}+z`);
    await expect(page.locator('.todo-item.completed')).toHaveCount(0);
    const stored = (await getStoredTodos(page))[0];
    expect(stored.completed).toBe(false);
    expect(stored.completedAt).toBeUndefined();
  });
});

test.describe('Section context menu', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await createSection(page, 'My section');
  });

  test('menu button replaces the × button', async ({ page }) => {
    const section = page.locator('.section-header');
    await expect(section.locator('.actions button')).toHaveCount(1);
    await expect(section.locator('.actions .menu-btn')).toHaveCount(1);
  });

  test('right-click opens the menu', async ({ page }) => {
    await page.locator('.section-header .text').click({ button: 'right' });
    await expect(page.locator('.context-menu')).toBeVisible();
  });
});
