import { syncCalendarEvent } from './googleCalendar';
import { syncTask, resetTaskListCache } from './googleTasks';
import type {
  ParsedAssignment,
  SyncItemOutcome,
  SyncSummary,
  SyncLogEntry,
  SyncSettings,
} from '../types/assignment';

/** Simple djb2-based hash for content change detection */
function hashString(str: string): string {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    hash = hash >>> 0; // Convert to unsigned 32-bit
  }
  return hash.toString(16);
}

/** Builds a stable content hash for an assignment (title + date + description) */
export function buildContentHash(assignment: ParsedAssignment): string {
  const content = [
    assignment.title,
    assignment.courseName ?? '',
    assignment.dueDateIso,
    String(assignment.dueTimestamp ?? ''),
    assignment.description,
    assignment.url,
  ].join('|');
  return hashString(content);
}

/**
 * Returns the assignment's due moment in epoch milliseconds.
 * Uses dueTimestamp when present; otherwise treats dueDateIso as
 * end-of-day (23:59:59) in Asia/Jerusalem.
 */
export function getDueTimeMs(assignment: ParsedAssignment): number | null {
  if (typeof assignment.dueTimestamp === 'number' && Number.isFinite(assignment.dueTimestamp)) {
    return assignment.dueTimestamp * 1000;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(assignment.dueDateIso ?? '');
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  // Treat 23:59:59 as if it were UTC, then correct by Jerusalem's offset at that moment.
  const naiveUtcMs = Date.UTC(y, m - 1, d, 23, 59, 59);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(naiveUtcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const jerusalemAsUtcMs = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const offsetMs = jerusalemAsUtcMs - naiveUtcMs;
  return naiveUtcMs - offsetMs;
}

/** True when the assignment's due moment is before now. */
export function isAssignmentPast(assignment: ParsedAssignment, nowMs: number = Date.now()): boolean {
  const dueMs = getDueTimeMs(assignment);
  return dueMs !== null && dueMs < nowMs;
}

/** Load sync log from storage */
async function loadSyncLog(): Promise<SyncLogEntry[]> {
  try {
    const result = await chrome.storage.local.get('syncLog');
    return (result['syncLog'] as SyncLogEntry[]) ?? [];
  } catch {
    return [];
  }
}

/** Save sync log (keeps last 30 entries) */
async function saveSyncLog(log: SyncLogEntry[]): Promise<void> {
  const trimmed = log.slice(-30);
  await chrome.storage.local.set({ syncLog: trimmed });
}

/** Update the extension badge */
function updateBadge(summary: SyncSummary): void {
  const created = summary.calendarCreated + summary.tasksCreated;
  const updated = summary.calendarUpdated + summary.tasksUpdated;
  const errors = summary.errors.length;

  if (errors > 0 && created + updated === 0) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  } else if (created > 0 || updated > 0) {
    const count = Math.max(created, updated);
    chrome.action.setBadgeText({ text: count > 9 ? '9+' : String(count) });
    chrome.action.setBadgeBackgroundColor({ color: '#22c55e' });
  } else {
    chrome.action.setBadgeText({ text: '✓' });
    chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
  }

  // Clear badge after 60 seconds
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '' });
  }, 60000);
}

/**
 * Syncs all assignments to Google Calendar + Tasks.
 * Returns a SyncSummary with per-item outcomes.
 */
export async function syncAssignments(
  assignments: ParsedAssignment[],
  settings: SyncSettings,
  trigger: 'auto' | 'manual',
): Promise<SyncSummary> {
  const outcomes: SyncItemOutcome[] = [];
  const errors: string[] = [];

  // Reset task list cache for this batch (single fetch for all tasks)
  resetTaskListCache();

  // Past assignments are never created, deleted or changed, except that an
  // existing task/event gets its title fixed if it differs (e.g. course name cleanup)
  const nowMs = Date.now();

  // Process assignments concurrently (but not all at once to avoid rate limits)
  const BATCH_SIZE = 3;
  for (let i = 0; i < assignments.length; i += BATCH_SIZE) {
    const batch = assignments.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (assignment) => {
        const renameOnly = isAssignmentPast(assignment, nowMs);
        const [calendar, tasks] = await Promise.all([
          syncCalendarEvent(assignment, settings.eventDurationMinutes, { renameOnly }),
          syncTask(assignment, { renameOnly }),
        ]);

        const outcome: SyncItemOutcome = {
          cmid: assignment.cmid,
          title: assignment.title,
          calendar,
          tasks,
        };

        if (calendar === 'error' || tasks === 'error') {
          const errMsg = `${assignment.title}: calendar=${calendar}, tasks=${tasks}`;
          errors.push(errMsg);
          outcome.error = errMsg;
        }

        return outcome;
      }),
    );
    outcomes.push(...results);
  }

  const summary: SyncSummary = {
    totalParsed: assignments.length,
    calendarCreated: outcomes.filter((o) => o.calendar === 'created').length,
    calendarUpdated: outcomes.filter((o) => o.calendar === 'updated').length,
    calendarSkipped: outcomes.filter((o) => o.calendar === 'skipped').length,
    tasksCreated: outcomes.filter((o) => o.tasks === 'created').length,
    tasksUpdated: outcomes.filter((o) => o.tasks === 'updated').length,
    tasksSkipped: outcomes.filter((o) => o.tasks === 'skipped').length,
    errors,
    outcomes,
    syncedAt: Date.now(),
  };

  // Update badge
  updateBadge(summary);

  // Append to sync log
  const logEntry: SyncLogEntry = {
    id: `sync-${Date.now()}`,
    timestamp: summary.syncedAt,
    trigger,
    totalParsed: summary.totalParsed,
    calendarCreated: summary.calendarCreated,
    calendarUpdated: summary.calendarUpdated,
    tasksCreated: summary.tasksCreated,
    tasksUpdated: summary.tasksUpdated,
    errors,
  };

  const log = await loadSyncLog();
  log.push(logEntry);
  await saveSyncLog(log);

  return summary;
}
