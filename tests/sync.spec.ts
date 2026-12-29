import { test, expect } from '@playwright/test';
import { setupPage, addTodo, getTodoTexts, getStoredTodos, clickMenuItem } from './helpers';

// Sync tests verify:
// 1. Sync is disabled in test mode (so existing tests work)
// 2. Sync layer loads without breaking the app
// 3. ToDoSync API is available

test.describe('Sync Layer', () => {
  test('sync is disabled in test mode', async ({ page }) => {
    await setupPage(page);

    // Check that sync is disabled in test mode
    const syncEnabled = await page.evaluate(() => {
      return window.ToDoSync ? window.ToDoSync.isEnabled() : false;
    });
    expect(syncEnabled).toBe(false);
  });

  test('app works normally with sync layer loaded', async ({ page }) => {
    await setupPage(page);

    // Basic functionality should work
    await addTodo(page, 'Test todo');

    const texts = await getTodoTexts(page);
    expect(texts).toContain('Test todo');

    // Data should be saved to localStorage
    const stored = await getStoredTodos(page);
    expect(stored.length).toBe(1);
    expect(stored[0].text).toBe('Test todo');
  });

  test('ToDoSync API is available', async ({ page }) => {
    await setupPage(page);

    const hasApi = await page.evaluate(() => {
      return typeof window.ToDoSync !== 'undefined' &&
             typeof window.ToDoSync.enable === 'function' &&
             typeof window.ToDoSync.disable === 'function' &&
             typeof window.ToDoSync.isEnabled === 'function' &&
             typeof window.ToDoSync.isConfigured === 'function';
    });
    expect(hasApi).toBe(true);
  });

  test('ToDoSync reports not configured when config is empty', async ({ page }) => {
    await setupPage(page);

    const isConfigured = await page.evaluate(() => {
      return window.ToDoSync.isConfigured();
    });
    expect(isConfigured).toBe(false);
  });

  test('saveTodos works without sync layer loaded', async ({ page }) => {
    await setupPage(page);

    // Temporarily remove ToDoSync and verify saveTodos still saves to localStorage
    await page.evaluate(() => {
      const savedSync = window.ToDoSync;
      (window as Window & { ToDoSync: unknown }).ToDoSync = undefined as unknown as Window['ToDoSync'];

      window.saveTodos([{
        id: 'no-sync-test',
        text: 'works without sync',
        createdAt: Date.now(),
        important: false,
        completed: false,
        archived: false
      }]);

      // Restore ToDoSync
      window.ToDoSync = savedSync;
    });

    const stored = await getStoredTodos(page);
    expect(stored.length).toBe(1);
    expect(stored[0].text).toBe('works without sync');
  });

  test('saveTodos no longer monkey-patches via _originalSaveTodos', async ({ page }) => {
    await setupPage(page);

    // Deliberate negative wait: give any old polling time to install the patch
    await page.waitForTimeout(200);

    const hasOriginal = await page.evaluate(() => {
      return window._originalSaveTodos;
    });
    expect(hasOriginal).toBeUndefined();
  });

  test('multiple todos can be added and saved correctly', async ({ page }) => {
    await setupPage(page);

    await addTodo(page, 'First todo');
    await addTodo(page, 'Second todo');
    await addTodo(page, 'Third todo');

    const texts = await getTodoTexts(page);
    expect(texts).toHaveLength(3);
    expect(texts).toContain('First todo');
    expect(texts).toContain('Second todo');
    expect(texts).toContain('Third todo');

    // Verify localStorage has all items
    const stored = await getStoredTodos(page);
    expect(stored.length).toBe(3);
  });

  test('online event triggers re-sync when sync is enabled', async ({ page }) => {
    await setupPage(page);

    // Enable sync via _test helper + set fake auth token
    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
    });

    // Store a todo in localStorage
    await page.evaluate(() => {
      const todo = {
        id: 'online-test-1',
        text: 'offline item',
        createdAt: Date.now(),
        important: false,
        completed: false,
        archived: false,
        position: 'n',
      };
      localStorage.setItem('decay-todos', JSON.stringify([todo]));
    });

    // Install fetch spy
    await page.evaluate(() => {
      (window as Window & { _fetchCalls: string[] })._fetchCalls = [];
      const origFetch = window.fetch;
      window.fetch = function(...args: Parameters<typeof fetch>) {
        (window as Window & { _fetchCalls: string[] })._fetchCalls.push(String(args[0]));
        // Return a fake response to avoid network errors
        return Promise.resolve(new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    // Call handleOnline via _test
    await page.evaluate(() => {
      window.ToDoSync._test!.handleOnline();
    });

    // Verify fetch was called (queueServerSync and/or fetchAndMergeTodos)
    // once the sync debounce fires
    await expect.poll(() => page.evaluate(() => {
      return (window as Window & { _fetchCalls: string[] })._fetchCalls.length;
    })).toBeGreaterThan(0);
  });

  test('online event does nothing when sync is disabled', async ({ page }) => {
    await setupPage(page);

    // syncEnabled is false by default in test mode - don't change it

    // Install fetch spy
    await page.evaluate(() => {
      (window as Window & { _fetchCalls: string[] })._fetchCalls = [];
      const origFetch = window.fetch;
      window.fetch = function(...args: Parameters<typeof fetch>) {
        (window as Window & { _fetchCalls: string[] })._fetchCalls.push(String(args[0]));
        return Promise.resolve(new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    // Dispatch online event (not calling _test.handleOnline — using the real event)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'));
    });

    // Deliberate negative wait: long enough for the sync debounce to have fired
    await page.waitForTimeout(3000);

    const fetchCalls = await page.evaluate(() => {
      return (window as Window & { _fetchCalls: string[] })._fetchCalls;
    });

    // No fetch should have been made
    expect(fetchCalls.length).toBe(0);
  });

  test('online event listener is registered during init', async ({ page }) => {
    await setupPage(page);

    // Verify handleOnline is exposed in _test object
    const hasHandleOnline = await page.evaluate(() => {
      return typeof window.ToDoSync._test?.handleOnline === 'function';
    });
    expect(hasHandleOnline).toBe(true);
  });

  test('handleOnline triggers event-based sync', async ({ page }) => {
    await setupPage(page);

    // Enable sync + set fake auth token
    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
    });

    // Install fetch spy that tracks URLs
    await page.evaluate(() => {
      (window as Window & { _fetchUrls: string[] })._fetchUrls = [];
      window.fetch = function(...args: Parameters<typeof fetch>) {
        (window as Window & { _fetchUrls: string[] })._fetchUrls.push(String(args[0]));
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    // Call handleOnline
    await page.evaluate(() => {
      window.ToDoSync._test!.handleOnline();
    });

    // Wait for fetch to /api/events (replaces hardcoded debounce wait)
    await page.waitForFunction(
      () => (window as any)._fetchUrls?.some((url: string) => url.includes('/api/events')),
      null,
      { timeout: 10000 }
    );

    const fetchUrls = await page.evaluate(() => {
      return (window as Window & { _fetchUrls: string[] })._fetchUrls;
    });

    // handleOnline triggers event-based sync only
    const eventsFetched = fetchUrls.some(url => url.includes('/api/events'));
    expect(eventsFetched).toBe(true);
  });

  test('completing a todo works with sync layer', async ({ page }) => {
    await setupPage(page);

    await addTodo(page, 'Complete me');

    // Click checkbox to complete
    const todo = page.locator('.todo-item:has(.text:text("Complete me"))');
    await todo.locator('.checkbox').click();

    // Verify it's completed
    await expect(todo).toHaveClass(/completed/);

    // Verify localStorage shows completed
    const stored = await getStoredTodos(page);
    expect(stored[0].completed).toBe(true);
  });

  test('deleting a todo works with sync layer', async ({ page }) => {
    await setupPage(page);

    await addTodo(page, 'Delete me');
    await addTodo(page, 'Keep me');

    // Delete first todo
    const todo = page.locator('.todo-item:has(.text:text("Delete me"))');
    await clickMenuItem(todo, 'Delete');

    // Verify only one remains
    const texts = await getTodoTexts(page);
    expect(texts).toHaveLength(1);
    expect(texts).toContain('Keep me');

    const stored = await getStoredTodos(page);
    expect(stored.length).toBe(1);
  });

  test('pullEvents paginates when server returns full pages', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      const PAGE_SIZE = window.ToDoSync._test!.PULL_PAGE_SIZE;
      let fetchCallCount = 0;

      // Mock fetch to return paginated responses
      window.fetch = function(...args: Parameters<typeof fetch>) {
        fetchCallCount++;
        const url = String(args[0]);
        const sinceMatch = url.match(/since=(\d+)/);
        const since = sinceMatch ? parseInt(sinceMatch[1]) : 0;

        let count: number;
        if (since < PAGE_SIZE * 2) {
          count = PAGE_SIZE; // Full pages
        } else {
          count = 10; // Partial final page
        }

        const events = [];
        for (let i = 1; i <= count; i++) {
          events.push({
            id: `evt-${since + i}`,
            itemId: `item-${since + i}`,
            type: 'item_created',
            field: null,
            value: { text: 'test', position: 'n' },
            timestamp: Date.now(),
            clientId: 'other-client',
            seq: since + i,
          });
        }

        return Promise.resolve(new Response(JSON.stringify({ events }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };

      (window as any).SYNC_API_URL = '';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');

      await window.ToDoSync._test!.pullEvents();

      const cursor = parseInt(localStorage.getItem('decay-event-cursor') || '0');
      return { fetchCallCount, cursor, PAGE_SIZE };
    });

    // 2 full pages + 1 partial = 3 fetches
    expect(result.fetchCallCount).toBe(3);
    expect(result.cursor).toBe(result.PAGE_SIZE * 2 + 10);
  });

  test('pullEvents stops after single page when fewer than PAGE_SIZE', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      let fetchCallCount = 0;

      window.fetch = function() {
        fetchCallCount++;
        const events = [];
        for (let i = 1; i <= 50; i++) {
          events.push({
            id: `evt-${i}`,
            itemId: `item-${i}`,
            type: 'item_created',
            field: null,
            value: { text: 'test', position: 'n' },
            timestamp: Date.now(),
            clientId: 'other-client',
            seq: i,
          });
        }

        return Promise.resolve(new Response(JSON.stringify({ events }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };

      (window as any).SYNC_API_URL = '';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');

      await window.ToDoSync._test!.pullEvents();

      const cursor = parseInt(localStorage.getItem('decay-event-cursor') || '0');
      return { fetchCallCount, cursor };
    });

    expect(result.fetchCallCount).toBe(1);
    expect(result.cursor).toBe(50);
  });

  test('pullEvents respects MAX_PULL_PAGES safety cap', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      const PAGE_SIZE = window.ToDoSync._test!.PULL_PAGE_SIZE;
      const MAX_PAGES = window.ToDoSync._test!.MAX_PULL_PAGES;
      let fetchCallCount = 0;

      // Always return a full page (simulates infinite events)
      // Reuse a small set of itemIds to avoid localStorage quota issues
      window.fetch = function(...args: Parameters<typeof fetch>) {
        fetchCallCount++;
        const url = String(args[0]);
        const sinceMatch = url.match(/since=(\d+)/);
        const since = sinceMatch ? parseInt(sinceMatch[1]) : 0;

        const events = [];
        for (let i = 1; i <= PAGE_SIZE; i++) {
          events.push({
            id: `evt-${since + i}`,
            itemId: `item-${(i - 1) % 5}`,
            type: 'item_created',
            field: null,
            value: { text: 'test', position: 'n' },
            timestamp: Date.now(),
            clientId: 'other-client',
            seq: since + i,
          });
        }

        return Promise.resolve(new Response(JSON.stringify({ events }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };

      (window as any).SYNC_API_URL = '';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');

      await window.ToDoSync._test!.pullEvents();

      return { fetchCallCount, MAX_PAGES };
    });

    // Should stop at MAX_PULL_PAGES
    expect(result.fetchCallCount).toBe(result.MAX_PAGES);
  });

  test('sync failure schedules a retry timer', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Server error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());

    const retryState = await page.evaluate(() => ({
      retryCount: window.ToDoSync._test!.retryCount(),
      hasRetryTimer: window.ToDoSync._test!.retryTimer() !== null,
    }));

    expect(retryState.retryCount).toBe(1);
    expect(retryState.hasRetryTimer).toBe(true);

    await page.evaluate(() => window.ToDoSync._test!.clearRetryTimer());
  });

  test('retry count resets on successful sync', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'fail' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());
    const afterFail = await page.evaluate(() => window.ToDoSync._test!.retryCount());
    expect(afterFail).toBe(1);

    await page.evaluate(() => {
      window.ToDoSync._test!.clearRetryTimer();
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());
    const afterSuccess = await page.evaluate(() => window.ToDoSync._test!.retryCount());
    expect(afterSuccess).toBe(0);
  });

  test('disableSync clears retry timer', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'fail' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());
    const hasTimer = await page.evaluate(() => window.ToDoSync._test!.retryTimer() !== null);
    expect(hasTimer).toBe(true);

    await page.evaluate(() => window.ToDoSync.disable());

    const afterDisable = await page.evaluate(() => ({
      retryCount: window.ToDoSync._test!.retryCount(),
      hasRetryTimer: window.ToDoSync._test!.retryTimer() !== null,
    }));
    expect(afterDisable.retryCount).toBe(0);
    expect(afterDisable.hasRetryTimer).toBe(false);
  });

  test('channel closed + successful HTTP sync does not report synced (#78)', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      (window as any).SYNC_SUPABASE_URL = 'http://test';
      (window as any).SYNC_SUPABASE_ANON_KEY = 'test';
      (window as any).SYNC_API_URL = 'http://test';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
      // Realtime was live, then the server closed the channel (e.g. the
      // access token expired while token refresh was failing offline).
      window.ToDoSync._test!.handleChannelStatus('SUBSCRIBED');
      window.ToDoSync._test!.handleChannelStatus('CLOSED');
    });

    // Connectivity returns and a one-off HTTP sync succeeds
    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());

    // Remote changes will no longer arrive in realtime: must not show green
    const status = await page.evaluate(() => (window as any).ToDoSync.getStatus());
    expect(status.state).toBe('reconnecting');

    await page.evaluate(() => window.ToDoSync._test!.stopRealtimeRecovery());
  });

  test('while realtime is down, periodically pulls from server and resubscribes (#78)', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      w._fetchCalls = [];
      window.fetch = function(...args: Parameters<typeof fetch>) {
        w._fetchCalls.push(String(args[0]));
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
      // Fake Supabase client that records channel lifecycle calls
      w._channelLog = [];
      const fakeClient = {
        realtime: {},
        channel(topic: string) {
          w._channelLog.push('channel:' + topic);
          const ch: any = {
            on() { return ch; },
            subscribe(cb: (s: string) => void) { w._channelLog.push('subscribe'); w._lastSubscribeCb = cb; return ch; },
          };
          return ch;
        },
        removeChannel() { w._channelLog.push('removeChannel'); return Promise.resolve('ok'); },
      };
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSupabaseClient(fakeClient);
      window.ToDoSync._test!.setRealtimeRecoveryMs(300);
      window.ToDoSync._test!.setSyncEnabled(true);
      window.ToDoSync._test!.handleChannelStatus('SUBSCRIBED');
      w._fetchCalls = [];
      window.ToDoSync._test!.handleChannelStatus('CLOSED');
    });

    // Recovery should poll the server and try to resubscribe
    await expect.poll(async () => page.evaluate(() =>
      (window as any)._fetchCalls.filter((u: string) => u.includes('/api/events')).length
    ), { timeout: 3000 }).toBeGreaterThanOrEqual(2);

    const log = await page.evaluate(() => (window as any)._channelLog);
    expect(log.filter((l: string) => l === 'subscribe').length).toBeGreaterThanOrEqual(1);

    // Once the new channel reports SUBSCRIBED, recovery stops and status is green
    await page.evaluate(() => (window as any)._lastSubscribeCb('SUBSCRIBED'));
    const after = await page.evaluate(() => ({
      recovering: window.ToDoSync._test!.isRecoveringRealtime(),
      state: (window as any).ToDoSync.getStatus().state,
    }));
    expect(after.recovering).toBe(false);
    expect(after.state).toBe('synced');
  });

  test('realtime (re)subscribe triggers a catch-up pull for events missed while disconnected (#78)', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      w._fetchCalls = [];
      window.fetch = function(...args: Parameters<typeof fetch>) {
        w._fetchCalls.push(String(args[0]));
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
      window.ToDoSync._test!.handleChannelStatus('SUBSCRIBED');
    });

    await expect.poll(async () => page.evaluate(() =>
      (window as any)._fetchCalls.filter((u: string) => u.includes('/api/events?since=')).length
    ), { timeout: 4000 }).toBeGreaterThanOrEqual(1);
  });

  test('tab becoming visible triggers a sync (#78)', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      w._fetchCalls = [];
      window.fetch = function(...args: Parameters<typeof fetch>) {
        w._fetchCalls.push(String(args[0]));
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
      window.ToDoSync._test!.handleVisibilityChange();
    });

    await expect.poll(async () => page.evaluate(() =>
      (window as any)._fetchCalls.filter((u: string) => u.includes('/api/events?since=')).length
    ), { timeout: 4000 }).toBeGreaterThanOrEqual(1);
  });

  test('failed sync cycle keeps reconnecting status', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      (window as any).SYNC_SUPABASE_URL = 'http://test';
      (window as any).SYNC_SUPABASE_ANON_KEY = 'test';
      (window as any).SYNC_API_URL = 'http://test';
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.ToDoSync._test!.setRealtimeConnected(false);
      // Mock failed HTTP sync
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'fail' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    // Run sync cycle (fails)
    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());

    // After failed sync: should show error (retryCount > 0 takes priority)
    const afterStatus = await page.evaluate(() => (window as any).ToDoSync.getStatus());
    expect(afterStatus.state).toBe('error');

    // Clean up retry timer
    await page.evaluate(() => window.ToDoSync._test!.clearRetryTimer());
  });

  test('queueServerSync clears pending retry', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'fail' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
    });

    await page.evaluate(() => window.ToDoSync._test!.triggerEventSync());
    const hasTimer = await page.evaluate(() => window.ToDoSync._test!.retryTimer() !== null);
    expect(hasTimer).toBe(true);

    await page.evaluate(() => {
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      };
      window.ToDoSync.onEventsAppended([]);
    });

    const afterQueue = await page.evaluate(() => ({
      retryCount: window.ToDoSync._test!.retryCount(),
      hasRetryTimer: window.ToDoSync._test!.retryTimer() !== null,
    }));
    // retryCount persists until sync actually succeeds (not reset by queueServerSync)
    expect(afterQueue.retryCount).toBe(1);
    expect(afterQueue.hasRetryTimer).toBe(false);
  });

  test('pushes a large backlog in batches the server accepts (#184)', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      const batchSizes: number[] = [];
      let seq = 0;
      window.fetch = function(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.method === 'POST' && String(input).includes('/api/events')) {
          const { events } = JSON.parse(String(init.body));
          batchSizes.push(events.length);
          const echoed = events.map((e: { id: string }) => ({ ...e, seq: ++seq }));
          return Promise.resolve(new Response(JSON.stringify({ events: echoed }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));
      } as typeof fetch;

      const changes = Array.from({ length: 1200 }, (_, i) => ({
        itemId: crypto.randomUUID(), field: 'text', value: 'x' + i,
      }));
      window.EventLog.emitFieldsChanged(changes);

      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      await window.ToDoSync._test!.triggerEventSync();
      return { batchSizes, unpushed: (window.EventLog as any).getUnpushedEvents().length };
    });

    expect(result.batchSizes.reduce((a, b) => a + b, 0)).toBe(1200);
    expect(Math.max(...result.batchSizes)).toBeLessThanOrEqual(500);
    expect(result.unpushed).toBe(0);
  });

  test('a permanently rejected event is quarantined and the rest still sync (#207)', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      const pushedTexts: string[] = [];
      let posts = 0;
      let seq = 0;
      // Server that rejects any event whose text is 'BAD', like validatePostBody
      window.fetch = function(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.method === 'POST' && String(input).includes('/api/events')) {
          posts++;
          const { events } = JSON.parse(String(init.body));
          const bad = events.findIndex((e: { value: { text: string } }) => e.value.text === 'BAD');
          if (bad >= 0) {
            return Promise.resolve(new Response(
              JSON.stringify({ error: `events[${bad}]: value too large`, index: bad }),
              { status: 400, headers: { 'Content-Type': 'application/json' } }));
          }
          pushedTexts.push(...events.map((e: { value: { text: string } }) => e.value.text));
          const echoed = events.map((e: { id: string }) => ({ ...e, seq: ++seq }));
          return Promise.resolve(new Response(JSON.stringify({ events: echoed }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));
      } as typeof fetch;

      const create = (text: string, position: string) =>
        ({ type: 'item_created', itemId: crypto.randomUUID(), value: { text, position } });
      window.EventLog.emitBatch([create('a', 'a'), create('BAD', 'b'), create('b', 'c')]);

      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      window.ToDoSync._test!.setRealtimeConnected(true);
      await window.ToDoSync._test!.triggerEventSync();
      const afterFirst = {
        pushedTexts: [...pushedTexts],
        retryCount: window.ToDoSync._test!.retryCount(),
        hasRetryTimer: window.ToDoSync._test!.retryTimer() !== null,
        unpushed: (window.EventLog as any).getUnpushedEvents().length,
        rejected: (window.EventLog as any).getRejectedEvents()
          .map((e: { value: { text: string }; rejected: string }) => [e.value.text, e.rejected]),
        status: (window.ToDoSync as any).getStatus(),
        todoTexts: JSON.parse(localStorage.getItem('decay-todos') || '[]')
          .map((t: { text: string }) => t.text),
      };

      // Later edits keep syncing, and the rejected event is not re-sent
      const postsBefore = posts;
      window.EventLog.emitBatch([create('c', 'd')]);
      await window.ToDoSync._test!.triggerEventSync();
      window.ToDoSync._test!.clearRetryTimer();

      return { afterFirst, pushedTexts, laterPosts: posts - postsBefore };
    });

    const first = result.afterFirst;
    expect(first.pushedTexts).toEqual(['a', 'b']);
    expect(first.retryCount).toBe(0);
    expect(first.hasRetryTimer).toBe(false);
    expect(first.unpushed).toBe(0);
    expect(first.rejected).toEqual([['BAD', 'events[1]: value too large']]);
    // The rejected change stays in the local view
    expect(first.todoTexts).toContain('BAD');
    expect(first.status).toEqual({ state: 'error', message: "1 change couldn't be saved to the server" });

    expect(result.pushedTexts).toEqual(['a', 'b', 'c']);
    expect(result.laterPosts).toBe(1);
  });

  test('a 400 that names no event is retried like other failures (#207)', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      window.fetch = function() {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Too many events (max 500)' }), {
          status: 400, headers: { 'Content-Type': 'application/json' },
        }));
      } as typeof fetch;
      window.EventLog.emitFieldChanged(crypto.randomUUID(), 'text', 'x');
      window.ToDoSync._test!.setAccessTokenOverride('test-token');
      window.ToDoSync._test!.setSyncEnabled(true);
      await window.ToDoSync._test!.triggerEventSync();
      const out = {
        retryCount: window.ToDoSync._test!.retryCount(),
        unpushed: (window.EventLog as any).getUnpushedEvents().length,
        rejected: (window.EventLog as any).getRejectedEvents().length,
      };
      window.ToDoSync._test!.clearRetryTimer();
      return out;
    });

    expect(result).toEqual({ retryCount: 1, unpushed: 1, rejected: 0 });
  });

  test('a 426 from an out-of-date client shows "reload to update" without retrying (#228)', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(async () => {
      const w = window as any;
      w.SYNC_SUPABASE_URL = 'http://test';
      w.SYNC_SUPABASE_ANON_KEY = 'test';
      w.SYNC_API_URL = 'http://test';
      let outdated = true;
      let posts = 0;
      let seq = 0;
      window.fetch = function(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.method === 'POST' && String(input).includes('/api/events')) {
          posts++;
          if (outdated) {
            return Promise.resolve(new Response(JSON.stringify({ error: 'Client out of date' }), {
              status: 426, headers: { 'Content-Type': 'application/json' },
            }));
          }
          const { events } = JSON.parse(String(init.body));
          const echoed = events.map((e: { id: string }) => ({ ...e, seq: ++seq }));
          return Promise.resolve(new Response(JSON.stringify({ events: echoed }), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          }));
        }
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));
      } as typeof fetch;

      window.EventLog.emitFieldChanged(crypto.randomUUID(), 'text', 'x');
      const t = window.ToDoSync._test!;
      t.setAccessTokenOverride('test-token');
      t.setSyncEnabled(true);
      t.setRealtimeConnected(true);
      await t.triggerEventSync();
      const afterRefused = {
        retryCount: t.retryCount(),
        hasRetryTimer: t.retryTimer() !== null,
        unpushed: (window.EventLog as any).getUnpushedEvents().length,
        rejected: (window.EventLog as any).getRejectedEvents().length,
        status: (window.ToDoSync as any).getStatus(),
      };

      // If the server accepts pushes again (e.g. the gate was rolled back),
      // the next sync clears the state
      outdated = false;
      await t.triggerEventSync();
      return {
        afterRefused,
        posts,
        unpushed: (window.EventLog as any).getUnpushedEvents().length,
        status: (window.ToDoSync as any).getStatus(),
      };
    });

    expect(result.afterRefused).toEqual({
      retryCount: 0, hasRetryTimer: false, unpushed: 1, rejected: 0, status: { state: 'outdated' },
    });
    expect(result.posts).toBe(2);
    expect(result.unpushed).toBe(0);
    expect(result.status).toEqual({ state: 'synced' });
  });

  test('quarantined events are retried after the app reloads (#207)', async ({ page }) => {
    await setupPage(page);

    await page.evaluate(() => {
      window.EventLog.emitFieldChanged(crypto.randomUUID(), 'text', 'x');
      const ev = (window.EventLog as any).getUnpushedEvents()[0];
      (window.EventLog as any).markEventRejected(ev.id, 'events[0]: unknown field');
    });
    expect(await page.evaluate(() => (window.EventLog as any).getUnpushedEvents().length)).toBe(0);

    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    const after = await page.evaluate(() => ({
      unpushed: (window.EventLog as any).getUnpushedEvents().length,
      rejected: (window.EventLog as any).getRejectedEvents().length,
    }));
    expect(after).toEqual({ unpushed: 1, rejected: 0 });
  });

  test('compaction keeps quarantined events (#207)', async ({ page }) => {
    await setupPage(page);

    const result = await page.evaluate(() => {
      const log = window.EventLog as any;
      window.EventLog.emitFieldChanged(crypto.randomUUID(), 'text', 'x');
      const ev = log.getUnpushedEvents()[0];
      log.markEventRejected(ev.id, 'nope');
      log.compactEvents();
      return log.getRejectedEvents().map((e: { id: string }) => e.id).includes(ev.id);
    });
    expect(result).toBe(true);
  });
});

// Type declarations for test
declare global {
  interface Window {
    ToDoSync: {
      enable: () => Promise<boolean>;
      disable: () => void;
      isEnabled: () => boolean;
      isConfigured: () => boolean;
      refresh: () => Promise<void>;
      getConfig: () => Record<string, string>;
      onEventsAppended: (events: unknown[]) => void;
      _test?: {
        setSyncEnabled: (val: boolean) => void;
        setAccessTokenOverride: (token: string | null) => void;
        handleChannelStatus: (status: string) => void;
        setSupabaseClient: (client: unknown) => void;
        setRealtimeRecoveryMs: (ms: number) => void;
        isRecoveringRealtime: () => boolean;
        stopRealtimeRecovery: () => void;
        triggerEventSync: () => Promise<void>;
        handleOnline: () => void;
        handleVisibilityChange: () => void;
        isSyncing: () => boolean;
        isSyncPending: () => boolean;
        pullEvents: () => Promise<void>;
        PULL_PAGE_SIZE: number;
        MAX_PULL_PAGES: number;
        retryCount: () => number;
        retryTimer: () => ReturnType<typeof setTimeout> | null;
        clearRetryTimer: () => void;
        MAX_RETRIES: number;
        BASE_RETRY_MS: number;
        MAX_RETRY_MS: number;
      };
    };
    saveTodos: (todos: unknown[]) => void;
    _originalSaveTodos?: (todos: unknown[]) => void;
  }
}
