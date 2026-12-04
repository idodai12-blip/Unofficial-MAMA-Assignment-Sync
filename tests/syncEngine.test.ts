import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildContentHash } from '../src/background/syncEngine';
import type { ParsedAssignment } from '../src/types/assignment';

function makeAssignment(overrides: Partial<ParsedAssignment> = {}): ParsedAssignment {
  return {
    cmid: '12345',
    component: 'mod_assign',
    rawTitle: 'יש להגיש את \'תרגיל 1\'',
    title: 'תרגיל 1',
    courseName: 'מדעי המחשב',
    url: 'https://mama.mta.ac.il/mod/assign/view.php?id=12345',
    dueDateIso: '2026-11-20',
    dueTimestamp: 1794261600,
    hasTime: true,
    description: 'Please submit the first assignment.',
    ...overrides,
  };
}

// ─── Mock Google API calls ────────────────────────────────────────────────────

// We test the sync logic with mocked fetch responses

describe('buildContentHash', () => {
  it('returns a hex string', () => {
    const hash = buildContentHash(makeAssignment());
    expect(hash).toMatch(/^[0-9a-f]+$/);
  });

  it('returns same hash for same assignment', () => {
    const a = makeAssignment();
    const b = makeAssignment();
    expect(buildContentHash(a)).toBe(buildContentHash(b));
  });

  it('returns different hash when title changes', () => {
    const a = makeAssignment({ title: 'תרגיל 1' });
    const b = makeAssignment({ title: 'תרגיל 2' });
    expect(buildContentHash(a)).not.toBe(buildContentHash(b));
  });

  it('returns different hash when due date changes', () => {
    const a = makeAssignment({ dueDateIso: '2026-11-20' });
    const b = makeAssignment({ dueDateIso: '2026-11-21' });
    expect(buildContentHash(a)).not.toBe(buildContentHash(b));
  });

  it('returns different hash when description changes', () => {
    const a = makeAssignment({ description: 'Original description' });
    const b = makeAssignment({ description: 'Updated description' });
    expect(buildContentHash(a)).not.toBe(buildContentHash(b));
  });
});

// ─── Google Calendar sync (mocked fetch) ─────────────────────────────────────

describe('syncCalendarEvent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a new event when none exists', async () => {
    // Mock chrome.identity.getAuthToken
    const mockToken = 'mock-token-123';
    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb(mockToken),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    // Mock fetch: first call = list (empty), second call = POST success
    let callCount = 0;
    vi.stubGlobal('fetch', async (url: string, _init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        // GET events (lookup) → empty list
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      // POST new event → success
      return new Response(JSON.stringify({ id: 'new-event-123' }), { status: 200 });
    });

    const { syncCalendarEvent } = await import('../src/background/googleCalendar');
    const result = await syncCalendarEvent(makeAssignment(), 30);
    expect(result).toBe('created');
    expect(callCount).toBe(2);
  });

  it('skips when content hash matches', async () => {
    const assignment = makeAssignment();
    const { buildContentHash } = await import('../src/background/syncEngine');
    const hash = buildContentHash(assignment);

    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    vi.stubGlobal('fetch', async () => {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'existing-123',
              extendedProperties: { private: { contentHash: hash } },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const { syncCalendarEvent } = await import('../src/background/googleCalendar');
    const result = await syncCalendarEvent(assignment, 30);
    expect(result).toBe('skipped');
  });

  it('updates when content hash differs', async () => {
    const assignment = makeAssignment();

    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount++;
      if (callCount === 1) {
        // Lookup: found with different hash
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'existing-123',
                extendedProperties: { private: { contentHash: 'old-hash' } },
              },
            ],
          }),
          { status: 200 },
        );
      }
      // PATCH response
      return new Response(JSON.stringify({ id: 'existing-123' }), { status: 200 });
    });

    const { syncCalendarEvent } = await import('../src/background/googleCalendar');
    const result = await syncCalendarEvent(assignment, 30);
    expect(result).toBe('updated');
    expect(callCount).toBe(2);
  });
});

// ─── Google Tasks sync (mocked fetch) ────────────────────────────────────────

describe('syncTask', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a new task when none exists', async () => {
    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    let callCount = 0;
    vi.stubGlobal('fetch', async () => {
      callCount++;
      if (callCount === 1) {
        // GET all tasks → empty
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'new-task-456' }), { status: 200 });
    });

    const { syncTask, resetTaskListCache } = await import('../src/background/googleTasks');
    resetTaskListCache();
    const result = await syncTask(makeAssignment());
    expect(result).toBe('created');
  });

  it('preserves completed status when updating', async () => {
    const assignment = makeAssignment();

    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    let patchBody: Record<string, unknown> = {};
    let callCount = 0;

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        // GET tasks → one task found, completed, different hash
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'task-789',
                title: '[מדעי המחשב] תרגיל 1',
                notes: `קישור: ...\n\n[MAMA-ID:12345] [HASH:old-hash]`,
                status: 'completed',
              },
            ],
          }),
          { status: 200 },
        );
      }
      // PATCH request — capture body
      if (init?.body) {
        patchBody = JSON.parse(init.body as string) as Record<string, unknown>;
      }
      return new Response(JSON.stringify({ id: 'task-789' }), { status: 200 });
    });

    const { syncTask, resetTaskListCache } = await import('../src/background/googleTasks');
    resetTaskListCache();
    const result = await syncTask(assignment);
    expect(result).toBe('updated');
    // Completed status should be preserved
    expect(patchBody['status']).toBe('completed');
  });
});

// ─── Calendar event payload: timed vs all-day ─────────────────────────────────

describe('Calendar event timing', () => {
  it('generates timed event for assignment with hasTime=true', async () => {
    const assignment = makeAssignment({
      hasTime: true,
      dueTimestamp: 1794348000, // some specific timestamp
      dueDateIso: '2026-11-10',
    });

    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    let postedBody: Record<string, unknown> = {};
    let callCount = 0;

    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (init?.body) {
        postedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      }
      return new Response(JSON.stringify({ id: 'ev-123' }), { status: 200 });
    });

    const { syncCalendarEvent } = await import('../src/background/googleCalendar');
    await syncCalendarEvent(assignment, 30);

    const start = postedBody['start'] as Record<string, unknown>;
    const end = postedBody['end'] as Record<string, unknown>;

    // Should have dateTime (timed), not date (all-day)
    expect(start['dateTime']).toBeDefined();
    expect(start['date']).toBeUndefined();
    expect(end['dateTime']).toBeDefined();
    // Start should be 30 minutes before end
    const startMs = new Date(start['dateTime'] as string).getTime();
    const endMs = new Date(end['dateTime'] as string).getTime();
    expect(endMs - startMs).toBe(30 * 60 * 1000);
  });

  it('generates all-day event for assignment with hasTime=false', async () => {
    const assignment = makeAssignment({
      hasTime: false,
      dueTimestamp: undefined,
      dueDateIso: '2026-11-20',
    });

    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });

    let postedBody: Record<string, unknown> = {};
    let callCount = 0;

    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (init?.body) {
        postedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      }
      return new Response(JSON.stringify({ id: 'ev-124' }), { status: 200 });
    });

    const { syncCalendarEvent } = await import('../src/background/googleCalendar');
    await syncCalendarEvent(assignment, 30);

    const start = postedBody['start'] as Record<string, unknown>;
    const end = postedBody['end'] as Record<string, unknown>;

    // Should have date (all-day), not dateTime
    expect(start['date']).toBe('2026-11-20');
    expect(start['dateTime']).toBeUndefined();
    expect(end['date']).toBe('2026-11-21'); // next day for all-day event
  });
});

// ─── Title changes (e.g. course name cleanup) ─────────────────────────────────

describe('syncTask title changes', () => {
  function stubChrome() {
    vi.stubGlobal('chrome', {
      identity: {
        getAuthToken: (_opts: unknown, cb: (token: string) => void) => cb('tok'),
        removeCachedAuthToken: (_opts: unknown, cb: () => void) => cb(),
      },
      runtime: { lastError: null },
    });
  }

  function stubTasks(title: string, hash: string, onPatch: (body: Record<string, unknown>) => void) {
    let callCount = 0;
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'task-789',
                title,
                notes: `[MAMA-ID:12345] [HASH:${hash}]`,
                status: 'completed',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (init?.body) onPatch(JSON.parse(init.body as string) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'task-789' }), { status: 200 });
    });
  }

  it('updates when the hash matches but the title differs', async () => {
    const assignment = makeAssignment();
    stubChrome();
    let patchBody: Record<string, unknown> = {};
    stubTasks('[12345 - מדעי המחשב - מאוחד] תרגיל 1', buildContentHash(assignment), (b) => (patchBody = b));

    const { syncTask, resetTaskListCache } = await import('../src/background/googleTasks');
    resetTaskListCache();
    expect(await syncTask(assignment)).toBe('updated');
    expect(patchBody['title']).toBe('[מדעי המחשב] תרגיל 1');
    expect(patchBody['status']).toBe('completed');
  });

  it('renameOnly patches only the title', async () => {
    const assignment = makeAssignment();
    stubChrome();
    let patchBody: Record<string, unknown> = {};
    stubTasks('[12345 - מדעי המחשב] תרגיל 1', 'old-hash', (b) => (patchBody = b));

    const { syncTask, resetTaskListCache } = await import('../src/background/googleTasks');
    resetTaskListCache();
    expect(await syncTask(assignment, { renameOnly: true })).toBe('updated');
    expect(patchBody).toEqual({ title: '[מדעי המחשב] תרגיל 1' });
  });

  it('renameOnly skips when the title already matches', async () => {
    const assignment = makeAssignment();
    stubChrome();
    stubTasks('[מדעי המחשב] תרגיל 1', 'old-hash', () => {});

    const { syncTask, resetTaskListCache } = await import('../src/background/googleTasks');
    resetTaskListCache();
    expect(await syncTask(assignment, { renameOnly: true })).toBe('skipped');
  });
});
