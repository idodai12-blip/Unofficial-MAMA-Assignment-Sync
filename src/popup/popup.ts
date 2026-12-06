import type {
  AuthStatus,
  SyncLogEntry,
  SyncSettings,
  ExtensionMessage,
} from '../types/assignment';

// ─── DOM helpers ─────────────────────────────────────────────────────────────

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} not found`);
  return element as T;
}

// ─── State ───────────────────────────────────────────────────────────────────

let currentSettings: SyncSettings = {
  autoSync: true,
  includeQuizzes: false,
  eventDurationMinutes: 30,
};

// ─── Auth UI ─────────────────────────────────────────────────────────────────

function renderAuth(status: AuthStatus): void {
  const dot = $<HTMLElement>('auth-dot');
  const label = $<HTMLElement>('auth-label');
  const btnConnect = $<HTMLButtonElement>('btn-connect');
  const btnDisconnect = $<HTMLButtonElement>('btn-disconnect');
  const btnSync = $<HTMLButtonElement>('btn-sync');
  const authWarning = $<HTMLElement>('auth-warning');

  if (!status.configuredClientId) {
    authWarning.classList.remove('hidden');
    dot.className = 'status-dot disconnected';
    label.textContent = 'Client ID לא הוגדר';
    btnConnect.classList.add('hidden');
    btnDisconnect.classList.add('hidden');
    btnSync.disabled = true;
    return;
  }

  authWarning.classList.add('hidden');

  if (status.connected) {
    dot.className = 'status-dot connected';
    label.textContent = status.email ? `מחובר: ${status.email}` : 'מחובר לGoogle';
    btnConnect.classList.add('hidden');
    btnDisconnect.classList.remove('hidden');
    btnSync.disabled = false;
  } else {
    dot.className = 'status-dot disconnected';
    label.textContent = 'לא מחובר';
    btnConnect.classList.remove('hidden');
    btnDisconnect.classList.add('hidden');
    btnSync.disabled = true;
  }
}

// ─── Settings UI ─────────────────────────────────────────────────────────────

function renderSettings(settings: SyncSettings): void {
  currentSettings = settings;
  ($<HTMLInputElement>('setting-autosync')).checked = settings.autoSync;
  ($<HTMLInputElement>('setting-quizzes')).checked = settings.includeQuizzes;
  ($<HTMLInputElement>('setting-duration')).value = String(settings.eventDurationMinutes);
}

async function saveSettings(): Promise<void> {
  const autoSync = ($<HTMLInputElement>('setting-autosync')).checked;
  const includeQuizzes = ($<HTMLInputElement>('setting-quizzes')).checked;
  const eventDurationMinutes = parseInt(
    ($<HTMLInputElement>('setting-duration')).value,
    10,
  ) || 30;

  const settings: SyncSettings = { autoSync, includeQuizzes, eventDurationMinutes };
  currentSettings = settings;

  const msg: ExtensionMessage = { type: 'SAVE_SETTINGS', settings };
  await chrome.runtime.sendMessage(msg);
}

// ─── Sync Log UI ─────────────────────────────────────────────────────────────

function formatTime(ts: number): string {
  return new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

function renderSyncLog(log: SyncLogEntry[]): void {
  const container = $<HTMLElement>('sync-log');

  if (log.length === 0) {
    container.innerHTML = '<div class="log-empty">אין עדיין סנכרונים.</div>';
    return;
  }

  // Show newest first
  const sorted = [...log].reverse().slice(0, 10);

  container.innerHTML = sorted
    .map((entry) => {
      const stats: string[] = [];
      if (entry.calendarCreated > 0) stats.push(`+${entry.calendarCreated} יומן`);
      if (entry.calendarUpdated > 0) stats.push(`↻${entry.calendarUpdated} יומן`);
      if (entry.tasksCreated > 0) stats.push(`+${entry.tasksCreated} משימות`);
      if (entry.tasksUpdated > 0) stats.push(`↻${entry.tasksUpdated} משימות`);
      if (stats.length === 0) stats.push(`${entry.totalParsed} ללא שינוי`);

      const hasErrors = entry.errors.length > 0;

      return `
        <div class="log-entry">
          <div class="log-entry-header">
            <span class="log-trigger">${entry.trigger === 'manual' ? 'ידני' : 'אוטומטי'}</span>
            <span class="log-time">${formatTime(entry.timestamp)}</span>
          </div>
          <div class="log-stats">
            ${stats.map((s) => `<span class="log-stat">${escapeHtml(s)}</span>`).join('')}
            ${hasErrors ? `<span class="log-stat error">שגיאה</span>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ─── Sync Action ─────────────────────────────────────────────────────────────

async function triggerSync(): Promise<void> {
  const btnSync = $<HTMLButtonElement>('btn-sync');
  const syncStatus = $<HTMLElement>('sync-status');

  btnSync.disabled = true;
  btnSync.textContent = '⏳ מסנכרן...';
  syncStatus.textContent = '';
  syncStatus.className = 'sync-status';
  syncStatus.classList.remove('hidden');

  try {
    // Find active mama.mta.ac.il/my/* tab
    const tabs = await chrome.tabs.query({
      url: 'https://mama.mta.ac.il/my/*',
    });

    if (tabs.length === 0) {
      syncStatus.textContent = 'פתח את עמוד https://mama.mta.ac.il/my/ ונסה שוב.';
      syncStatus.className = 'sync-status error';
      return;
    }

    const tab = tabs[0];
    if (!tab.id) return;

    // Send TRIGGER_SCAN to content script
    const msg: ExtensionMessage = { type: 'TRIGGER_SCAN', forceRefresh: true };
    await chrome.tabs.sendMessage(tab.id, msg);

    syncStatus.textContent = 'הסנכרון הופעל! ראה את הסטטוס בדף MAMA.';
    syncStatus.className = 'sync-status success';

    // Refresh log after a few seconds
    setTimeout(async () => {
      const result = await chrome.storage.local.get('syncLog');
      const log = (result['syncLog'] as SyncLogEntry[]) ?? [];
      renderSyncLog(log);
    }, 5000);
  } catch (err) {
    syncStatus.textContent = `שגיאה: ${String(err)}`;
    syncStatus.className = 'sync-status error';
  } finally {
    btnSync.disabled = false;
    btnSync.textContent = '🔄 סנכרן עכשיו';
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init(): Promise<void> {
  // Load current state
  const stateMsg: ExtensionMessage = { type: 'GET_STATE' };
  const state = (await chrome.runtime.sendMessage(stateMsg)) as {
    settings: SyncSettings;
    syncLog: SyncLogEntry[];
    authStatus: AuthStatus;
  };

  renderAuth(state.authStatus);
  renderSettings(state.settings);
  renderSyncLog(state.syncLog);

  // Connect button
  $<HTMLButtonElement>('btn-connect').addEventListener('click', async () => {
    $<HTMLButtonElement>('btn-connect').disabled = true;
    $<HTMLButtonElement>('btn-connect').textContent = '⏳ מתחבר...';
    try {
      const authMsg: ExtensionMessage = { type: 'CONNECT_GOOGLE' };
      const status = (await chrome.runtime.sendMessage(authMsg)) as AuthStatus;
      renderAuth(status);
    } finally {
      $<HTMLButtonElement>('btn-connect').disabled = false;
      $<HTMLButtonElement>('btn-connect').textContent = '🔗 התחבר לחשבון Google';
    }
  });

  // Disconnect button
  $<HTMLButtonElement>('btn-disconnect').addEventListener('click', async () => {
    const btnDisconnect = $<HTMLButtonElement>('btn-disconnect');
    btnDisconnect.disabled = true;
    btnDisconnect.textContent = '⏳ מתנתק...';
    try {
      const disconnectMsg: ExtensionMessage = { type: 'DISCONNECT_GOOGLE' };
      const status = (await chrome.runtime.sendMessage(disconnectMsg)) as AuthStatus;
      renderAuth(status);
    } finally {
      btnDisconnect.disabled = false;
      btnDisconnect.textContent = '🔓 התנתק';
    }
  });

  // Sync button
  $<HTMLButtonElement>('btn-sync').addEventListener('click', triggerSync);

  // Settings change listeners
  $<HTMLInputElement>('setting-autosync').addEventListener('change', saveSettings);
  $<HTMLInputElement>('setting-quizzes').addEventListener('change', saveSettings);
  $<HTMLInputElement>('setting-duration').addEventListener('change', saveSettings);
}

init().catch(console.error);
