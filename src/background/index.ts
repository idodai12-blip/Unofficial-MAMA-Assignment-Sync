import { getAccessToken, removeCachedToken, getAccountEmail } from './auth';
import { syncAssignments } from './syncEngine';
import type {
  ExtensionMessage,
  SyncSettings,
  SyncLogEntry,
  AuthStatus,
  SyncAssignmentsResponse,
} from '../types/assignment';

/** Load settings from storage */
async function loadSettings(): Promise<SyncSettings> {
  const defaults: SyncSettings = {
    autoSync: true,
    includeQuizzes: false,
    eventDurationMinutes: 30,
  };
  try {
    const result = await chrome.storage.local.get('settings');
    return { ...defaults, ...(result['settings'] as Partial<SyncSettings>) };
  } catch {
    return defaults;
  }
}

/** Save settings to storage */
async function saveSettings(partial: Partial<SyncSettings>): Promise<void> {
  const current = await loadSettings();
  await chrome.storage.local.set({ settings: { ...current, ...partial } });
}

/** Returns current auth status */
async function getAuthStatus(): Promise<AuthStatus> {
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest.oauth2?.client_id ?? '';
  const configuredClientId = !!clientId && !clientId.includes('YOUR_CHROME_EXTENSION');

  try {
    const token = await getAccessToken(false);
    const email = await getAccountEmail(token);
    return { connected: true, configuredClientId, email };
  } catch {
    return { connected: false, configuredClientId };
  }
}

/** Loads sync log */
async function loadSyncLog(): Promise<SyncLogEntry[]> {
  try {
    const result = await chrome.storage.local.get('syncLog');
    return (result['syncLog'] as SyncLogEntry[]) ?? [];
  } catch {
    return [];
  }
}

/** Message handler */
chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    (async () => {
      switch (message.type) {
        case 'GET_AUTH_STATUS': {
          const status = await getAuthStatus();
          sendResponse(status);
          break;
        }

        case 'CONNECT_GOOGLE': {
          try {
            await getAccessToken(true);
            const status = await getAuthStatus();
            sendResponse(status);
          } catch (err) {
            sendResponse({ connected: false, error: String(err) });
          }
          break;
        }

        case 'DISCONNECT_GOOGLE': {
          try {
            const token = await getAccessToken(false);
            await removeCachedToken(token);
          } catch {
            // Already disconnected
          }
          sendResponse({ connected: false });
          break;
        }

        case 'GET_STATE': {
          const [settings, syncLog, authStatus] = await Promise.all([
            loadSettings(),
            loadSyncLog(),
            getAuthStatus(),
          ]);
          sendResponse({ settings, syncLog, authStatus });
          break;
        }

        case 'SAVE_SETTINGS': {
          await saveSettings(message.settings);
          sendResponse({ ok: true });
          break;
        }

        case 'SYNC_ASSIGNMENTS': {
          const interactive = message.interactive ?? false;

          // Check auth
          let token: string;
          try {
            token = await getAccessToken(interactive);
          } catch {
            const response: SyncAssignmentsResponse = {
              ok: false,
              needsAuth: true,
              error: 'לא מחובר לחשבון Google. פתח את תפריט התוסף והתחבר.',
            };
            sendResponse(response);
            break;
          }

          if (!token) {
            const response: SyncAssignmentsResponse = {
              ok: false,
              needsAuth: true,
              error: 'לא מחובר לחשבון Google.',
            };
            sendResponse(response);
            break;
          }

          try {
            const settings = await loadSettings();
            const summary = await syncAssignments(
              message.assignments,
              settings,
              message.trigger,
            );
            const response: SyncAssignmentsResponse = { ok: true, summary };
            sendResponse(response);
          } catch (err) {
            const response: SyncAssignmentsResponse = {
              ok: false,
              error: String(err),
            };
            sendResponse(response);
          }
          break;
        }

        default:
          sendResponse({ error: 'Unknown message type' });
      }
    })().catch((err: unknown) => {
      console.error('[MAMA Sync] Background error:', err);
      sendResponse({ ok: false, error: String(err) });
    });

    return true; // Keep message channel open for async
  },
);

// Keep service worker alive during sync operations
chrome.runtime.onInstalled.addListener(() => {
  console.log('[MAMA Sync] Extension installed/updated.');
});
