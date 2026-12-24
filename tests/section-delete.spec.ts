import { test, expect, Page } from '@playwright/test';
import { setupPage, clickMenuItem, getStoredTodos, addTodo, createSection, CMD } from './helpers';

type Seed = { id: string; text: string; position: string; parentId?: string | null; level?: 1 | 2; archived?: boolean };

/** Seed items via events. Items with `level` are sections. */
async function seed(page: Page, items: Seed[]) {
  await page.evaluate((items: Seed[]) => {
    const now = Date.now();
    const events = items.map(it => ({
      id: crypto.randomUUID(), itemId: it.id, type: 'item_created', field: null,
      value: {
        text: it.text, position: it.position, parentId: it.parentId ?? null,
        ...(it.level ? { type: 'section', level: it.level } : {}),
        ...(it.archived ? { completed: true, completedAt: now, archived: true, archivedAt: now } : {}),
      },
      timestamp: now, clientId: 'test', seq: 0,
    }));
    localStorage.setItem('decay-events', JSON.stringify(events));
    localStorage.removeItem('decay-todos');
    localStorage.setItem('decay-todos-view-mode', 'active');
  }, items);
  await page.reload();
  await page.waitForSelector('.section-header');
}

/** Visible rows in order: sections as "# Text" (L1) / "## Text" (L2), todos as plain text. */
async function rows(page: Page): Promise<string[]> {
  return page.locator('.section-header, .todo-item').evaluateAll(els => els.map(el => {
    const text = el.querySelector('.text')?.textContent || '';
    if (el.classList.contains('level-1')) return `# ${text}`;
    if (el.classList.contains('section-header')) return `## ${text}`;
    return text;
  }));
}

/** Snapshot of stored state relevant to structure (id, parentId, position, type). */
async function structure(page: Page) {
  const todos = await getStoredTodos(page);
  return todos.map((t: Record<string, unknown>) => ({
    id: t.id, parentId: t.parentId ?? null, position: t.position, type: t.type ?? null, level: t.level ?? null,
  }));
}

function section(page: Page, text: string) {
  return page.locator(`.section-header:has(.text:text-is("${text}"))`);
}

// Child positions deliberately overlap the top-level positions of the sections,
// so naive reparenting would interleave them.
const THREE_L2_SECTIONS: Seed[] = [
  { id: 'top', text: 'Top', position: 'a' },
  { id: 'sec-a', text: 'Section A', position: 'c', level: 2 },
  { id: 'a1', text: 'A1', position: 'n', parentId: 'sec-a' },
  { id: 'sec-b', text: 'Section B', position: 'f', level: 2 },
  { id: 'b1', text: 'B1', position: 'b', parentId: 'sec-b' },
  { id: 'b2', text: 'B2', position: 'x', parentId: 'sec-b' },
  { id: 'sec-c', text: 'Section C', position: 'v', level: 2 },
  { id: 'c1', text: 'C1', position: 'n', parentId: 'sec-c' },
];

const NESTED: Seed[] = [
  { id: 'l1-x', text: 'Big X', position: 'c', level: 1 },
  { id: 'x1', text: 'X1', position: 'n', parentId: 'l1-x' },
  { id: 'l1-y', text: 'Big Y', position: 'f', level: 1 },
  { id: 'y1', text: 'Y1', position: 'b', parentId: 'l1-y' },
  { id: 'l2-y', text: 'Small Y', position: 'n', level: 2, parentId: 'l1-y' },
  { id: 'y2', text: 'Y2', position: 'a', parentId: 'l2-y' },
  { id: 'y3', text: 'Y3', position: 'z', parentId: 'l2-y' },
  { id: 'l1-z', text: 'Big Z', position: 'v', level: 1 },
  { id: 'z1', text: 'Z1', position: 'n', parentId: 'l1-z' },
];

test.describe('Deleting section headers', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test('section menu offers Delete header and Delete entire section', async ({ page }) => {
    await seed(page, THREE_L2_SECTIONS);
    const sec = section(page, 'Section B');
    await sec.hover();
    await sec.locator('.menu-btn').click();
    await expect(page.locator('.context-menu button')).toHaveText(['Delete header', 'Delete entire section']);
  });

  test('Delete header keeps items in place and merges into the previous section', async ({ page }) => {
    await seed(page, THREE_L2_SECTIONS);
    await clickMenuItem(section(page, 'Section B'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual([
      'Top', '## Section A', 'A1', 'B1', 'B2', '## Section C', 'C1',
    ]);
    const todos = await getStoredTodos(page);
    const parentOf = (id: string) => todos.find((t: { id: string }) => t.id === id).parentId;
    expect(parentOf('b1')).toBe('sec-a');
    expect(parentOf('b2')).toBe('sec-a');
  });

  test('Delete header on the first section moves its items to top level in place', async ({ page }) => {
    await seed(page, THREE_L2_SECTIONS);
    await clickMenuItem(section(page, 'Section A'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual([
      'Top', 'A1', '## Section B', 'B1', 'B2', '## Section C', 'C1',
    ]);
  });

  test('Delete header on a level-1 section keeps nested items and subsections in order', async ({ page }) => {
    await seed(page, NESTED);
    await clickMenuItem(section(page, 'Big Y'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual([
      '# Big X', 'X1', 'Y1', '## Small Y', 'Y2', 'Y3', '# Big Z', 'Z1',
    ]);
  });

  test('Delete header on a level-2 section nested in a level-1 moves its items into the level-1 in place', async ({ page }) => {
    await seed(page, NESTED);
    await clickMenuItem(section(page, 'Small Y'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual([
      '# Big X', 'X1', '# Big Y', 'Y1', 'Y2', 'Y3', '# Big Z', 'Z1',
    ]);
    const todos = await getStoredTodos(page);
    const parentOf = (id: string) => todos.find((t: { id: string }) => t.id === id).parentId;
    expect(parentOf('y2')).toBe('l1-y');
    expect(parentOf('y3')).toBe('l1-y');
  });

  test('Delete header on sections created through the UI keeps items in order', async ({ page }) => {
    await createSection(page, 'Work');
    await addTodo(page, 'Task A');
    await addTodo(page, 'Task B');
    await createSection(page, 'Home');
    await addTodo(page, 'Task C');
    await expect.poll(() => rows(page)).toEqual(['## Work', 'Task A', 'Task B', '## Home', 'Task C']);
    await clickMenuItem(section(page, 'Home'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual(['## Work', 'Task A', 'Task B', 'Task C']);
    await clickMenuItem(section(page, 'Work'), 'Delete header');
    await expect.poll(() => rows(page)).toEqual(['Task A', 'Task B', 'Task C']);
  });

  test('Undo restores state exactly after Delete header', async ({ page }) => {
    await seed(page, NESTED);
    const before = await structure(page);
    const beforeRows = await rows(page);
    await clickMenuItem(section(page, 'Big Y'), 'Delete header');
    await expect(page.locator('.section-header')).toHaveCount(3);
    await page.keyboard.press(`${CMD}+z`);
    await expect.poll(() => rows(page)).toEqual(beforeRows);
    expect(await structure(page)).toEqual(before);
  });

  test('Delete entire section removes a level-2 section and its items only', async ({ page }) => {
    await seed(page, THREE_L2_SECTIONS);
    await clickMenuItem(section(page, 'Section B'), 'Delete entire section');
    await expect.poll(() => rows(page)).toEqual([
      'Top', '## Section A', 'A1', '## Section C', 'C1',
    ]);
    const ids = (await getStoredTodos(page)).map((t: { id: string }) => t.id);
    expect(ids).not.toContain('b1');
    expect(ids).not.toContain('b2');
  });

  test('Delete entire section removes a level-1 section recursively', async ({ page }) => {
    await seed(page, NESTED);
    await clickMenuItem(section(page, 'Big Y'), 'Delete entire section');
    await expect.poll(() => rows(page)).toEqual(['# Big X', 'X1', '# Big Z', 'Z1']);
    const ids = (await getStoredTodos(page)).map((t: { id: string }) => t.id);
    for (const id of ['l1-y', 'y1', 'l2-y', 'y2', 'y3']) expect(ids).not.toContain(id);
  });

  test('Undo restores state exactly after Delete entire section', async ({ page }) => {
    await seed(page, NESTED);
    const before = await structure(page);
    const beforeRows = await rows(page);
    await clickMenuItem(section(page, 'Big Y'), 'Delete entire section');
    await expect(page.locator('.section-header')).toHaveCount(2);
    await page.keyboard.press(`${CMD}+z`);
    await expect.poll(() => rows(page)).toEqual(beforeRows);
    expect(await structure(page)).toEqual(before);
  });

  test('Delete entire section keeps archived items that were in it', async ({ page }) => {
    await seed(page, [
      ...NESTED,
      { id: 'y-old', text: 'Y archived', position: 'c', parentId: 'l1-y', archived: true },
      { id: 'y2-old', text: 'Small Y archived', position: 'm', parentId: 'l2-y', archived: true },
    ]);
    await clickMenuItem(section(page, 'Big Y'), 'Delete entire section');
    await expect.poll(() => rows(page)).toEqual(['# Big X', 'X1', '# Big Z', 'Z1']);
    const ids = (await getStoredTodos(page)).map((t: { id: string }) => t.id);
    expect(ids).toContain('y-old');
    expect(ids).toContain('y2-old');
    await page.locator('#doneViewBtn').click();
    await expect(page.locator('.todo-item .text')).toHaveText(['Y archived', 'Small Y archived'], { useInnerText: true });
  });
});
