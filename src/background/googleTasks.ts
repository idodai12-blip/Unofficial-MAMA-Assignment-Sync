import { fetchWithGoogleAuth } from './auth';
import type { ParsedAssignment, SyncItemAction } from '../types/assignment';
import { buildContentHash } from './syncEngine';

const BASE = 'https://www.googleapis.com/tasks/v1';
const TASK_LIST = '@default';

/** Formats a due time + date for the notes field */
function formatDueTimeNote(assignment: ParsedAssignment): string {
  if (!assignment.hasTime || !assignment.dueTimestamp) return '';
  const d = new Date(assignment.dueTimestamp * 1000);
  const formatter = new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `מועד הגשה: ${formatter.format(d)}`;
}

function buildNotes(assignment: ParsedAssignment, contentHash: string): string {
  const parts: string[] = [];
  const dueTimeNote = formatDueTimeNote(assignment);
  if (dueTimeNote) parts.push(dueTimeNote);
  if (assignment.description) parts.push(assignment.description);
  parts.push(`קישור: ${assignment.url}`);
  parts.push(`\n[MAMA-ID:${assignment.cmid}] [HASH:${contentHash}]`);
  return parts.join('\n');
}

/** Fetch all tasks from @default (paginated) */
async function fetchAllTasks(): Promise<
  Array<{ id: string; title: string; notes?: string; due?: string; status?: string }>
> {
  const all: Array<{ id: string; title: string; notes?: string; due?: string; status?: string }> =
    [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${BASE}/lists/${encodeURIComponent(TASK_LIST)}/tasks`);
    url.searchParams.set('showCompleted', 'true');
    url.searchParams.set('showHidden', 'true');
    url.searchParams.set('maxResults', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetchWithGoogleAuth(url.toString());
    if (!res.ok) break;

    const json = (await res.json()) as {
      items?: Array<{ id: string; title: string; notes?: string; due?: string; status?: string }>;
      nextPageToken?: string;
    };

    if (json.items) all.push(...json.items);
    pageToken = json.nextPageToken;
  } while (pageToken);

  return all;
}

/** Task list cache for one sync batch */
let _taskListCache: ReturnType<typeof fetchAllTasks> | null = null;

/** Resets the task list cache (call at start of each sync batch) */
export function resetTaskListCache(): void {
  _taskListCache = null;
}

/** Returns cached task list or fetches it */
async function getTaskList() {
  if (!_taskListCache) {
    _taskListCache = fetchAllTasks();
  }
  return _taskListCache;
}

/** Find a task by [MAMA-ID:<cmid>] in notes, or by title + date as fallback */
async function findExistingTask(
  cmid: string,
  title: string,
  dueDateIso: string,
): Promise<{ id: string; title: string; contentHash: string; status?: string } | null> {
  const tasks = await getTaskList();
  const marker = `[MAMA-ID:${cmid}]`;
  const hashRe = /\[HASH:([^\]]+)\]/;

  for (const task of tasks) {
    const notes = task.notes ?? '';
    if (notes.includes(marker)) {
      const hashMatch = notes.match(hashRe);
      return {
        id: task.id,
        title: task.title,
        contentHash: hashMatch ? hashMatch[1] : '',
        status: task.status,
      };
    }
  }

  // Fallback: match by title and due date
  for (const task of tasks) {
    if (task.title === title && task.due?.startsWith(dueDateIso)) {
      return { id: task.id, title: task.title, contentHash: '', status: task.status };
    }
  }

  return null;
}

/**
 * Syncs one assignment to Google Tasks.
 * Preserves completed status on updates.
 * With renameOnly, never creates a task and only fixes the title of an
 * existing one (used for past assignments).
 */
export async function syncTask(
  assignment: ParsedAssignment,
  options: { renameOnly?: boolean } = {},
): Promise<SyncItemAction> {
  try {
    const contentHash = buildContentHash(assignment);
    const taskTitle = assignment.courseName
      ? `[${assignment.courseName}] ${assignment.title}`
      : assignment.title;

    const existing = await findExistingTask(
      assignment.cmid,
      taskTitle,
      assignment.dueDateIso,
    );

    const taskUrl = existing
      ? `${BASE}/lists/${encodeURIComponent(TASK_LIST)}/tasks/${encodeURIComponent(existing.id)}`
      : '';

    if (options.renameOnly) {
      if (!existing || existing.title === taskTitle) return 'skipped';
      const res = await fetchWithGoogleAuth(taskUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: taskTitle }),
      });
      return res.ok ? 'updated' : 'error';
    }

    const notes = buildNotes(assignment, contentHash);
    const due = `${assignment.dueDateIso}T00:00:00.000Z`;

    const payload: Record<string, unknown> = {
      title: taskTitle,
      notes,
      due,
    };

    if (!existing) {
      const res = await fetchWithGoogleAuth(
        `${BASE}/lists/${encodeURIComponent(TASK_LIST)}/tasks`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      return res.ok ? 'created' : 'error';
    }

    // Skip only when nothing changed, including the title shown in Google
    if (existing.contentHash === contentHash && existing.title === taskTitle) {
      return 'skipped';
    }

    // PATCH — preserve completed status
    if (existing.status) {
      payload['status'] = existing.status;
    }

    const res = await fetchWithGoogleAuth(taskUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.ok ? 'updated' : 'error';
  } catch (err) {
    console.error('[MAMA Sync] Tasks sync error for', assignment.cmid, err);
    return 'error';
  }
}
