import { test, expect, type Locator } from '@playwright/test';
import {
  setupPage,
  addTodo,
  getTodoByText,
  completeTodo,
  toggleImportant,
  createSection,
} from './helpers';

// Computed text color as [r, g, b]. Some elements transition their color,
// so callers retry the read with toPass() until it settles.
async function textRgb(locator: Locator): Promise<number[]> {
  const color = await locator.evaluate((el) => getComputedStyle(el).color);
  const match = color.match(/rgb\((\d+), (\d+), (\d+)\)/);
  expect(match).toBeTruthy();
  return match!.slice(1).map(Number);
}

test.describe('Dark Mode', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test('respects prefers-color-scheme: dark', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });

    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(18, 18, 18)'); // #121212
  });

  test('uses light mode by default', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });

    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(255, 255, 255)'); // white
  });

  test('text is light-colored in dark mode', async ({ page }) => {
    await addTodo(page, 'Dark mode todo');
    await page.emulateMedia({ colorScheme: 'dark' });

    // Text should be light (R, G, B all above 180)
    await expect(async () => {
      const [r, g, b] = await textRgb(page.locator('.todo-item .text').first());
      expect(r).toBeGreaterThan(180);
      expect(g).toBeGreaterThan(180);
      expect(b).toBeGreaterThan(180);
    }).toPass();
  });

  test('important items use readable red in dark mode', async ({ page }) => {
    await addTodo(page, 'Urgent task');
    await toggleImportant(page, 'Urgent task');
    await page.emulateMedia({ colorScheme: 'dark' });

    const todoItem = await getTodoByText(page, 'Urgent task');
    // Should be a bright red — R channel high, G and B lower
    await expect(async () => {
      const [r, g, b] = await textRgb(todoItem.locator('.text'));
      expect(r).toBeGreaterThan(200); // Bright red
      expect(g).toBeLessThan(120);
      expect(b).toBeLessThan(120);
    }).toPass();
  });

  test('section headers are readable in dark mode', async ({ page }) => {
    await createSection(page, 'My Section');
    await page.emulateMedia({ colorScheme: 'dark' });

    // Section text should be light enough to read
    await expect(async () => {
      const [r, g, b] = await textRgb(page.locator('.section-header .text').first());
      expect(r).toBeGreaterThan(150);
      expect(g).toBeGreaterThan(150);
      expect(b).toBeGreaterThan(150);
    }).toPass();
  });

  test('view tabs are readable in dark mode', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });

    // Active tab text should be light (tabs transition their color)
    await expect(async () => {
      const [r, g, b] = await textRgb(page.locator('.view-tab.active'));
      expect(r).toBeGreaterThan(180);
      expect(g).toBeGreaterThan(180);
      expect(b).toBeGreaterThan(180);
    }).toPass();
  });

  test('completed items are styled correctly in dark mode', async ({ page }) => {
    await addTodo(page, 'Done task');
    await completeTodo(page, 'Done task');
    await page.emulateMedia({ colorScheme: 'dark' });

    const todoItem = await getTodoByText(page, 'Done task');
    // Completed text should still be visible (not black-on-dark):
    // at least medium brightness
    await expect(async () => {
      const [r, g, b] = await textRgb(todoItem.locator('.text'));
      expect(r).toBeGreaterThan(100);
      expect(g).toBeGreaterThan(100);
      expect(b).toBeGreaterThan(100);
    }).toPass();
  });
});
