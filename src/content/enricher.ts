import type { ParsedAssignment, RawDashboardEvent } from '../types/assignment';

/** Cache TTL for enrichment results (10 minutes) */
const CACHE_TTL_MS = 10 * 60 * 1000;

interface CacheEntry {
  data: EnrichmentData;
  expiresAt: number;
}

interface EnrichmentData {
  dueTimestamp?: number;
  hasTime: boolean;
  description: string;
  courseName?: string;
  dueDateIso?: string;
}

interface MoodleCalendarEvent {
  id: number;
  timesort: number;
  timestart: number;
  description: string;
  course?: { fullname?: string };
  modulename?: string;
}

interface MoodleAjaxResponse {
  data?: {
    event?: MoodleCalendarEvent;
  };
  error?: boolean;
}

/**
 * Reduce a Moodle course full name to just the course name.
 * 1. Strip the leading course ID ("12111401 - " or "14220303 | ").
 * 2. Keep only the first segment before the next separator, which drops
 *    schedule info and suffixes ("Hacking Tech English- Wednesday - 19:00" →
 *    "Hacking Tech English", "חישוביות - מאוחד" → "חישוביות").
 *    A separator is -, –, — or | with whitespace on at least one side, so
 *    hyphenated words like "Pre-Calculus" stay intact.
 * 3. Drop a trailing "שיעור" (lecture) suffix.
 * Falls back to the original string if cleaning would leave nothing.
 */
export function cleanCourseName(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const original = name.trim();
  const withoutId = original.replace(/^\d+\s*[-–—|]\s*/, '');
  const firstSegment = withoutId.split(/\s+[-–—|]\s*|\s*[-–—|]\s+/)[0] ?? '';
  const cleaned = firstSegment.replace(/\s+שיעור$/, '').trim();
  return cleaned || original || undefined;
}

/** Convert timestamp (seconds) to Asia/Jerusalem YYYY-MM-DD */
function timestampToIsoDate(ts: number): string {
  const d = new Date(ts * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const y = parts.find((p) => p.type === 'year')?.value ?? '';
  const mo = parts.find((p) => p.type === 'month')?.value ?? '';
  const da = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${y}-${mo}-${da}`;
}

/** Checks if a timestamp represents a meaningful time (not midnight exactly) */
function hasRealTime(ts: number): boolean {
  const d = new Date(ts * 1000);
  // Check if hours or minutes are non-zero in Jerusalem time
  const timeStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  return timeStr !== '00:00';
}

/** Convert HTML description to clean plain text */
export function htmlToPlainText(html: string): string {
  if (!html) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Convert <br>, <p>, <div>, <li> to newlines
  for (const br of doc.querySelectorAll('br')) {
    br.replaceWith('\n');
  }
  for (const el of doc.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6')) {
    el.prepend('\n');
    el.append('\n');
  }

  // Replace links with text + URL
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = a.href;
    const text = a.textContent?.trim() ?? '';
    if (href && text && href !== text) {
      a.replaceWith(`${text} (${href})`);
    }
  }

  let text = doc.body.textContent ?? '';
  // Collapse multiple blank lines
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

/** Fetch enrichment via Moodle core_calendar_get_calendar_event_by_id AJAX */
async function fetchViaCalendarApi(
  eventId: string,
  sesskey: string,
): Promise<EnrichmentData | null> {
  const url = `https://mama.mta.ac.il/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_calendar_get_calendar_event_by_id`;
  const body = JSON.stringify([
    {
      index: 0,
      methodname: 'core_calendar_get_calendar_event_by_id',
      args: { eventid: parseInt(eventId, 10) },
    },
  ]);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body,
    });
    if (!res.ok) return null;

    const json = (await res.json()) as MoodleAjaxResponse[];
    const item = json[0];
    if (!item || item.error) return null;

    const event = item.data?.event;
    if (!event) return null;

    const ts = event.timesort ?? event.timestart;
    const hasTime = ts ? hasRealTime(ts) : false;

    return {
      dueTimestamp: ts || undefined,
      hasTime,
      description: htmlToPlainText(event.description ?? ''),
      courseName: event.course?.fullname,
      dueDateIso: ts ? timestampToIsoDate(ts) : undefined,
    };
  } catch {
    return null;
  }
}

/** Fallback: fetch and parse the assignment page directly */
async function fetchViaAssignPage(url: string): Promise<EnrichmentData | null> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return null;

    const html = await res.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    // Description: .activity-description or #intro or .box.generalbox
    const descEl =
      doc.querySelector('.activity-description') ||
      doc.querySelector('#intro') ||
      doc.querySelector('.box.generalbox');
    const description = descEl ? htmlToPlainText(descEl.innerHTML) : '';

    // Course name from breadcrumb or h1
    const breadcrumb = doc.querySelector(
      '.breadcrumb-item:nth-last-child(2) a, .breadcrumb li:nth-last-child(2) a',
    );
    const courseName =
      breadcrumb?.textContent?.trim() ||
      doc.querySelector('.page-header-headings h1')?.textContent?.trim() ||
      undefined;

    // Due date/time from submission info table
    // Look for row containing "מועד הגשה" or "Due date"
    let dueTimestamp: number | undefined;
    let hasTime = false;
    let dueDateIso: string | undefined;

    const rows = doc.querySelectorAll('tr');
    for (const row of rows) {
      const cells = row.querySelectorAll('td, th');
      const label = cells[0]?.textContent?.trim() ?? '';
      if (/מועד הגשה|due date/i.test(label) && cells[1]) {
        const dateText = cells[1].textContent?.trim() ?? '';
        // Try to parse: "Thursday, 6 November 2026, 11:55 PM" or similar
        const parsed = Date.parse(dateText);
        if (!isNaN(parsed)) {
          dueTimestamp = Math.floor(parsed / 1000);
          hasTime = true;
          dueDateIso = timestampToIsoDate(dueTimestamp);
        }
        break;
      }
    }

    return { dueTimestamp, hasTime, description, courseName, dueDateIso };
  } catch {
    return null;
  }
}

/** Load enrichment cache from chrome.storage.local */
async function loadCache(): Promise<Map<string, CacheEntry>> {
  try {
    const result = await chrome.storage.local.get('enrichmentCache');
    const raw = result['enrichmentCache'] as Record<string, CacheEntry> | undefined;
    if (!raw) return new Map();
    return new Map(Object.entries(raw));
  } catch {
    return new Map();
  }
}

/** Save enrichment cache to chrome.storage.local */
async function saveCache(cache: Map<string, CacheEntry>): Promise<void> {
  try {
    const obj: Record<string, CacheEntry> = {};
    const now = Date.now();
    for (const [k, v] of cache) {
      if (v.expiresAt > now) obj[k] = v; // Drop expired entries
    }
    await chrome.storage.local.set({ enrichmentCache: obj });
  } catch {
    // Non-fatal
  }
}

/**
 * Enriches an array of raw dashboard events with descriptions, exact times,
 * and course names. Uses a 10-minute chrome.storage.local cache.
 *
 * @param events - Raw events parsed from the dashboard
 * @param sesskey - Moodle sesskey for AJAX calls
 * @param forceRefresh - If true, bypass cache
 */
export async function enrichEvents(
  events: RawDashboardEvent[],
  sesskey: string,
  forceRefresh: boolean = false,
): Promise<ParsedAssignment[]> {
  const cache = forceRefresh ? new Map<string, CacheEntry>() : await loadCache();
  const now = Date.now();
  const results: ParsedAssignment[] = [];
  let cacheModified = false;

  for (const event of events) {
    const cacheKey = `enrich:${event.cmid}`;
    const cached = cache.get(cacheKey);

    let enrichment: EnrichmentData;

    if (cached && cached.expiresAt > now && !forceRefresh) {
      enrichment = cached.data;
    } else {
      // Try AJAX first (if we have an eventId)
      let data: EnrichmentData | null = null;
      if (event.eventId) {
        data = await fetchViaCalendarApi(event.eventId, sesskey);
      }

      // Fallback to page scrape
      if (!data || (!data.description && !data.dueTimestamp)) {
        const fallback = await fetchViaAssignPage(event.url);
        if (fallback) {
          data = {
            dueTimestamp: data?.dueTimestamp ?? fallback.dueTimestamp,
            hasTime: data?.hasTime ?? fallback.hasTime,
            description: data?.description || fallback.description,
            courseName: data?.courseName ?? fallback.courseName,
            dueDateIso: data?.dueDateIso ?? fallback.dueDateIso,
          };
        }
      }

      enrichment = data ?? { hasTime: false, description: '' };
      cache.set(cacheKey, { data: enrichment, expiresAt: now + CACHE_TTL_MS });
      cacheModified = true;
    }

    results.push({
      cmid: event.cmid,
      eventId: event.eventId,
      component: event.component,
      rawTitle: event.rawTitle,
      title: event.title,
      courseName: cleanCourseName(enrichment.courseName ?? event.courseName),
      url: event.url,
      dueDateIso: enrichment.dueDateIso ?? event.dueDateIso,
      dueTimestamp: enrichment.dueTimestamp ?? event.dueTimestamp,
      hasTime: enrichment.hasTime || event.hasTime,
      description: enrichment.description,
    });
  }

  if (cacheModified) await saveCache(cache);
  return results;
}
