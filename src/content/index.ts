import { extractSesskey, parseCalendarBlock, parseTimelineBlock, mergeAndDeduplicate } from './parser';
import { enrichEvents } from './enricher';
import { showToast } from './toast';
import type {
  SyncSettings,
  ExtensionMessage,
  SyncAssignmentsResponse,
  SyncSummary,
} from '../types/assignment';

/** Wait for the timeline block to hydrate (content renders via Moodle JS) */
function waitForTimelineHydration(timeoutMs: number = 3000): Promise<void> {
  return new Promise((resolve) => {
    const container = document.querySelector('[data-region="event-list-content"]');
    if (!container) {
      resolve();
      return;
    }

    // Already has content
    if (container.children.length > 0) {
      resolve();
      return;
    }

    const timer = setTimeout(resolve, timeoutMs);

    const observer = new MutationObserver(() => {
      if (container.children.length > 0) {
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      }
    });

    observer.observe(container, { childList: true, subtree: true });
  });
}

/** Load settings from chrome.storage.local */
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

/** Format sync summary into a Hebrew toast message */
function formatSyncMessage(summary: SyncSummary): { msg: string; type: 'success' | 'info' | 'warning' | 'error' } {
  if (summary.errors.length > 0 && summary.calendarCreated + summary.calendarUpdated + summary.tasksCreated + summary.tasksUpdated === 0) {
    return {
      msg: `שגיאה בסנכרון: ${summary.errors[0]}`,
      type: 'error',
    };
  }

  const parts: string[] = [];
  const totalNew = Math.max(summary.calendarCreated, summary.tasksCreated);
  const totalUpdated = Math.max(summary.calendarUpdated, summary.tasksUpdated);

  if (totalNew > 0) parts.push(`${totalNew} מטלות חדשות`);
  if (totalUpdated > 0) parts.push(`${totalUpdated} עודכנו`);

  if (parts.length === 0) {
    if (summary.totalParsed === 0) {
      return { msg: 'לא נמצאו מטלות בלוח השנה', type: 'info' };
    }
    return { msg: `${summary.totalParsed} מטלות ללא שינוי`, type: 'info' };
  }

  return {
    msg: `סונכרנו: ${parts.join(', ')}`,
    type: 'success',
  };
}

/** Core sync logic: parse → enrich → send to background */
async function runSync(forceRefresh: boolean = false): Promise<void> {
  const settings = await loadSettings();
  const sesskey = extractSesskey(document);

  if (!sesskey) {
    showToast('לא נמצא sesskey בדף. נסה לרענן.', 'warning');
    return;
  }

  // Parse both blocks
  const calendarEvents = parseCalendarBlock(document, {
    includeQuizzes: settings.includeQuizzes,
  });

  // Wait for timeline hydration before parsing it
  await waitForTimelineHydration(3000);

  const timelineEvents = parseTimelineBlock(document, {
    includeQuizzes: settings.includeQuizzes,
  });

  const merged = mergeAndDeduplicate(calendarEvents, timelineEvents);

  if (merged.length === 0) {
    showToast('לא נמצאו מטלות בלוח השנה החודשי', 'info');
    return;
  }

  showToast(`מעבד ${merged.length} מטלות...`, 'info', 0);

  // Enrich with descriptions and exact times
  const assignments = await enrichEvents(merged, sesskey, forceRefresh);

  // Send to background worker for Google sync
  const message: ExtensionMessage = {
    type: 'SYNC_ASSIGNMENTS',
    assignments,
    trigger: forceRefresh ? 'manual' : 'auto',
    interactive: false,
  };

  const response = await chrome.runtime.sendMessage(message) as SyncAssignmentsResponse;

  if (!response.ok) {
    if (response.needsAuth) {
      showToast('התחבר לחשבון Google דרך תפריט התוסף', 'warning', 8000);
    } else {
      showToast(`שגיאה: ${response.error}`, 'error', 8000);
    }
    return;
  }

  const { msg, type } = formatSyncMessage(response.summary);
  showToast(msg, type, 6000);
}

/** Main entry point */
async function main(): Promise<void> {
  // Listen for TRIGGER_SCAN messages from popup
  chrome.runtime.onMessage.addListener(
    (message: ExtensionMessage, _sender, sendResponse) => {
      if (message.type === 'TRIGGER_SCAN') {
        const forceRefresh = message.forceRefresh ?? true;
        runSync(forceRefresh)
          .then(() => sendResponse({ ok: true }))
          .catch((err: unknown) => sendResponse({ ok: false, error: String(err) }));
        return true; // Keep channel open for async response
      }
    },
  );

  // Auto-sync if enabled
  const settings = await loadSettings();
  if (settings.autoSync) {
    // Small delay to let the page settle
    setTimeout(() => {
      runSync(false).catch((err: unknown) => {
        console.error('[MAMA Sync] Auto-sync error:', err);
      });
    }, 500);
  }
}

main().catch((err: unknown) => {
  console.error('[MAMA Sync] Content script error:', err);
});
