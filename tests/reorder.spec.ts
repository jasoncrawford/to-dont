import { test, expect } from '@playwright/test';
import {
  setupPage,
  addTodo,
  getTodoTexts,
  getSectionTexts,
  getTodoByText,
  getStoredTodos,
  createSection,
  completeTodo,
} from './helpers';

test.describe('Reordering', () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
  });

  test.describe('Drag and Drop - Basic', () => {
    test('should reorder todos via drag and drop', async ({ page }) => {
      await addTodo(page, 'First');
      await addTodo(page, 'Second');
      await addTodo(page, 'Third');

      // Get the first item's drag handle
      const firstTodo = await getTodoByText(page, 'First');
      const dragHandle = firstTodo.locator('.drag-handle');

      // Get positions
      const handleBox = await dragHandle.boundingBox();
      const thirdTodo = await getTodoByText(page, 'Third');
      const thirdBox = await thirdTodo.boundingBox();

      if (!handleBox || !thirdBox) {
        throw new Error('Could not get element positions');
      }

      // Drag first item to after third
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(thirdBox.x + thirdBox.width / 2, thirdBox.y + thirdBox.height + 5, { steps: 10 });
      await page.mouse.up();

      const texts = await getTodoTexts(page);
      expect(texts).toEqual(['Second', 'Third', 'First']);
    });

    test('should show drag clone while dragging', async ({ page }) => {
      await addTodo(page, 'Draggable');

      const todo = await getTodoByText(page, 'Draggable');
      const dragHandle = todo.locator('.drag-handle');

      const handleBox = await dragHandle.boundingBox();
      if (!handleBox) throw new Error('Could not get handle position');

      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(handleBox.x + 50, handleBox.y + 100);

      // Check that drag clone exists
      const clone = page.locator('.drag-clone, .drag-clone-container');
      await expect(clone).toBeVisible();

      await page.mouse.up();
    });

    test('should show placeholder while dragging', async ({ page }) => {
      await addTodo(page, 'First');
      await addTodo(page, 'Second');

      // Get the original todo element (in #todoList, not the clone)
      const firstTodo = page.locator('#todoList .todo-item:has(.text:text("First"))');
      const dragHandle = firstTodo.locator('.drag-handle');

      const handleBox = await dragHandle.boundingBox();
      if (!handleBox) throw new Error('Could not get handle position');

      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(handleBox.x, handleBox.y + 100);

      // Original should have placeholder class
      await expect(firstTodo).toHaveClass(/placeholder/);

      await page.mouse.up();
    });
  });

  test.describe('Drag and Drop - Sub-items', () => {
    async function seed(page: import('@playwright/test').Page, items: Array<{ id: string; text: string; position: string; indented?: boolean }>) {
      const now = Date.now();
      await page.evaluate(({ items, now }) => {
        const events = items.map(it => ({
          id: crypto.randomUUID(), itemId: it.id, type: 'item_created', field: null,
          value: { text: it.text, position: it.position, parentId: null, indented: !!it.indented },
          timestamp: now, clientId: 'test', seq: 0,
        }));
        localStorage.setItem('decay-events', JSON.stringify(events));
        localStorage.removeItem('decay-todos');
        localStorage.setItem('decay-todos-view-mode', 'active');
      }, { items, now });
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await expect(page.locator('#todoList .todo-item')).toHaveCount(items.length);
    }

    async function drag(page: import('@playwright/test').Page, fromText: string, toY: (box: { y: number; height: number }) => number, toText: string) {
      const from = page.locator(`#todoList .todo-item:has(.text:text-is("${fromText}"))`);
      const handle = await from.locator('.drag-handle').boundingBox();
      const target = await page.locator(`#todoList .todo-item:has(.text:text-is("${toText}"))`).boundingBox();
      if (!handle || !target) throw new Error('Could not get positions');
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2, toY(target), { steps: 10 });
      await page.mouse.up();
    }

    async function storedOrder(page: import('@playwright/test').Page) {
      const stored = await getStoredTodos(page);
      return stored.filter((t: { archived?: boolean }) => !t.archived)
        .map((t: { text: string; indented?: boolean }) => (t.indented ? '  ' : '') + t.text);
    }

    test('dragging a parent down brings its sub-items along', async ({ page }) => {
      await seed(page, [
        { id: 'p', text: 'Parent', position: 'c' },
        { id: 'c1', text: 'Child 1', position: 'd', indented: true },
        { id: 'c2', text: 'Child 2', position: 'e', indented: true },
        { id: 'o', text: 'Other', position: 'f' },
      ]);

      await drag(page, 'Parent', b => b.y + b.height + 5, 'Other');

      await expect(async () => {
        expect(await storedOrder(page)).toEqual(['Other', 'Parent', '  Child 1', '  Child 2']);
      }).toPass({ timeout: 5000 });
      expect(await getTodoTexts(page)).toEqual(['Other', 'Parent', 'Child 1', 'Child 2']);
    });

    test('dragging a parent up brings its sub-items along', async ({ page }) => {
      await seed(page, [
        { id: 'o', text: 'Other', position: 'c' },
        { id: 'p', text: 'Parent', position: 'd' },
        { id: 'c1', text: 'Child 1', position: 'e', indented: true },
        { id: 'c2', text: 'Child 2', position: 'f', indented: true },
      ]);

      await drag(page, 'Parent', b => b.y + 2, 'Other');

      await expect(async () => {
        expect(await storedOrder(page)).toEqual(['Parent', '  Child 1', '  Child 2', 'Other']);
      }).toPass({ timeout: 5000 });
    });

    test('a block cannot be dropped in the middle of another block', async ({ page }) => {
      await seed(page, [
        { id: 'p', text: 'Parent', position: 'c' },
        { id: 'c1', text: 'Child 1', position: 'd', indented: true },
        { id: 'q', text: 'Other', position: 'e' },
        { id: 'q1', text: 'Other child 1', position: 'f', indented: true },
        { id: 'q2', text: 'Other child 2', position: 'g', indented: true },
      ]);

      // Drop just above "Other child 2" — the block should land after Other's whole block
      await drag(page, 'Parent', b => b.y + 2, 'Other child 2');

      await expect(async () => {
        expect(await storedOrder(page)).toEqual(['Other', '  Other child 1', '  Other child 2', 'Parent', '  Child 1']);
      }).toPass({ timeout: 5000 });
    });

    test('dragging a sub-item moves only that sub-item', async ({ page }) => {
      await seed(page, [
        { id: 'p', text: 'Parent', position: 'c' },
        { id: 'c1', text: 'Child 1', position: 'd', indented: true },
        { id: 'c2', text: 'Child 2', position: 'e', indented: true },
        { id: 'o', text: 'Other', position: 'f' },
      ]);

      await drag(page, 'Child 1', b => b.y + b.height - 2, 'Child 2');

      await expect(async () => {
        expect(await storedOrder(page)).toEqual(['Parent', '  Child 2', '  Child 1', 'Other']);
      }).toPass({ timeout: 5000 });
    });
  });

  test.describe('Drag and Drop - Sections', () => {
    test('should drag section with its children', async ({ page }) => {
      // Set up two root-level sections with children via events (tree structure)
      const now = Date.now();
      await page.evaluate((now: number) => {
        const events = [
          { id: crypto.randomUUID(), itemId: 'sec-a', type: 'item_created', field: null,
            value: { text: 'Section A', position: 'f', type: 'section', level: 1, parentId: null }, timestamp: now, clientId: 'test', seq: 0 },
          { id: crypto.randomUUID(), itemId: 'task-a1', type: 'item_created', field: null,
            value: { text: 'Task A1', position: 'f', parentId: 'sec-a' }, timestamp: now, clientId: 'test', seq: 0 },
          { id: crypto.randomUUID(), itemId: 'task-a2', type: 'item_created', field: null,
            value: { text: 'Task A2', position: 'n', parentId: 'sec-a' }, timestamp: now, clientId: 'test', seq: 0 },
          { id: crypto.randomUUID(), itemId: 'sec-b', type: 'item_created', field: null,
            value: { text: 'Section B', position: 'n', type: 'section', level: 1, parentId: null }, timestamp: now, clientId: 'test', seq: 0 },
          { id: crypto.randomUUID(), itemId: 'task-b1', type: 'item_created', field: null,
            value: { text: 'Task B1', position: 'f', parentId: 'sec-b' }, timestamp: now, clientId: 'test', seq: 0 },
        ];
        localStorage.setItem('decay-events', JSON.stringify(events));
        localStorage.removeItem('decay-todos');
        localStorage.setItem('decay-todos-view-mode', 'active');
      }, now);
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await page.waitForSelector('.section-header');

      // Drag Section A to after Task B1
      const sectionA = page.locator('.section-header').first();
      const dragHandle = sectionA.locator('.drag-handle');
      const handleBox = await dragHandle.boundingBox();

      const taskB1 = await getTodoByText(page, 'Task B1');
      const taskB1Box = await taskB1.boundingBox();

      if (!handleBox || !taskB1Box) throw new Error('Could not get positions');

      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(taskB1Box.x + taskB1Box.width / 2, taskB1Box.y + taskB1Box.height + 10, { steps: 10 });
      await page.mouse.up();

      // Wait for reorder to be reflected in DOM
      await expect(page.locator('.section-header .text, .todo-item .text').first()).toHaveText('Section B');

      // Verify localStorage order
      await expect(async () => {
        const stored = await getStoredTodos(page);
        expect(stored[0].text).toBe('Section B');
        expect(stored[1].text).toBe('Task B1');
        expect(stored[2].text).toBe('Section A');
        expect(stored[3].text).toBe('Task A1');
        expect(stored[4].text).toBe('Task A2');
      }).toPass({ timeout: 5000 });
    });
  });

  test.describe('Drag Handle Visibility', () => {
    test('should show drag handles in Active view', async ({ page }) => {
      await addTodo(page, 'Task');

      const todo = await getTodoByText(page, 'Task');
      await todo.hover();

      const dragHandle = todo.locator('.drag-handle');
      await expect(dragHandle).toBeVisible();
    });

    test('should hide drag handles in Done view', async ({ page }) => {
      await addTodo(page, 'Task');
      await completeTodo(page, 'Task');

      // Switch to Done view
      await page.locator('#doneViewBtn').click();

      const dragHandle = page.locator('.todo-item .drag-handle').first();
      await expect(dragHandle).not.toBeVisible();
    });
  });

  test.describe('Insert Position Accuracy', () => {
    test('should insert at correct position when dragging between items', async ({ page }) => {
      await addTodo(page, 'First');
      await addTodo(page, 'Second');
      await addTodo(page, 'Third');
      await addTodo(page, 'Fourth');

      // Drag Fourth to between First and Second
      const fourthTodo = await getTodoByText(page, 'Fourth');
      const dragHandle = fourthTodo.locator('.drag-handle');
      const handleBox = await dragHandle.boundingBox();

      const secondTodo = await getTodoByText(page, 'Second');
      const secondBox = await secondTodo.boundingBox();

      if (!handleBox || !secondBox) throw new Error('Could not get positions');

      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      // Drop just above Second (between First and Second)
      await page.mouse.move(secondBox.x + secondBox.width / 2, secondBox.y - 5, { steps: 10 });
      await page.mouse.up();

      await expect(page.locator('.todo-item .text').first()).toHaveText('First');
      await expect(page.locator('.todo-item .text').nth(1)).toHaveText('Fourth');
      await expect(page.locator('.todo-item .text').nth(2)).toHaveText('Second');
      await expect(page.locator('.todo-item .text').nth(3)).toHaveText('Third');
    });

    test('should insert at top when dragging above first item', async ({ page }) => {
      await addTodo(page, 'First');
      await addTodo(page, 'Second');
      await addTodo(page, 'Third');

      // Drag Third to top
      const thirdTodo = await getTodoByText(page, 'Third');
      const dragHandle = thirdTodo.locator('.drag-handle');
      const handleBox = await dragHandle.boundingBox();

      const firstTodo = await getTodoByText(page, 'First');
      const firstBox = await firstTodo.boundingBox();

      if (!handleBox || !firstBox) throw new Error('Could not get positions');

      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y - 20, { steps: 10 });
      await page.mouse.up();

      const texts = await getTodoTexts(page);
      expect(texts).toEqual(['Third', 'First', 'Second']);
    });
  });
});
