import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getAuthStatus, signIn, signOut } from '../src/background/auth';

// Minimal chrome.* mock. getAuthToken mimics Chrome: as long as the user has
// granted access, a non-interactive call silently returns a fresh token.
let store: Record<string, unknown>;
let granted: boolean;
let tokenCounter: number;
const removed: string[] = [];

function installChromeMock(): void {
  const chromeMock = {
    runtime: {
      lastError: undefined as { message?: string } | undefined,
      getManifest: () => ({ oauth2: { client_id: 'real-client-id.apps.googleusercontent.com' } }),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key in store ? { [key]: store[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => Object.assign(store, items)),
        remove: vi.fn(async (key: string) => {
          delete store[key];
        }),
      },
    },
    identity: {
      getAuthToken: vi.fn((opts: { interactive: boolean }, cb: (t?: string) => void) => {
        if (opts.interactive) granted = true;
        if (!granted) {
          chromeMock.runtime.lastError = { message: 'OAuth2 not granted or revoked.' };
          cb(undefined);
          chromeMock.runtime.lastError = undefined;
          return;
        }
        cb(`token-${++tokenCounter}`);
      }),
      removeCachedAuthToken: vi.fn((details: { token: string }, cb: () => void) => {
        removed.push(details.token);
        cb();
      }),
      clearAllCachedAuthTokens: vi.fn((cb: () => void) => cb()),
    },
  };
  vi.stubGlobal('chrome', chromeMock);
}

const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url.startsWith('https://www.googleapis.com/oauth2/v3/tokeninfo')) {
    return new Response(JSON.stringify({ email: 'student@example.com' }), { status: 200 });
  }
  return new Response('', { status: 200 });
});

beforeEach(() => {
  store = {};
  granted = true;
  tokenCounter = 0;
  removed.length = 0;
  fetchMock.mockClear();
  installChromeMock();
  vi.stubGlobal('fetch', fetchMock);
});

describe('signOut', () => {
  it('reports disconnected afterwards even though Chrome would still issue a token', async () => {
    expect((await getAuthStatus()).connected).toBe(true);

    await signOut();

    const status = await getAuthStatus();
    expect(status.connected).toBe(false);
    expect(status.configuredClientId).toBe(true);
  });

  it('revokes the token at Google and clears it from Chrome cache', async () => {
    await signOut();

    const revokeCall = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith('https://oauth2.googleapis.com/revoke'),
    );
    expect(revokeCall).toBeDefined();
    expect(String((revokeCall![1] as RequestInit).body)).toContain('token=token-1');
    expect(removed).toContain('token-1');
    expect(chrome.identity.clearAllCachedAuthTokens).toHaveBeenCalled();
  });

  it('still signs out when there is no token to revoke', async () => {
    granted = false;
    await expect(signOut()).resolves.toBeUndefined();
    expect((await getAuthStatus()).connected).toBe(false);
  });

  it('still signs out when the revoke request fails', async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    await signOut();
    expect((await getAuthStatus()).connected).toBe(false);
  });
});

describe('signIn', () => {
  it('reconnects after a sign-out', async () => {
    await signOut();
    await signIn();

    const status = await getAuthStatus();
    expect(status.connected).toBe(true);
    expect(status.email).toBe('student@example.com');
  });
});
