import type { MoodleComponent, RawDashboardEvent } from '../types/assignment';

/** Extracts the Moodle sesskey from the page document. */
export function extractSesskey(doc: Document): string | null {
  // 1. Input field (edit-mode form, timezone form)
  const input = doc.querySelector<HTMLInputElement>('input[name="sesskey"]');
  if (input?.value) return input.value;

  // 2. M.cfg inline script: "sesskey":"TM0Y4trVJv"
  const scripts = Array.from(doc.querySelectorAll('script'));
  for (const script of scripts) {
    const text = script.textContent ?? '';
    const match = text.match(/"sesskey"\s*:\s*"([^"]+)"/);
    if (match) return match[1];
  }

  return null;
}

/** Extracts cmid from a Moodle mod URL like /mod/assign/view.php?id=31469 */
function extractCmid(url: string): string | null {
  const match = url.match(/[?&]id=(\d+)/);
  return match ? match[1] : null;
}

/**
 * Strips Moodle Hebrew submission prefix: יש להגיש את '...' or "..."
 * Returns the inner assignment title or the raw string if no match.
 */
export function cleanAssignmentTitle(raw: string): string {
  // Match: יש להגיש את 'Title' or "Title" (with or without Unicode quotes)
  const match = raw.match(/^יש להגיש את\s+['"'\u2018\u201c\u201d](.*)['"'\u2019\u201d]$/u);
  if (match) return match[1].trim();
  return raw.trim();
}

interface ParseOptions {
  includeQuizzes: boolean;
}

/**
 * Builds a YYYY-MM-DD string from year/month/day numbers,
 * zero-padded (Asia/Jerusalem local date).
 */
function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parses the לוח-שנה (block_calendar_month) block.
 * Returns one RawDashboardEvent per discovered event-item.
 */
export function parseCalendarBlock(
  doc: Document,
  options: ParseOptions,
): RawDashboardEvent[] {
  const results: RawDashboardEvent[] = [];

  // The calendar block: section[data-block="calendar_month"]
  // Each calendar day is a td[data-region="day"] containing
  // a[data-action="view-day-link"] with data-year/month/day,
  // and li[data-region="event-item"] children.
  const days = doc.querySelectorAll<HTMLElement>(
    '[data-block="calendar_month"] td[data-region="day"]',
  );

  for (const dayEl of days) {
    // Date from the view-day-link anchor
    const dayLink = dayEl.querySelector<HTMLElement>('a[data-action="view-day-link"]');
    if (!dayLink) continue;

    const year = parseInt(dayLink.dataset['year'] ?? '0', 10);
    const month = parseInt(dayLink.dataset['month'] ?? '0', 10);
    const day = parseInt(dayLink.dataset['day'] ?? '0', 10);
    if (!year || !month || !day) continue;

    const dueDateIso = isoDate(year, month, day);

    const eventItems = dayEl.querySelectorAll<HTMLElement>('li[data-region="event-item"]');
    for (const item of eventItems) {
      const component = item.dataset['eventComponent'] as MoodleComponent | undefined;
      const eventType = item.dataset['eventEventtype'] ?? '';

      if (!component) continue;

      const isAssign = component === 'mod_assign' && eventType === 'due';
      const isQuiz = component === 'mod_quiz' && eventType === 'close';

      if (!isAssign && !(options.includeQuizzes && isQuiz)) continue;

      const anchor = item.querySelector<HTMLAnchorElement>('a[data-event-id]');
      if (!anchor) continue;

      const eventId = anchor.dataset['eventId'];
      const href = anchor.href || anchor.getAttribute('href') || '';
      const rawTitle =
        anchor.title ||
        item.querySelector('.eventname')?.textContent?.trim() ||
        anchor.textContent?.trim() ||
        '';

      const cmid = extractCmid(href);
      if (!cmid) continue;

      results.push({
        cmid,
        eventId: eventId || undefined,
        component,
        eventType,
        rawTitle,
        title: cleanAssignmentTitle(rawTitle),
        url: href,
        dueDateIso,
        hasTime: false,
        source: 'calendar',
      });
    }
  }

  return results;
}

/**
 * Parses the ממתין לביצוע (block_timeline) block after hydration.
 * This block loads asynchronously; call after MutationObserver signals content.
 */
export function parseTimelineBlock(
  doc: Document,
  options: ParseOptions,
): RawDashboardEvent[] {
  const results: RawDashboardEvent[] = [];

  // Timeline content is in [data-region="event-list-content"]
  const container = doc.querySelector('[data-region="event-list-content"]');
  if (!container) return results;

  // Each event link: a[href*="/mod/assign/"] or a[href*="/mod/quiz/"]
  const anchors = container.querySelectorAll<HTMLAnchorElement>('a[href]');

  for (const anchor of anchors) {
    const href = anchor.href || anchor.getAttribute('href') || '';

    let component: MoodleComponent | null = null;
    if (href.includes('/mod/assign/')) {
      component = 'mod_assign';
    } else if (href.includes('/mod/quiz/') && options.includeQuizzes) {
      component = 'mod_quiz';
    }
    if (!component) continue;

    const cmid = extractCmid(href);
    if (!cmid) continue;

    // Try to find a date near the anchor
    const eventItem = anchor.closest<HTMLElement>('[data-region="event-item"]') ||
      anchor.closest<HTMLElement>('[data-region="event-list-item"]') ||
      anchor.parentElement;

    // Try to get the data-event-id from the item or anchor
    const eventId =
      eventItem?.dataset['eventId'] ||
      anchor.dataset['eventId'] ||
      anchor.dataset['eventid'] ||
      undefined;

    // Look for a date stamp in a sibling or parent
    // Timeline renders dates in [data-region="day-label"] or similar
    let dueDateIso = '';
    let dueTimestamp: number | undefined;
    let hasTime = false;

    // Try to extract from data attributes on a containing group
    const dateGroup = anchor.closest<HTMLElement>('[data-event-starttime]') ||
      eventItem?.closest<HTMLElement>('[data-event-starttime]');
    if (dateGroup?.dataset['eventStarttime']) {
      const ts = parseInt(dateGroup.dataset['eventStarttime'], 10);
      if (!isNaN(ts)) {
        dueTimestamp = ts;
        hasTime = true;
        const d = new Date(ts * 1000);
        // Convert to Asia/Jerusalem date string
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Jerusalem',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(d);
        const y = parts.find((p) => p.type === 'year')?.value ?? '';
        const mo = parts.find((p) => p.type === 'month')?.value ?? '';
        const da = parts.find((p) => p.type === 'day')?.value ?? '';
        dueDateIso = `${y}-${mo}-${da}`;
      }
    }

    if (!dueDateIso) {
      // Try nearest day-label parent  
      const dayLabel = anchor.closest<HTMLElement>('[data-event-timestamp]');
      if (dayLabel?.dataset['eventTimestamp']) {
        const ts = parseInt(dayLabel.dataset['eventTimestamp'], 10);
        if (!isNaN(ts)) {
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
          dueDateIso = `${y}-${mo}-${da}`;
        }
      }
    }

    if (!dueDateIso) continue; // Can't determine date; skip

    const rawTitle = anchor.textContent?.trim() || '';
    const eventType = component === 'mod_quiz' ? 'close' : 'due';

    results.push({
      cmid,
      eventId: eventId || undefined,
      component,
      eventType,
      rawTitle,
      title: cleanAssignmentTitle(rawTitle),
      url: href,
      courseName: undefined,
      dueDateIso,
      dueTimestamp,
      hasTime,
      source: 'timeline',
    });
  }

  return results;
}

/**
 * Merges calendar + timeline events, deduplicating by cmid.
 * Calendar events take precedence (server-rendered) but timeline may add
 * more accurate time info (dueTimestamp / hasTime).
 */
export function mergeAndDeduplicate(
  calendarEvents: RawDashboardEvent[],
  timelineEvents: RawDashboardEvent[],
): RawDashboardEvent[] {
  const map = new Map<string, RawDashboardEvent>();

  for (const ev of calendarEvents) {
    map.set(ev.cmid, ev);
  }

  for (const ev of timelineEvents) {
    const existing = map.get(ev.cmid);
    if (!existing) {
      map.set(ev.cmid, ev);
    } else {
      // Merge: take timeline's time info if available
      if (ev.hasTime && !existing.hasTime) {
        map.set(ev.cmid, {
          ...existing,
          dueTimestamp: ev.dueTimestamp,
          hasTime: true,
        });
      }
      // Also merge courseName if timeline has it and calendar doesn't
      if (ev.courseName && !existing.courseName) {
        const current = map.get(ev.cmid)!;
        map.set(ev.cmid, { ...current, courseName: ev.courseName });
      }
    }
  }

  return Array.from(map.values());
}
