/** Google OAuth token management via chrome.identity */
import type { AuthStatus } from '../types/assignment';

/**
 * Storage key for the "user signed out" flag. chrome.identity keeps the
 * user's OAuth grant, so a non-interactive getAuthToken() silently mints a
 * new token right after we drop the cached one. This flag makes sign-out
 * stick until the user explicitly connects again.
 */
const SIGNED_OUT_KEY = 'signedOut';

export async function isSignedOut(): Promise<boolean> {
  const result = await chrome.storage.local.get(SIGNED_OUT_KEY);
  return result[SIGNED_OUT_KEY] === true;
}

export async function setSignedOut(value: boolean): Promise<void> {
  if (value) {
    await chrome.storage.local.set({ [SIGNED_OUT_KEY]: true });
  } else {
    await chrome.storage.local.remove(SIGNED_OUT_KEY);
  }
}

/** Returns an OAuth access token. Interactive prompts the user. */
export async function getAccessToken(interactive: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message ?? 'Auth failed'));
        return;
      }
      if (!token) {
        reject(new Error('No token returned'));
        return;
      }
      resolve(token);
    });
  });
}

/** Removes a cached token so the next getAuthToken call gets a fresh one. */
export async function removeCachedToken(token: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.identity.removeCachedAuthToken({ token }, resolve);
  });
}

/** Returns the email of the signed-in account via the token info endpoint. */
export async function getAccountEmail(token: string): Promise<string | undefined> {
  try {
    const res = await fetch(
      `https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(token)}`,
    );
    if (!res.ok) return undefined;
    const json = (await res.json()) as { email?: string };
    return json.email;
  } catch {
    return undefined;
  }
}

/**
 * Makes an authenticated fetch, automatically retrying once on 401 by
 * removing the cached token and getting a fresh one.
 */
export async function fetchWithGoogleAuth(
  url: string,
  init: RequestInit = {},
  interactive: boolean = false,
): Promise<Response> {
  let token = await getAccessToken(interactive);

  const makeRequest = async (tok: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${tok}`);
    return fetch(url, { ...init, headers });
  };

  const res = await makeRequest(token);
  if (res.status !== 401) return res;

  // Token expired — invalidate and retry once
  await removeCachedToken(token);
  token = await getAccessToken(interactive);
  return makeRequest(token);
}

/** Revokes the token's grant at Google. Best effort: failures are ignored. */
async function revokeToken(token: string): Promise<void> {
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `token=${encodeURIComponent(token)}`,
    });
  } catch {
    // Network errors are fine: the signed-out flag still disconnects us.
  }
}

/**
 * Signs the user out: marks the extension as signed out, revokes the
 * current token at Google and clears Chrome's token cache.
 */
export async function signOut(): Promise<void> {
  await setSignedOut(true);

  let token: string | undefined;
  try {
    token = await getAccessToken(false);
  } catch {
    // No cached token / no grant: nothing to revoke.
  }

  if (token) {
    await revokeToken(token);
    await removeCachedToken(token);
  }

  if (chrome.identity.clearAllCachedAuthTokens) {
    await new Promise<void>((resolve) => chrome.identity.clearAllCachedAuthTokens(resolve));
  }
}

/** Connects interactively and clears the signed-out flag on success. */
export async function signIn(): Promise<string> {
  const token = await getAccessToken(true);
  await setSignedOut(false);
  return token;
}

/** Returns the current auth status, honoring an explicit sign-out. */
export async function getAuthStatus(): Promise<AuthStatus> {
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest.oauth2?.client_id ?? '';
  const configuredClientId = !!clientId && !clientId.includes('YOUR_CHROME_EXTENSION');

  if (await isSignedOut()) {
    return { connected: false, configuredClientId };
  }

  try {
    const token = await getAccessToken(false);
    const email = await getAccountEmail(token);
    return { connected: true, configuredClientId, email };
  } catch {
    return { connected: false, configuredClientId };
  }
}
