/** Google OAuth token management via chrome.identity */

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
