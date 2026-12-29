import { test, expect, chromium, Browser, Page } from '@playwright/test';
import { CMD, clickMenuItem } from './helpers';
import { testServerUrl } from './test-ports';
import { clearUserEvents, ensureRunUser, fetchAsUser, RunUser } from './sync-test-users';
import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../lib/client-version';

/**
 * End-to-end sync test - verifies data syncs to database.
 * Playwright starts its own vercel dev for the API, and a Vite dev server that
 * serves the app and proxies /api to it, mirroring
 * `npm run dev` + `npm run dev:api` (see playwright.config.ts). The app is not
 * loaded from vercel dev, which would apply the production CSP from vercel.json.
 *
 * Run with: npx playwright test --project=sync-e2e --headed
 */

const APP_URL = testServerUrl('syncUi');
const API_URL = testServerUrl('api');
const SUPABASE_URL = process.env.SUPABASE_URL || 'http://127.0.0.1:54421';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';

// This run's own test user (tests/sync-test-users.ts): concurrent runs share
// local Supabase, so each run only reads and clears its own users' events.
// Set in each describe's beforeAll.
let user: RunUser;

/**
 * Wait for specific console messages to appear on a page.
 * Attach BEFORE triggering the action that produces the messages (e.g. reload).
 * Rejects with an error (not a silent resolve) so real failures surface.
 */
function waitForConsoleMessages(page: Page, messages: string[], timeout: number): Promise<void> {
  const remaining = new Set(messages);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(
      `Timed out waiting for console messages: ${[...remaining].join(', ')}`
    )), timeout);
    const handler = (msg: { text: () => string }) => {
      const text = msg.text();
      for (const m of remaining) {
        if (text.includes(m)) remaining.delete(m);
      }
      if (remaining.size === 0) {
        clearTimeout(timer);
        page.off('console', handler);
        resolve();
      }
    };
    page.on('console', handler);
  });
}

// Helpers to call the API directly, as the test user
async function apiGet(endpoint: string) {
  const response = await fetchAsUser(user, `${API_URL}${endpoint}`);
  if (!response.ok) throw new Error(`API ${endpoint} failed: ${response.status}`);
  return response.json();
}

async function apiPost(endpoint: string, body: Record<string, unknown>) {
  const response = await fetchAsUser(user, `${API_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`API POST ${endpoint} failed: ${response.status}`);
  return response.json();
}

/**
 * Poll the database until a condition is met, replacing fixed waitForTimeout.
 * Returns the items array when condition passes.
 */
async function waitForDbCondition(
  condition: (items: any[]) => boolean,
  description: string,
  { interval = 300, timeout = 20000 } = {}
): Promise<any[]> {
  const start = Date.now();
  let lastItems: any[] = [];
  while (Date.now() - start < timeout) {
    lastItems = await apiGet('/api/state');
    if (condition(lastItems)) return lastItems;
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error(
    `waitForDbCondition timed out after ${timeout}ms waiting for: ${description}\n` +
    `Database state (${lastItems.length} items): ${JSON.stringify(lastItems.map(i => ({ id: i.id?.substring(0, 8), text: i.text, type: i.type, important: i.important, completed: i.completed, indented: i.indented, level: i.level })), null, 2)}`
  );
}

async function clearDatabase(...users: RunUser[]) {
  for (const u of users) await clearUserEvents(u.id);
  const remaining = await apiGet('/api/state');
  console.log(`Database cleared (${remaining.length} items in event projection)`);
}

/**
 * Sign in the test user on a page via the Supabase client exposed on window.
 */
async function signInOnPage(page: Page, email = user.email, password = user.password): Promise<void> {
  await page.evaluate(async ({ email, password }) => {
    const client = (window as any).getSupabaseClient();
    if (!client) throw new Error('No Supabase client on window');
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw new Error(`Sign in failed: ${error.message}`);
  }, { email, password });
}

test.describe('E2E Sync Diagnostic', () => {
  // Run sync tests serially - they share a database and can't run in parallel
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(90000);

  let browser: Browser;
  let page: Page;

  test.beforeAll(async () => {
    browser = await chromium.launch();
    user = await ensureRunUser('a');
  });

  test.afterAll(async () => {
    await browser?.close();
  });

  test.beforeEach(async () => {
    // Clear database first
    await clearDatabase(user);

    // Create fresh page
    page = await browser.newPage();

    // Capture all console output
    page.on('console', msg => {
      const text = msg.text();
      if (text.includes('[Sync]') || text.includes('Error') || text.includes('error')) {
        console.log(`[Browser Console] ${text}`);
      }
    });

    // Capture network errors
    page.on('requestfailed', request => {
      console.log(`[Network Fail] ${request.method()} ${request.url()}: ${request.failure()?.errorText}`);
    });

    // Clear localStorage and load app
    // Navigate to about:blank first to avoid triggering sync on initial load
    // (prevents ERR_ABORTED when reload cancels in-flight sync requests)
    await page.goto('about:blank');
    await page.goto(APP_URL);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('decay-todos-view-mode', 'active');
    });

    // Reload with clean localStorage, then sign in
    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    // Attach console listener BEFORE sign-in (sign-in triggers sync enable)
    const syncReady = waitForConsoleMessages(page, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(page);
    await page.evaluate(() => window.render());
    await syncReady;
  });

  test.afterEach(async () => {
    await page?.close();
  });

  test('database starts empty after clear', async () => {
    const items = await apiGet('/api/state');
    expect(items.length).toBe(0);
  });

  test('sync auto-enables', async () => {
    const state = await page.evaluate(() => {
      return {
        isConfigured: window.ToDoSync?.isConfigured() || false,
        isEnabled: window.ToDoSync?.isEnabled() || false,
        config: window.ToDoSync?.getConfig() || {},
      };
    });

    console.log('Sync state:', JSON.stringify(state, null, 2));

    expect(state.isConfigured).toBe(true);
    expect(state.isEnabled).toBe(true);
  });

  test('creating an item syncs to database', async () => {
    // Verify sync is enabled
    const syncEnabled = await page.evaluate(() => window.ToDoSync?.isEnabled());
    console.log('Sync enabled:', syncEnabled);
    expect(syncEnabled).toBe(true);

    // Verify database is empty
    const beforeItems = await apiGet('/api/state');
    console.log('Items before:', beforeItems.length);
    expect(beforeItems.length).toBe(0);

    // Find and click the new item input
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();

    // Type a unique test item
    const testText = `E2E Sync Test ${Date.now()}`;
    console.log('Creating item:', testText);
    await input.pressSequentially(testText);
    await input.press('Enter');

    // Wait for item to appear in UI
    await page.waitForSelector(`.todo-item .text:text-is("${testText}")`);
    console.log('Item created in UI');

    // Wait for sync (polling database until item appears)
    console.log('Waiting for item to sync to database...');
    const afterItems = await waitForDbCondition(
      items => items.some(i => i.text === testText),
      `item "${testText}" to appear in database`
    );

    // Check localStorage to see what was saved
    const localData = await page.evaluate(() => {
      const todosRaw = localStorage.getItem('decay-todos');
      const todos = todosRaw ? JSON.parse(todosRaw) : [];
      return {
        todos: todosRaw,
        serverUuids: todos.map((t: { id: string; serverUuid?: string }) => ({ id: t.id, serverUuid: t.serverUuid })),
        synced: localStorage.getItem('decay-todos-synced'),
      };
    });
    console.log('localStorage todos:', localData.todos);
    console.log('serverUuids on items:', JSON.stringify(localData.serverUuids));

    console.log('Items after:', afterItems.length);
    console.log('Database items:', JSON.stringify(afterItems.map((i: { id: string; text: string }) => ({
      id: i.id.substring(0, 8),
      text: i.text
    })), null, 2));

    // Verify item is in database
    const found = afterItems.find((item: { text: string }) => item.text === testText);
    expect(found).toBeTruthy();
    if (found) {
      console.log('✓ Item synced successfully!');
    }
  });

  test('items sync between two browser contexts', async () => {
    // Create context 2
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();

    page2.on('console', msg => {
      const text = msg.text();
      if (text.includes('[Sync]')) {
        console.log(`[Page2 Console] ${text}`);
      }
    });

    try {
      // Load and clear page 2 (about:blank first to avoid sync abort on reload)
      await page2.goto('about:blank');
      await page2.goto(APP_URL);
      await page2.evaluate(() => { localStorage.clear(); localStorage.setItem('decay-todos-view-mode', 'active'); });

      await page2.goto('about:blank');
      await page2.goto(APP_URL);
      await page2.evaluate(() => { localStorage.clear(); localStorage.setItem('decay-todos-view-mode', 'active'); });
      await page2.reload();
      await page2.waitForLoadState('domcontentloaded');

      const page2SyncReady = waitForConsoleMessages(page2, [
        '[Sync] ✓ Enabled',
        '[Sync] Realtime status: SUBSCRIBED',
      ], 30000);

      await signInOnPage(page2);
      await page2.evaluate(() => window.render());
      await page2SyncReady;

      // Create item on page 1
      await page.waitForSelector('.new-item', { state: 'visible' });
      const testText = `Cross-browser Test ${Date.now()}`;
      const input = page.locator('.new-item .text');
      await input.click();
      await input.pressSequentially(testText);
      await input.press('Enter');
      await page.waitForSelector(`.todo-item .text:text-is("${testText}")`);
      console.log('Created item on page 1:', testText);

      // Wait for sync
      const dbItems = await waitForDbCondition(
        items => items.some(i => i.text === testText),
        `item "${testText}" to sync to database`
      );
      console.log('Database has:', dbItems.length, 'items');
      console.log('Item confirmed in database');

      // Refresh page 2 to load from server
      await page2.reload();
      await page2.waitForLoadState('domcontentloaded');

      const page2RefreshSync = waitForConsoleMessages(page2, [
        '[Sync] ✓ Enabled',
      ], 30000);

      await signInOnPage(page2);
      await page2.evaluate(() => window.render());
      await page2RefreshSync;

      // Check page 2 (poll until item appears in UI)
      await expect(async () => {
        const texts = await page2.locator('.todo-item .text').allTextContents();
        expect(texts).toContain(testText);
      }).toPass({ timeout: 10000 });
      const page2Items = await page2.locator('.todo-item .text').allTextContents();
      console.log('Page 2 items:', page2Items);
      console.log('✓ Item synced to page 2!');

    } finally {
      await context2.close();
    }
  });

  test('pausing fading syncs to another browser', async () => {
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();

    try {
      await page2.goto('about:blank');
      await page2.goto(APP_URL);
      await page2.evaluate(() => { localStorage.clear(); localStorage.setItem('decay-todos-view-mode', 'active'); });
      await page2.reload();
      await page2.waitForLoadState('domcontentloaded');

      const page2SyncReady = waitForConsoleMessages(page2, [
        '[Sync] ✓ Enabled',
        '[Sync] Realtime status: SUBSCRIBED',
      ], 30000);
      await signInOnPage(page2);
      await page2.evaluate(() => window.render());
      await page2SyncReady;

      await expect(page2.locator('#pauseFadingBtn')).toHaveText('Pause fading');
      await page.locator('#pauseFadingBtn').click();

      // The server accepts the settings event and pushes it to page 2
      await expect.poll(
        () => page.evaluate(() => (window as any).EventLog.getUnpushedEvents().length),
        { timeout: 20000 },
      ).toBe(0);
      expect(await page.evaluate(() => (window as any).EventLog.getRejectedEvents().length)).toBe(0);
      await expect(page2.locator('#pauseFadingBtn')).toHaveText('Resume fading', { timeout: 20000 });

      // Settings never show up as an item
      expect(await apiGet('/api/state')).toEqual([]);
    } finally {
      await context2.close();
    }
  });

  // Issue #226: a device that was last synced before fading was paused
  // elsewhere must not auto-fade on load using its stale local settings.
  test('a device opening with stale local state does not auto-fade before it syncs', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const text = `Stale device item ${now}`;
    const itemId = crypto.randomUUID();

    // This device goes quiet (as if closed)
    await page.evaluate(() => window.ToDoSync?.disable());

    // It had synced an item that is now 15 days old...
    const created = await apiPost('/api/events', {
      events: [{
        id: crypto.randomUUID(), itemId, type: 'item_created', field: null,
        value: { text, position: 'n', type: 'todo' },
        timestamp: now - 15 * DAY, clientId: 'device-a',
      }],
    });
    const itemEvent = created.events[0];
    // ...and since then, another device paused fading 5 days ago (so the
    // item's unpaused age is 10 days: an up-to-date device keeps it)
    await apiPost('/api/events', {
      events: [{
        id: crypto.randomUUID(), itemId: '00000000-0000-4000-8000-000000000000',
        type: 'field_changed', field: 'fadePauses',
        value: [{ start: now - 5 * DAY, end: null }],
        timestamp: now - 5 * DAY, clientId: 'device-a',
      }],
    });

    // Reopen with the device's local state as of before the pause: it has the
    // item, but not the pause
    await page.addInitScript(({ itemEvent }) => {
      if (sessionStorage.getItem('stale-state-injected')) return;
      sessionStorage.setItem('stale-state-injected', '1');
      localStorage.setItem('decay-events', JSON.stringify([itemEvent]));
      localStorage.setItem('decay-event-cursor', String(itemEvent.seq));
    }, { itemEvent });
    const syncReady = waitForConsoleMessages(page, ['[Sync] ✓ Enabled'], 30000);
    await page.reload();
    await syncReady;

    // Once caught up, the pause is known and the item is still active
    await expect(page.locator('#pauseFadingBtn')).toHaveText('Resume fading', { timeout: 20000 });
    await page.evaluate(() => window.render());
    await expect(page.locator('.todo-item .text', { hasText: text })).toBeVisible();
    const local = await page.evaluate(() => JSON.parse(localStorage.getItem('decay-todos') || '[]'));
    expect(local.find((t: any) => t.id === itemId)?.archived).toBeFalsy();
    const serverItems = await apiGet('/api/state');
    expect(serverItems.find((t: any) => t.id === itemId)?.archived).toBeFalsy();
  });

  // Issue #226: auto-fading waits while the device may have missed remote
  // events (here: offline), and resumes once it has synced.
  test('auto-fade waits while offline and runs once synced', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const text = `Old offline item ${Date.now()}`;
    const itemId = crypto.randomUUID();

    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    // A 15-day-old item reaches the local log while offline
    await page.evaluate(({ itemId, text, ts }) => {
      window.EventLog.appendRemoteEvents([{
        id: crypto.randomUUID(), itemId, type: 'item_created', field: null,
        value: { text, position: 'n', type: 'todo' },
        timestamp: ts, clientId: 'device-a', seq: null,
      }]);
      window.render();
    }, { itemId, text, ts: Date.now() - 15 * DAY });

    await expect(page.locator('.todo-item .text', { hasText: text })).toBeVisible();
    // Deliberate negative wait: give the archive pass (run after each render)
    // time to wrongly archive the item while offline
    await page.waitForTimeout(1000);
    const archivedOffline = await page.evaluate(
      (id) => JSON.parse(localStorage.getItem('decay-todos') || '[]').find((t: any) => t.id === id)?.archived, itemId);
    expect(archivedOffline).toBeFalsy();

    // Back online: once a sync has completed, the item fades as usual
    await page.context().setOffline(false);
    await page.evaluate(() => window.ToDoSync.refresh());
    await expect.poll(() => page.evaluate(
      (id) => JSON.parse(localStorage.getItem('decay-todos') || '[]').find((t: any) => t.id === id)?.archived, itemId),
      { timeout: 20000 }).toBe(true);
  });

  test('marking item important syncs to database', async () => {
    // Create an item
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const testText = `Important Test ${Date.now()}`;
    await input.pressSequentially(testText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${testText}")`);

    // Click elsewhere to blur, then wait for sync
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await waitForDbCondition(
      items => items.some(i => i.text === testText),
      `item "${testText}" to appear in database`
    );

    // Mark as important by clicking the ! button
    const todo = page.locator(`.todo-item:has(.text:text-is("${testText}"))`);
    await clickMenuItem(todo, /^Mark (not )?important$/);

    // Verify it's marked important in UI
    await expect(todo).toHaveClass(/important/);
    console.log('Marked important in UI');

    // Wait for important flag to sync
    const dbItems = await waitForDbCondition(
      items => items.some(i => i.text === testText && i.important === true),
      `item "${testText}" to have important=true in database`
    );
    const dbItem = dbItems.find((i: { text: string }) => i.text === testText);
    expect(dbItem).toBeTruthy();
    expect(dbItem.important).toBe(true);
    console.log('✓ Important flag synced to database');
  });

  test('deleting item syncs to database', async () => {
    // Create an item
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const testText = `Delete Test ${Date.now()}`;
    await input.pressSequentially(testText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${testText}")`);

    // Click elsewhere to blur, then wait for sync
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await waitForDbCondition(
      items => items.some(i => i.text === testText),
      `item "${testText}" to appear in database`
    );
    console.log('Item in database before delete');

    // Delete the item
    const todo = page.locator(`.todo-item:has(.text:text-is("${testText}"))`);
    await clickMenuItem(todo, 'Delete');

    // Wait for it to disappear from UI
    await expect(page.locator(`.todo-item .text:text-is("${testText}")`)).toHaveCount(0);
    console.log('Deleted from UI');

    // Wait for delete to sync
    await waitForDbCondition(
      items => !items.some(i => i.text === testText),
      `item "${testText}" to be deleted from database`
    );
    console.log('✓ Delete synced to database');
  });

  test('reordering items syncs to database', async () => {
    // Log console messages for debugging
    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create first item using new-item input
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const item1Text = `First ${Date.now()}`;
    await input.pressSequentially(item1Text);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${item1Text}")`);

    // Create second item - focus is already on the empty trailing item from Enter above
    const item2Text = `Second ${Date.now()}`;
    await page.keyboard.type(item2Text);
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.waitForSelector(`.todo-item .text:text-is("${item2Text}")`);

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === item1Text) && items.some(i => i.text === item2Text),
      `both items "${item1Text}" and "${item2Text}" to appear in database`
    );

    // Verify order in database: item1 should be before item2
    const item1Before = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2Before = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('Before reorder - positions:', item1Before?.position, item2Before?.position);
    expect(item1Before.position < item2Before.position).toBe(true);

    // Reorder: move item2 up using keyboard
    await page.locator(`.todo-item .text:text-is("${item2Text}")`).click();
    await page.keyboard.press(`${CMD}+Shift+ArrowUp`);

    // Verify UI order changed
    await expect(page.locator('.todo-item .text').first()).toHaveText(item2Text);
    const texts = await page.locator('.todo-item .text').allTextContents();
    console.log('UI order after reorder:', texts);
    expect(texts[0]).toBe(item2Text);

    // Wait for reorder to sync - item2 position should be before item1
    dbItems = await waitForDbCondition(
      items => {
        const i1 = items.find(i => i.text === item1Text);
        const i2 = items.find(i => i.text === item2Text);
        return i1 && i2 && i2.position < i1.position;
      },
      `item "${item2Text}" to have position before "${item1Text}" in database`
    );

    // Check database order: item2 should now be before item1
    const item1After = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2After = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('After reorder - positions:', item1After?.position, item2After?.position);
    expect(item2After.position < item1After.position).toBe(true);
    console.log('✓ Reorder synced to database');
  });

  test('reorder after page refresh syncs to database', async () => {

    // This tests reordering items that were loaded from server (not created fresh)
    // Log console messages for debugging
    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create items
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const item1Text = `RefreshFirst ${Date.now()}`;
    await input.pressSequentially(item1Text);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${item1Text}")`);

    // Create second item - focus is already on the empty trailing item from Enter above
    const item2Text = `RefreshSecond ${Date.now()}`;
    await page.keyboard.type(item2Text);
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.waitForSelector(`.todo-item .text:text-is("${item2Text}")`);

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === item1Text) && items.some(i => i.text === item2Text),
      `both items "${item1Text}" and "${item2Text}" to appear in database`
    );

    // Verify items in database
    const item1Before = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2Before = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('Initial positions:', item1Before?.position, item2Before?.position);
    expect(item1Before).toBeTruthy();
    expect(item2Before).toBeTruthy();

    // REFRESH THE PAGE to simulate loading from server
    console.log('Refreshing page...');

    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    const refreshSyncReady = waitForConsoleMessages(page, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(page);
    await page.evaluate(() => window.render());
    await refreshSyncReady;

    // Wait for items to render
    await page.waitForSelector(`.todo-item .text:text-is("${item1Text}")`);
    await page.waitForSelector(`.todo-item .text:text-is("${item2Text}")`);

    // Verify UI order
    let texts = await page.locator('.todo-item .text').allTextContents();
    console.log('After refresh UI order:', texts);

    // NOW reorder: move item2 up
    await page.locator(`.todo-item .text:text-is("${item2Text}")`).click();
    await page.keyboard.press(`${CMD}+Shift+ArrowUp`);

    // Verify UI order changed
    await expect(page.locator('.todo-item .text').first()).toHaveText(item2Text);
    texts = await page.locator('.todo-item .text').allTextContents();
    console.log('After reorder UI order:', texts);
    expect(texts[0]).toBe(item2Text);

    // Wait for reorder to sync
    dbItems = await waitForDbCondition(
      items => {
        const i1 = items.find(i => i.text === item1Text);
        const i2 = items.find(i => i.text === item2Text);
        return i1 && i2 && i2.position < i1.position;
      },
      `item "${item2Text}" to have position before "${item1Text}" in database`
    );

    // Check database order: item2 should now be before item1
    const item1After = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2After = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('After reorder - positions:', item1After?.position, item2After?.position);
    expect(item2After.position < item1After.position).toBe(true);
    console.log('✓ Reorder after refresh synced to database');
  });

  test('drag-and-drop reorder syncs to database', async () => {


    // Log console messages for debugging
    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create items
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const item1Text = `DragFirst ${Date.now()}`;
    await input.pressSequentially(item1Text);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${item1Text}")`);

    // Create second item - focus is already on the empty trailing item from Enter above
    const item2Text = `DragSecond ${Date.now()}`;
    await page.keyboard.type(item2Text);
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.waitForSelector(`.todo-item .text:text-is("${item2Text}")`);

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === item1Text) && items.some(i => i.text === item2Text),
      `both items "${item1Text}" and "${item2Text}" to appear in database`
    );

    const item1Before = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2Before = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('Before drag - positions:', item1Before?.position, item2Before?.position);

    // Drag item2 above item1
    const item2Handle = page.locator(`.todo-item:has(.text:text-is("${item2Text}")) .drag-handle`);
    const item1 = page.locator(`.todo-item:has(.text:text-is("${item1Text}"))`);
    const item1Box = await item1.boundingBox();

    await item2Handle.hover();
    await page.mouse.down();
    await page.mouse.move(item1Box!.x + item1Box!.width / 2, item1Box!.y);
    await page.mouse.up();

    // Verify UI order changed (auto-retrying)
    await expect(page.locator('.todo-item .text').first()).toHaveText(item2Text);
    const texts = await page.locator('.todo-item .text').allTextContents();
    console.log('After drag UI order:', texts);

    // Wait for reorder to sync
    dbItems = await waitForDbCondition(
      items => {
        const i1 = items.find(i => i.text === item1Text);
        const i2 = items.find(i => i.text === item2Text);
        return i1 && i2 && i2.position < i1.position;
      },
      `item "${item2Text}" to have position before "${item1Text}" in database`
    );

    const item1After = dbItems.find((i: { text: string }) => i.text === item1Text);
    const item2After = dbItems.find((i: { text: string }) => i.text === item2Text);
    console.log('After drag - positions:', item1After?.position, item2After?.position);
    expect(item2After.position < item1After.position).toBe(true);
    console.log('✓ Drag-and-drop reorder synced to database');
  });

  test('reorder in one browser syncs to another browser', async () => {
    // This test reproduces the bug:
    // 1. Browser1 adds items 1, 2, 3
    // 2. Browser2 loads and sees 1, 2, 3
    // 3. Browser2 reorders item 3 above item 2
    // 4. Browser1 should see 1, 3, 2 via realtime (no reload)

    // Create two browser contexts
    const context1 = await browser.newContext();
    const context2 = await browser.newContext();
    const browser1 = await context1.newPage();
    const browser2 = await context2.newPage();

    // Set up console logging
    browser1.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log(`[Browser1] ${msg.text()}`);
      }
    });
    browser2.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log(`[Browser2] ${msg.text()}`);
      }
    });

    // Load app in browser1, sign in, and wait for full sync initialization
    await browser1.goto(APP_URL);
    await browser1.waitForLoadState('domcontentloaded');

    const browser1SyncReady = waitForConsoleMessages(browser1, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser1);
    await browser1.evaluate(() => window.render());
    await browser1SyncReady;
    console.log('Browser1 sync enabled');

    // Add Item 1 via NewItemInput
    await browser1.waitForSelector('.new-item', { state: 'visible' });
    await browser1.locator('.new-item .text').click();
    await browser1.keyboard.type('Item 1');
    await browser1.keyboard.press('Enter');
    await browser1.waitForSelector('.todo-item .text:text-is("Item 1")');

    // Add Item 2 - focus is on trailing empty from NewItemInput Enter
    await browser1.keyboard.type('Item 2');

    // Add Item 3 - Enter creates new empty, type into it
    await browser1.keyboard.press('Enter');
    await expect(browser1.locator('.todo-item .text').nth(2)).toBeFocused();
    await browser1.keyboard.type('Item 3');
    await browser1.locator('body').click({ position: { x: 10, y: 10 } });
    await browser1.waitForSelector('.todo-item .text:text-is("Item 3")');
    console.log('Browser1 added all 3 items');

    // Wait for sync
    await waitForDbCondition(
      items => items.some(i => i.text === 'Item 1') && items.some(i => i.text === 'Item 2') && items.some(i => i.text === 'Item 3'),
      'all 3 items (Item 1, Item 2, Item 3) to appear in database'
    );

    // Browser2 loads, signs in, and should see all items
    await browser2.goto(APP_URL);
    await browser2.waitForLoadState('domcontentloaded');

    const browser2SyncReady = waitForConsoleMessages(browser2, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser2);
    await browser2.evaluate(() => window.render());
    await browser2SyncReady;
    await browser2.waitForSelector('.todo-item .text:text-is("Item 3")', { timeout: 5000 });

    let browser2Texts = await browser2.locator('.todo-item .text').allTextContents();
    console.log('Browser2 initial:', browser2Texts);
    expect(browser2Texts).toEqual(['Item 1', 'Item 2', 'Item 3']);

    // Browser2 reorders: move Item 3 above Item 2
    await browser2.locator('.todo-item .text:text-is("Item 3")').click();
    await browser2.keyboard.press(`${CMD}+Shift+ArrowUp`);

    await expect(browser2.locator('.todo-item .text')).toHaveText(['Item 1', 'Item 3', 'Item 2']);

    // Wait for Browser2's reorder to sync to database
    await waitForDbCondition(
      items => {
        const i2 = items.find(i => i.text === 'Item 2');
        const i3 = items.find(i => i.text === 'Item 3');
        return i2 && i3 && i3.position < i2.position;
      },
      'Item 3 to have position before Item 2 in database'
    );

    // Browser1 should see the new order via realtime update (NO RELOAD)
    await expect(async () => {
      const texts = await browser1.locator('.todo-item .text').allTextContents();
      expect(texts).toEqual(['Item 1', 'Item 3', 'Item 2']);
    }).toPass({ timeout: 10000 });
    const browser1Texts = await browser1.locator('.todo-item .text').allTextContents();
    console.log('Browser1 after realtime sync (no reload):', browser1Texts);
    console.log('✓ Reorder synced between browsers via realtime!');

    // Cleanup
    await context1.close();
    await context2.close();
  });

  // ============================================
  // Section Sync Tests
  // ============================================

  test('creating a section syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create a todo first
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    await input.pressSequentially('Will become section');
    await input.press('Enter');
    // Delete trailing empty item created by NewItemInput's text-editor Enter behavior
    await page.keyboard.press('Backspace');
    await page.waitForSelector('.todo-item .text:text-is("Will become section")');

    // Wait for initial sync
    await waitForDbCondition(
      items => items.some(i => i.text === 'Will become section'),
      'item "Will become section" to appear in database'
    );

    // Clear the text and press Enter to convert to section
    const todoText = page.locator('.todo-item .text').first();
    await todoText.click();
    await todoText.press(`${CMD}+a`);
    await todoText.press('Backspace');
    await expect(todoText).toHaveText('');
    await todoText.press('Enter');

    // Should now be a section
    await expect(page.locator('.section-header')).toHaveCount(1);
    await expect(page.locator('.todo-item')).toHaveCount(0);

    // Wait for section sync
    const dbItems = await waitForDbCondition(
      items => items.some(i => i.type === 'section'),
      'item to become type=section in database'
    );
    console.log('Database items:', JSON.stringify(dbItems, null, 2));
    expect(dbItems.length).toBe(1);
    expect(dbItems[0].type).toBe('section');
    expect(dbItems[0].level).toBe(2); // Default level
    console.log('✓ Section synced to database');
  });

  test('promoting section to level 1 syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create a section
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    await input.pressSequentially('temp');
    await input.press('Enter');
    // Delete trailing empty item
    await page.keyboard.press('Backspace');
    await page.waitForSelector('.todo-item');

    const todoText = page.locator('.todo-item .text').first();
    await todoText.click();
    await todoText.press(`${CMD}+a`);
    await todoText.press('Backspace');
    await expect(todoText).toHaveText('');
    await todoText.press('Enter');
    await expect(page.locator('.section-header')).toHaveCount(1);

    // Give it a name
    const sectionText = page.locator('.section-header .text').first();
    await sectionText.click();
    await sectionText.pressSequentially('My Section');
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'My Section' && i.type === 'section' && i.level === 2),
      'section "My Section" to appear in database with level=2'
    );
    expect(dbItems.find(i => i.text === 'My Section')?.level).toBe(2);
    console.log('Before promote - level:', dbItems.find(i => i.text === 'My Section')?.level);

    // Promote to level 1
    await sectionText.click();
    await sectionText.press('Shift+Tab');
    await expect(page.locator('.section-header')).toHaveClass(/level-1/);

    // Wait for promotion to sync
    dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'My Section' && i.level === 1),
      'section "My Section" to have level=1 in database'
    );
    console.log('After promote - level:', dbItems.find(i => i.text === 'My Section')?.level);
    expect(dbItems.find(i => i.text === 'My Section')?.level).toBe(1);
    console.log('✓ Section promotion synced to database');
  });

  test('demoting section to level 2 syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create a section and promote it to level 1
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    await input.pressSequentially('temp');
    await input.press('Enter');
    // Delete trailing empty item
    await page.keyboard.press('Backspace');
    await page.waitForSelector('.todo-item');

    const todoText = page.locator('.todo-item .text').first();
    await todoText.click();
    await todoText.press(`${CMD}+a`);
    await todoText.press('Backspace');
    await expect(todoText).toHaveText('');
    await todoText.press('Enter');

    const sectionText = page.locator('.section-header .text').first();
    await sectionText.click();
    await sectionText.pressSequentially('Level 1 Section');
    await sectionText.press('Shift+Tab'); // Promote to level 1
    await expect(page.locator('.section-header')).toHaveClass(/level-1/);
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'Level 1 Section' && i.type === 'section' && i.level === 1),
      'section "Level 1 Section" to appear in database with level=1'
    );
    expect(dbItems.find(i => i.text === 'Level 1 Section')?.level).toBe(1);
    console.log('Before demote - level:', dbItems.find(i => i.text === 'Level 1 Section')?.level);

    // Demote to level 2
    await sectionText.click();
    await sectionText.press('Tab');
    await expect(page.locator('.section-header')).toHaveClass(/level-2/);

    // Wait for demotion to sync
    dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'Level 1 Section' && i.level === 2),
      'section "Level 1 Section" to have level=2 in database'
    );
    console.log('After demote - level:', dbItems.find(i => i.text === 'Level 1 Section')?.level);
    expect(dbItems.find(i => i.text === 'Level 1 Section')?.level).toBe(2);
    console.log('✓ Section demotion synced to database');
  });

  test('reordering section with children syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create two root-level sections with children via EventLog API
    // Structure: [Section A] [Item A1] [Section B] [Item B1]
    await page.waitForSelector('.new-item', { state: 'visible' });
    const ids = await page.evaluate(() => {
      const secAId = crypto.randomUUID();
      const secBId = crypto.randomUUID();
      window.EventLog.emitItemCreated(secAId, { text: 'Section A', position: 'f', type: 'section', level: 2, parentId: null });
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: 'Item A1', position: 'f', parentId: secAId });
      window.EventLog.emitItemCreated(secBId, { text: 'Section B', position: 'n', type: 'section', level: 2, parentId: null });
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: 'Item B1', position: 'f', parentId: secBId });
      window.render();
      return { secAId, secBId };
    });
    await page.waitForSelector('.section-header');

    // Wait for sync - all 4 items should appear
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'Section A') && items.some(i => i.text === 'Section B') &&
               items.some(i => i.text === 'Item A1') && items.some(i => i.text === 'Item B1'),
      'all items (Section A, Item A1, Section B, Item B1) to appear in database'
    );

    // Get initial positions
    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('Initial order:', dbItems.map((i: { text: string }) => i.text));

    const sectionAPos = dbItems.find((i: { text: string }) => i.text === 'Section A')?.position;
    const sectionBPos = dbItems.find((i: { text: string }) => i.text === 'Section B')?.position;
    console.log('Before reorder - Section A pos:', sectionAPos, 'Section B pos:', sectionBPos);
    expect(sectionAPos < sectionBPos).toBe(true);

    // Move Section B up (should move with Item B1)
    const sectionText = page.locator('.section-header .text:text-is("Section B")');
    await sectionText.click();
    await page.keyboard.press(`${CMD}+Shift+ArrowUp`);

    // Verify UI order changed (auto-retrying)
    await expect(page.locator('.section-header .text, .todo-item .text').first()).toHaveText('Section B');
    const allTexts = await page.locator('.section-header .text, .todo-item .text').allTextContents();
    console.log('UI order after reorder:', allTexts);

    // Wait for reorder to sync
    dbItems = await waitForDbCondition(
      items => {
        const sA = items.find(i => i.text === 'Section A');
        const sB = items.find(i => i.text === 'Section B');
        return sA && sB && sB.position < sA.position;
      },
      'Section B to have position before Section A in database'
    );

    // Check database order
    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('After reorder:', dbItems.map((i: { text: string }) => i.text));

    const sectionAPosAfter = dbItems.find((i: { text: string }) => i.text === 'Section A')?.position;
    const sectionBPosAfter = dbItems.find((i: { text: string }) => i.text === 'Section B')?.position;
    console.log('After reorder - Section A pos:', sectionAPosAfter, 'Section B pos:', sectionBPosAfter);
    expect(sectionBPosAfter < sectionAPosAfter).toBe(true);
    console.log('✓ Section reorder with children synced to database');
  });

  test('level 1 section reorder moves entire group', async ({ }, testInfo) => {
    testInfo.setTimeout(90000);

    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create two L1 sections with children via EventLog API
    await page.waitForSelector('.new-item', { state: 'visible' });
    await page.evaluate(() => {
      const secAId = crypto.randomUUID();
      const secBId = crypto.randomUUID();
      window.EventLog.emitItemCreated(secAId, { text: 'Section A', position: 'f', type: 'section', level: 1, parentId: null });
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: 'Item under A', position: 'f', parentId: secAId });
      window.EventLog.emitItemCreated(secBId, { text: 'Section B', position: 'n', type: 'section', level: 1, parentId: null });
      window.render();
    });
    await page.waitForSelector('.section-header');

    // Wait for sync - all items should appear (Section A, Item under A, Section B)
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'Section A') && items.some(i => i.text === 'Item under A') && items.some(i => i.text === 'Section B'),
      'all items (Section A, Item under A, Section B) to appear in database'
    );

    // Check what we have
    const allItems = await page.locator('.section-header .text, .todo-item .text').allTextContents();
    console.log('UI before reorder:', allItems);

    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('DB before:', dbItems.map((i: { text: string, type: string, level: number }) =>
      i.type === 'section' ? `[L${i.level}] ${i.text}` : i.text));

    // Move Section B up
    const sectionB = page.locator('.section-header .text:text-is("Section B")');
    await sectionB.click();
    await page.keyboard.press(`${CMD}+Shift+ArrowUp`);

    // Wait for reorder to be reflected in DOM (auto-retrying)
    await expect(page.locator('.section-header .text, .todo-item .text').first()).toHaveText('Section B');
    const afterTexts = await page.locator('.section-header .text, .todo-item .text').allTextContents();
    console.log('UI after reorder:', afterTexts);

    // Wait for reorder to sync
    dbItems = await waitForDbCondition(
      items => {
        const sA = items.find(i => i.text === 'Section A');
        const sB = items.find(i => i.text === 'Section B');
        return sA && sB && sB.position < sA.position;
      },
      'Section B to have position before Section A in database'
    );

    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('DB after:', dbItems.map((i: { text: string, type: string, level: number }) =>
      i.type === 'section' ? `[L${i.level}] ${i.text}` : i.text));

    const sectionBPos = dbItems.find((i: { text: string }) => i.text === 'Section B')?.position;
    const sectionAPos = dbItems.find((i: { text: string }) => i.text === 'Section A')?.position;
    console.log('Section B pos:', sectionBPos, 'Section A pos:', sectionAPos);
    expect(sectionBPos < sectionAPos).toBe(true);
    console.log('✓ Level 1 section reorder moves entire group');
  });

  test('section changes sync between browsers', async ({ }, testInfo) => {
    testInfo.setTimeout(90000);

    // Create two browser contexts
    const context1 = await browser.newContext();
    const context2 = await browser.newContext();
    const browser1 = await context1.newPage();
    const browser2 = await context2.newPage();

    browser1.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser1]', msg.text());
      }
    });
    browser2.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser2]', msg.text());
      }
    });

    // Load and init browser1 (about:blank first to avoid sync abort on reload)
    await browser1.goto('about:blank');
    await browser1.goto(APP_URL);
    await browser1.evaluate(() => { localStorage.clear(); localStorage.setItem('decay-todos-view-mode', 'active'); });

    await browser1.reload();
    await browser1.waitForLoadState('domcontentloaded');

    const browser1SyncReady = waitForConsoleMessages(browser1, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser1);
    await browser1.evaluate(() => window.render());
    await browser1SyncReady;
    console.log('Browser1 sync enabled');

    // Create a section in browser1
    await browser1.waitForSelector('.new-item', { state: 'visible' });
    const input = browser1.locator('.new-item .text');
    await input.click();
    await input.pressSequentially('temp');
    await input.press('Enter');
    // Delete trailing empty item from NewItemInput
    await browser1.keyboard.press('Backspace');
    await browser1.waitForSelector('.todo-item');
    const todoText = browser1.locator('.todo-item .text').first();
    await todoText.click();
    await todoText.press(`${CMD}+a`);
    await todoText.press('Backspace');
    await browser1.waitForFunction(
      () => document.activeElement?.textContent === '',
      { timeout: 2000 }
    );
    await browser1.keyboard.press('Enter');
    const sectionText = browser1.locator('.section-header .text').first();
    await sectionText.click();
    await sectionText.pressSequentially('Shared Section');
    await browser1.locator('body').click({ position: { x: 10, y: 10 } });

    // Wait for sync
    await waitForDbCondition(
      items => items.some(i => i.text === 'Shared Section' && i.type === 'section'),
      'section "Shared Section" to appear in database'
    );

    // Load browser2 (about:blank first to avoid sync abort on reload)
    await browser2.goto('about:blank');
    await browser2.goto(APP_URL);
    await browser2.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('decay-todos-view-mode', 'active');
    });

    await browser2.reload();
    await browser2.waitForLoadState('domcontentloaded');

    const browser2SyncReady = waitForConsoleMessages(browser2, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser2);
    await browser2.evaluate(() => window.render());
    await browser2SyncReady;

    // Browser2 should see the section
    await browser2.waitForSelector('.section-header .text:text-is("Shared Section")', { timeout: 5000 });
    console.log('Browser2 sees the section');

    // Promote section to level 1 in browser2
    const section2Text = browser2.locator('.section-header .text:text-is("Shared Section")');
    await section2Text.click();
    await section2Text.press('Shift+Tab');
    await expect(browser2.locator('.section-header')).toHaveClass(/level-1/);
    console.log('Browser2 promoted section to level 1');

    // Wait for level change to sync
    await waitForDbCondition(
      items => items.some(i => i.text === 'Shared Section' && i.level === 1),
      'section "Shared Section" to have level=1 in database'
    );

    // Browser1 should see level 1 via realtime
    await expect(browser1.locator('.section-header')).toHaveClass(/level-1/, { timeout: 5000 });
    console.log('✓ Section level change synced between browsers');

    await context1.close();
    await context2.close();
  });

  test('drag section header syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create two sections with an item via EventLog API
    await page.waitForSelector('.new-item', { state: 'visible' });
    await page.evaluate(() => {
      const secAId = crypto.randomUUID();
      const secBId = crypto.randomUUID();
      window.EventLog.emitItemCreated(secAId, { text: 'Section A', position: 'f', type: 'section', level: 2, parentId: null });
      window.EventLog.emitItemCreated(crypto.randomUUID(), { text: 'Item under A', position: 'f', parentId: secAId });
      window.EventLog.emitItemCreated(secBId, { text: 'Section B', position: 'n', type: 'section', level: 2, parentId: null });
      window.render();
    });
    await page.waitForSelector('.section-header');

    // Wait for sync - all items should appear
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === 'Section A') && items.some(i => i.text === 'Section B') && items.some(i => i.text === 'Item under A'),
      'all items (Section A, Item under A, Section B) to appear in database'
    );

    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('Before drag:', dbItems.map((i: { text: string }) => i.text));

    const sectionAPos = dbItems.find((i: { text: string }) => i.text === 'Section A')?.position;
    const sectionBPos = dbItems.find((i: { text: string }) => i.text === 'Section B')?.position;
    expect(sectionAPos < sectionBPos).toBe(true);

    // Drag Section B above Section A
    const sectionBHandle = page.locator('.section-header:has(.text:text-is("Section B")) .drag-handle');
    const sectionA = page.locator('.section-header:has(.text:text-is("Section A"))');
    const sectionABox = await sectionA.boundingBox();

    await sectionBHandle.hover();
    await page.mouse.down();
    await page.mouse.move(sectionABox!.x + sectionABox!.width / 2, sectionABox!.y);
    await page.mouse.up();

    await expect(page.locator('.section-header .text, .todo-item .text').first()).toHaveText('Section B');
    const uiOrder = await page.locator('.section-header .text, .todo-item .text').allTextContents();
    console.log('UI after drag:', uiOrder);

    // Wait for drag reorder to sync
    dbItems = await waitForDbCondition(
      items => {
        const sA = items.find(i => i.text === 'Section A');
        const sB = items.find(i => i.text === 'Section B');
        return sA && sB && sB.position < sA.position;
      },
      'Section B to have position before Section A in database'
    );

    dbItems.sort((a: { position: string; id: string }, b: { position: string; id: string }) => a.position.localeCompare(b.position) || a.id.localeCompare(b.id));
    console.log('After drag:', dbItems.map((i: { text: string }) => i.text));

    const sectionAPosAfter = dbItems.find((i: { text: string }) => i.text === 'Section A')?.position;
    const sectionBPosAfter = dbItems.find((i: { text: string }) => i.text === 'Section B')?.position;
    expect(sectionBPosAfter < sectionAPosAfter).toBe(true);
    console.log('✓ Drag section header synced to database');
  });

  // ============================================
  // Indentation Sync Tests
  // ============================================

  test('indenting a todo syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create a todo
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const todoText = `Indent Test ${Date.now()}`;
    await input.pressSequentially(todoText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${todoText}")`);

    // Wait for initial sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === todoText && i.indented === false),
      `item "${todoText}" to appear in database with indented=false`
    );

    // Check database - should NOT be indented
    let item = dbItems.find((i: { text: string }) => i.text === todoText);
    console.log('Before indent - indented:', item?.indented);
    expect(item.indented).toBe(false);

    // Indent the todo with Tab
    const todo = page.locator(`.todo-item .text:text-is("${todoText}")`);
    await todo.click();
    await todo.press('Tab');

    // Verify UI shows indented
    await expect(page.locator('.todo-item.indented')).toHaveCount(1);
    console.log('UI shows indented');

    // Wait for indent to sync
    dbItems = await waitForDbCondition(
      items => items.some(i => i.text === todoText && i.indented === true),
      `item "${todoText}" to have indented=true in database`
    );

    // Check database - should have indented = true
    item = dbItems.find((i: { text: string }) => i.text === todoText);
    console.log('After indent - indented:', item?.indented);
    expect(item.indented).toBe(true);
    console.log('✓ Indent synced to database');
  });

  test('unindenting a todo syncs to database', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Create a todo and indent it
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const todoText = `Unindent Test ${Date.now()}`;
    await input.pressSequentially(todoText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${todoText}")`);

    // Wait for initial creation sync
    await waitForDbCondition(
      items => items.some(i => i.text === todoText),
      `item "${todoText}" to appear in database`
    );

    // Indent
    const todo = page.locator(`.todo-item .text:text-is("${todoText}")`);
    await todo.click();
    await todo.press('Tab');
    await expect(page.locator('.todo-item.indented')).toHaveCount(1);

    // Wait for indent sync
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === todoText && i.indented === true),
      `item "${todoText}" to have indented=true in database`
    );
    let item = dbItems.find((i: { text: string }) => i.text === todoText);
    console.log('After indent - indented:', item?.indented);
    expect(item.indented).toBe(true);

    // Unindent with Shift+Tab
    await todo.click();
    await todo.press('Shift+Tab');
    await expect(page.locator('.todo-item.indented')).toHaveCount(0);
    console.log('UI shows unindented');

    // Wait for unindent to sync
    dbItems = await waitForDbCondition(
      items => items.some(i => i.text === todoText && i.indented === false),
      `item "${todoText}" to have indented=false in database`
    );
    item = dbItems.find((i: { text: string }) => i.text === todoText);
    console.log('After unindent - indented:', item?.indented);
    expect(item.indented).toBe(false);
    console.log('✓ Unindent synced to database');
  });

  // ============================================
  // CRDT Conflict Resolution Tests
  // ============================================

  test('sync applies server merge when server wins CRDT conflict', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Step 1: Create an item and wait for it to sync
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const originalText = `Conflict Test ${Date.now()}`;
    await input.pressSequentially(originalText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${originalText}")`);

    // Click elsewhere to blur
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    // Wait for sync to complete
    let dbItems = await waitForDbCondition(
      items => items.some(i => i.text === originalText),
      `item "${originalText}" to appear in database`
    );

    // Verify item is in the database
    const dbItem = dbItems.find((i: { text: string }) => i.text === originalText);
    expect(dbItem).toBeTruthy();
    console.log('Item synced to database, id:', dbItem.id.substring(0, 8));

    // Step 2: Post a field_changed event to the server with a far-future timestamp.
    // This simulates another device editing the item with a newer timestamp.
    // The events realtime subscription will deliver this change to the browser.
    //
    // We need the itemId from the events table (which uses the local item ID),
    // not the serverUuid from the items table.
    const eventsResult = await apiGet('/api/events?since=0');
    const createEvent = eventsResult.events.find(
      (e: any) => e.type === 'item_created' && e.value?.text === originalText
    );
    const eventItemId = createEvent ? createEvent.itemId : dbItem.id;
    console.log('Event itemId:', eventItemId, '(dbItem.id:', dbItem.id + ')');

    const serverText = `Server Wins ${Date.now()}`;
    const farFutureTimestamp = Date.now() + 86400000; // +24 hours (as epoch ms)
    const { randomUUID } = await import('crypto');
    await apiPost('/api/events', {
      events: [{
        id: randomUUID(),
        itemId: eventItemId,
        type: 'field_changed',
        field: 'text',
        value: serverText,
        timestamp: farFutureTimestamp,
        clientId: 'test-server-device',
      }],
    });
    console.log('Server text event posted:', serverText);

    // Wait for the realtime subscription to deliver this event to the browser
    await page.waitForSelector(`.todo-item .text:text-is("${serverText}")`, { timeout: 10000 });
    console.log('Browser received realtime event with server text');

    // Step 3: Edit the item text in the browser. The browser creates a field_changed
    // event with Date.now() as timestamp. Since the server's event has a far-future
    // timestamp (+24h), the LWW in projectState() will keep the server's text.
    // With event sourcing, conflict resolution happens locally during projection.
    const browserText = `Browser Loses ${Date.now()}`;
    const todoTextEl = page.locator(`.todo-item .text:text-is("${serverText}")`);
    await todoTextEl.click();
    await page.keyboard.press(`${CMD}+a`);
    await page.keyboard.type(browserText);

    // Click elsewhere to blur and trigger save
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    // The event log's LWW resolves the conflict in localStorage immediately
    // (far-future timestamp wins). Verify the materialized state is correct,
    // then trigger a render to reflect it in the DOM.
    await expect.poll(() => page.evaluate((text) => {
      const events = JSON.parse(localStorage.getItem('decay-events') || '[]');
      return events.some((e: { field?: string; value?: unknown }) => e.field === 'text' && e.value === text);
    }, browserText), { message: 'browser text event appended' }).toBe(true);

    // Verify localStorage has the server's text (LWW resolution)
    const storedText = await page.evaluate(() => {
      const todos = JSON.parse(localStorage.getItem('decay-todos') || '[]');
      return todos[0]?.text;
    });
    console.log('localStorage text after conflict:', storedText);
    expect(storedText).toBe(serverText);

    // Trigger render to update DOM from the resolved state
    await page.evaluate(() => window.render());

    const finalText = await page.locator('.todo-item .text').first().textContent();
    console.log('Browser text after render:', finalText);
    expect(finalText).toBe(serverText);
    console.log('✓ Server CRDT conflict resolution applied via event projection LWW');
  });

  test('indentation syncs between browsers', async ({ }, testInfo) => {
    testInfo.setTimeout(90000);

    // Create two browser contexts
    const context1 = await browser.newContext();
    const context2 = await browser.newContext();
    const browser1 = await context1.newPage();
    const browser2 = await context2.newPage();

    browser1.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser1]', msg.text());
      }
    });
    browser2.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser2]', msg.text());
      }
    });

    // Load and init browser1
    await browser1.goto('about:blank');
    await browser1.goto(APP_URL);
    await browser1.evaluate(() => { localStorage.clear(); localStorage.setItem('decay-todos-view-mode', 'active'); });

    await browser1.reload();
    await browser1.waitForLoadState('domcontentloaded');

    const browser1SyncReady = waitForConsoleMessages(browser1, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser1);
    await browser1.evaluate(() => window.render());
    await browser1SyncReady;
    console.log('Browser1 sync enabled');

    // Create a todo in browser1
    await browser1.waitForSelector('.new-item', { state: 'visible' });
    const input = browser1.locator('.new-item .text');
    await input.click();
    const todoText = `Cross-browser Indent ${Date.now()}`;
    await input.pressSequentially(todoText);
    await input.press('Enter');
    await browser1.waitForSelector(`.todo-item .text:text-is("${todoText}")`);
    // Blur so realtime events aren't queued by isUserEditing()
    await browser1.locator('body').click({ position: { x: 10, y: 10 } });

    // Wait for sync
    await waitForDbCondition(
      items => items.some(i => i.text === todoText),
      `item "${todoText}" to appear in database`
    );

    // Load browser2
    await browser2.goto('about:blank');
    await browser2.goto(APP_URL);
    await browser2.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('decay-todos-view-mode', 'active');
    });

    await browser2.reload();
    await browser2.waitForLoadState('domcontentloaded');

    const browser2SyncReady = waitForConsoleMessages(browser2, [
      '[Sync] ✓ Enabled',
      '[Sync] Realtime status: SUBSCRIBED',
    ], 30000);

    await signInOnPage(browser2);
    await browser2.evaluate(() => window.render());
    await browser2SyncReady;

    // Browser2 should see the todo (not indented)
    await browser2.waitForSelector(`.todo-item .text:text-is("${todoText}")`, { timeout: 5000 });
    await expect(browser2.locator('.todo-item.indented')).toHaveCount(0);
    console.log('Browser2 sees the todo (not indented)');

    // Indent the todo in browser2
    const todo2 = browser2.locator(`.todo-item .text:text-is("${todoText}")`);
    await todo2.click();
    await todo2.press('Tab');
    await expect(browser2.locator('.todo-item.indented')).toHaveCount(1);
    console.log('Browser2 indented the todo');

    // Wait for indent to sync to database
    await waitForDbCondition(
      items => items.some(i => i.text === todoText && i.indented === true),
      `item "${todoText}" to have indented=true in database`
    );

    // Browser1 should see indented via realtime
    await expect(browser1.locator('.todo-item.indented')).toHaveCount(1, { timeout: 5000 });
    console.log('✓ Indentation synced between browsers');

    await context1.close();
    await context2.close();
  });

  test('offline changes sync when connectivity returns', async () => {


    page.on('console', msg => {
      if (msg.text().includes('[Sync]')) {
        console.log('[Browser]', msg.text());
      }
    });

    // Sync already initialized in beforeEach
    const syncEnabled = await page.evaluate(() => window.ToDoSync?.isEnabled());
    expect(syncEnabled).toBe(true);
    console.log('Sync enabled, going offline');

    // Go offline
    await page.context().setOffline(true);

    // Create an item while offline
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    const testText = `Offline Item ${Date.now()}`;
    await input.pressSequentially(testText);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${testText}")`);
    console.log('Created item while offline:', testText);

    // Click elsewhere to blur and trigger save to localStorage
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    // Deliberate negative wait: give the sync attempt time to try and fail
    // (debounce is ~2s) before checking the item did NOT reach the database
    await page.waitForTimeout(3000);

    // Verify item is NOT in database (we're offline, sync should have failed)
    let dbItems = await apiGet('/api/state');
    let found = dbItems.find((item: { text: string }) => item.text === testText);
    expect(found).toBeFalsy();
    console.log('Confirmed item NOT in database while offline');

    // Go back online - this should trigger the 'online' event and re-sync
    await page.context().setOffline(false);
    console.log('Back online, waiting for re-sync');

    // Wait for re-sync after coming back online
    dbItems = await waitForDbCondition(
      items => items.some(i => i.text === testText),
      `item "${testText}" to appear in database after coming back online`
    );
    found = dbItems.find((item: { text: string }) => item.text === testText);
    expect(found).toBeTruthy();
    console.log('Item synced to database after coming back online');
  });
});

// Switching accounts in one browser (issue #186): the previous user's local
// data must not be shown to, or pushed under, the next user.
test.describe('Account switching', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(90000);

  let userA: string;
  let userB: string;
  let other: RunUser;
  let browser: Browser;
  let page: Page;

  const DATA_KEYS = ['decay-todos', 'decay-events', 'decay-event-cursor'];

  async function eventsForUser(userId: string): Promise<any[]> {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/events?user_id=eq.${userId}&select=*`, {
      headers: {
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'apikey': SUPABASE_SERVICE_KEY,
        'Accept-Profile': process.env.SUPABASE_SCHEMA || 'public',
      },
    });
    if (!res.ok) throw new Error(`events query failed: ${res.status} ${await res.text()}`);
    return res.json();
  }

  async function signInAndWaitForSync(email: string, password: string) {
    const syncReady = waitForConsoleMessages(page, ['[Sync] ✓ Enabled'], 30000);
    await signInOnPage(page, email, password);
    await syncReady;
  }

  async function createItem(text: string) {
    await page.waitForSelector('.new-item', { state: 'visible' });
    const input = page.locator('.new-item .text');
    await input.click();
    await input.pressSequentially(text);
    await input.press('Enter');
    await page.waitForSelector(`.todo-item .text:text-is("${text}")`);
  }

  async function signOutViaMenu() {
    await page.locator('.account-icon-btn').click();
    await page.locator('.account-sign-out').click();
    await expect(page.locator('.login-button')).toBeVisible({ timeout: 15000 });
  }

  test.beforeAll(async () => {
    browser = await chromium.launch();
    user = await ensureRunUser('a');
    other = await ensureRunUser('b');
    userA = user.id;
    userB = other.id;
  });

  test.afterAll(async () => {
    await browser?.close();
  });

  test.beforeEach(async () => {
    await clearDatabase(user, other);
    page = await browser.newPage();
    await page.goto(APP_URL);
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('decay-todos-view-mode', 'active');
    });
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
  });

  test.afterEach(async () => {
    await page?.close();
  });

  test('sign-out syncs pending edits, then clears local data', async () => {
    await signInAndWaitForSync(user.email, user.password);
    const clientIdBefore = await page.evaluate(() => localStorage.getItem('decay-client-id'));

    // Sign out immediately, before the debounced sync would have pushed
    const text = `A pending ${Date.now()}`;
    await createItem(text);
    await signOutViaMenu();

    // The pending edit reached A's account
    const aEvents = await eventsForUser(userA);
    expect(aEvents.some(e => JSON.stringify(e.value).includes(text))).toBe(true);

    // Local data is gone and the client id was regenerated
    const stored = await page.evaluate((keys) => keys.map(k => localStorage.getItem(k)), DATA_KEYS);
    expect(stored).toEqual([null, null, null]);
    const clientIdAfter = await page.evaluate(() => localStorage.getItem('decay-client-id'));
    expect(clientIdAfter).not.toBe(clientIdBefore);

    // B signs in and sees none of A's items, and pushes none of A's events
    await signInAndWaitForSync(other.email, other.password);
    await page.evaluate(() => window.ToDoSync?.refresh());
    await expect(page.locator('.todo-item .text', { hasText: text })).toHaveCount(0);
    expect(await eventsForUser(userB)).toEqual([]);
  });

  test('signing in as a different user discards the previous user\'s unsynced data', async () => {
    // Simulate A's session having ended (e.g. expiry) with unsynced data left behind
    const text = `A stale ${Date.now()}`;
    await page.evaluate(({ userA, text }) => {
      const itemId = crypto.randomUUID();
      const ts = Date.now();
      localStorage.setItem('decay-user-id', userA);
      localStorage.setItem('decay-event-cursor', '999999');
      localStorage.setItem('decay-events', JSON.stringify([{
        id: crypto.randomUUID(), itemId, type: 'item_created', field: null,
        value: { text, position: 'n', type: 'todo' },
        timestamp: ts, clientId: localStorage.getItem('decay-client-id'), seq: null,
      }]));
    }, { userA, text });
    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    // Signing in as B triggers a reload; wait for the post-reload sync enable
    const loaded = page.waitForEvent('load');
    await signInOnPage(page, other.email, other.password).catch(() => {});
    await loaded;
    await page.waitForFunction(() => window.ToDoSync?.isEnabled(), null, { timeout: 30000 });
    await page.evaluate(() => window.ToDoSync?.refresh());

    await expect(page.locator('.todo-item .text', { hasText: text })).toHaveCount(0);
    expect(await eventsForUser(userB)).toEqual([]);
    const cursor = await page.evaluate(() => localStorage.getItem('decay-event-cursor'));
    expect(cursor).not.toBe('999999');
    expect(await page.evaluate(() => localStorage.getItem('decay-user-id'))).toBe(userB);
  });
});

// Invite-only auth (issue #185): self-service signup is disabled; accounts are
// created by an admin (as ensureRunUser does for the tests).
test.describe('Invite-only auth', () => {
  test('login screen offers sign in but no sign up', async ({ page }) => {
    await page.goto(APP_URL);
    await page.evaluate(() => localStorage.clear());
    await page.reload();

    await expect(page.locator('.login-button')).toHaveText('Sign in');
    await expect(page.getByText(/sign up/i)).toHaveCount(0);
  });

  test('Supabase rejects self-service signup', async ({ page }) => {
    await page.goto(APP_URL);
    const result = await page.evaluate(async () => {
      const client = (window as any).getSupabaseClient();
      const email = `signup-${Date.now()}@to-dont.local`;
      const { data, error } = await client.auth.signUp({ email, password: 'a-long-password-123' });
      return { error: error?.message ?? null, userId: data?.user?.id ?? null };
    });
    expect(result.userId).toBeNull();
    expect(result.error).toMatch(/signups not allowed/i);
  });
});

// Type declarations
declare global {
  interface Window {
    ToDoSync?: {
      enable: () => Promise<boolean>;
      disable: () => void;
      isEnabled: () => boolean;
      isConfigured: () => boolean;
      refresh: () => Promise<void>;
      getConfig: () => Record<string, string>;
    };
    _originalSaveTodos?: (todos: unknown[]) => void;
  }
}
