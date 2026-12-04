import { fetchWithGoogleAuth } from './auth';
import type { ParsedAssignment, SyncItemAction } from '../types/assignment';
import { buildContentHash } from './syncEngine';

const BASE = 'https://www.googleapis.com/calendar/v3';
const CALENDAR_ID = 'primary';
const MAMA_SOURCE = 'mama.mta.ac.il';

interface CalendarEventResource {
  id?: string;
  summary: string;
  description: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  extendedProperties: {
    private: {
      moodleSource: string;
      moodleId: string;
      contentHash: string;
    };
  };
}

/** Returns RFC 3339 string for a Unix timestamp in Asia/Jerusalem */
function toRfc3339Jerusalem(ts: number): string {
  const d = new Date(ts * 1000);
  // Format with explicit Jerusalem offset (+02:00 / +03:00 DST)
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const local = formatter.format(d); // "YYYY-MM-DD HH:MM:SS"
  const isoLocal = local.replace(' ', 'T');

  // Get offset
  const utcOffset = getJerusalemOffset(d);
  return `${isoLocal}${utcOffset}`;
}

function getJerusalemOffset(d: Date): string {
  // Determine offset by comparing UTC and Jerusalem time
  const utcMs = d.getTime();
  const ilFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = ilFormatter.formatToParts(d);
  const y = parseInt(parts.find((p) => p.type === 'year')!.value, 10);
  const mo = parseInt(parts.find((p) => p.type === 'month')!.value, 10);
  const da = parseInt(parts.find((p) => p.type === 'day')!.value, 10);
  const h = parseInt(parts.find((p) => p.type === 'hour')!.value, 10);
  const mi = parseInt(parts.find((p) => p.type === 'minute')!.value, 10);
  const s = parseInt(parts.find((p) => p.type === 'second')!.value, 10);

  const localMs = Date.UTC(y, mo - 1, da, h, mi, s);
  const offsetMins = Math.round((localMs - utcMs) / 60000);
  const sign = offsetMins >= 0 ? '+' : '-';
  const absH = String(Math.floor(Math.abs(offsetMins) / 60)).padStart(2, '0');
  const absM = String(Math.abs(offsetMins) % 60).padStart(2, '0');
  return `${sign}${absH}:${absM}`;
}

function nextDayIso(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function buildEventResource(
  assignment: ParsedAssignment,
  contentHash: string,
  eventDurationMinutes: number,
): CalendarEventResource {
  const summary = assignment.courseName
    ? `[${assignment.courseName}] ${assignment.title}`
    : assignment.title;

  const description =
    `${assignment.description}${assignment.description ? '\n\n' : ''}קישור למטלה: ${assignment.url}`;

  let start: CalendarEventResource['start'];
  let end: CalendarEventResource['end'];

  if (assignment.hasTime && assignment.dueTimestamp) {
    const dueTs = assignment.dueTimestamp;
    const startTs = dueTs - eventDurationMinutes * 60;
    start = { dateTime: toRfc3339Jerusalem(startTs), timeZone: 'Asia/Jerusalem' };
    end = { dateTime: toRfc3339Jerusalem(dueTs), timeZone: 'Asia/Jerusalem' };
  } else {
    start = { date: assignment.dueDateIso };
    end = { date: nextDayIso(assignment.dueDateIso) };
  }

  return {
    summary,
    description,
    start,
    end,
    extendedProperties: {
      private: {
        moodleSource: MAMA_SOURCE,
        moodleId: assignment.cmid,
        contentHash,
      },
    },
  };
}

async function findExistingEvent(
  cmid: string,
): Promise<{ id: string; summary?: string; contentHash: string } | null> {
  const url = new URL(`${BASE}/calendars/${encodeURIComponent(CALENDAR_ID)}/events`);
  url.searchParams.set('privateExtendedProperty', `moodleId=${cmid}`);
  url.searchParams.set('showDeleted', 'false');
  url.searchParams.set('maxResults', '5');
  url.searchParams.set('fields', 'items(id,summary,extendedProperties)');

  const res = await fetchWithGoogleAuth(url.toString());
  if (!res.ok) return null;

  const json = (await res.json()) as {
    items?: Array<{
      id: string;
      summary?: string;
      extendedProperties?: { private?: { contentHash?: string } };
    }>;
  };

  const item = json.items?.[0];
  if (!item) return null;

  return {
    id: item.id,
    summary: item.summary,
    contentHash: item.extendedProperties?.private?.contentHash ?? '',
  };
}

/**
 * Syncs one assignment to Google Calendar.
 * With renameOnly, never creates an event and only fixes the title of an
 * existing one (used for past assignments).
 * @returns action taken: 'created' | 'updated' | 'skipped' | 'error'
 */
export async function syncCalendarEvent(
  assignment: ParsedAssignment,
  eventDurationMinutes: number,
  options: { renameOnly?: boolean } = {},
): Promise<SyncItemAction> {
  try {
    const contentHash = buildContentHash(assignment);
    const existing = await findExistingEvent(assignment.cmid);
    const resource = buildEventResource(assignment, contentHash, eventDurationMinutes);

    const eventUrl = existing
      ? `${BASE}/calendars/${encodeURIComponent(CALENDAR_ID)}/events/${encodeURIComponent(existing.id)}`
      : '';
    // Only treat the title as changed when Google returned one to compare
    const titleChanged = existing?.summary !== undefined && existing.summary !== resource.summary;

    if (options.renameOnly) {
      if (!existing || !titleChanged) return 'skipped';
      const res = await fetchWithGoogleAuth(eventUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: resource.summary }),
      });
      return res.ok ? 'updated' : 'error';
    }

    if (!existing) {
      // POST new event
      const res = await fetchWithGoogleAuth(
        `${BASE}/calendars/${encodeURIComponent(CALENDAR_ID)}/events`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(resource),
        },
      );
      return res.ok ? 'created' : 'error';
    }

    // Skip only when nothing changed, including the title shown in Google
    if (existing.contentHash === contentHash && !titleChanged) {
      return 'skipped';
    }

    // PATCH existing event
    const res = await fetchWithGoogleAuth(eventUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(resource),
    });
    return res.ok ? 'updated' : 'error';
  } catch (err) {
    console.error('[MAMA Sync] Calendar sync error for', assignment.cmid, err);
    return 'error';
  }
}
