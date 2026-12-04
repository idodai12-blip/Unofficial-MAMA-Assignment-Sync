import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  extractSesskey,
  parseCalendarBlock,
  cleanAssignmentTitle,
  mergeAndDeduplicate,
} from '../src/content/parser';

// Load the anonymized dashboard fixture once
const SAMPLE_HTML = fs.readFileSync(
  path.join(process.cwd(), 'tests', 'fixtures', 'dashboard.html'),
  'utf-8',
);

function getDoc(html: string = SAMPLE_HTML): Document {
  const dom = new JSDOM(html, { url: 'https://mama.mta.ac.il/my/' });
  return dom.window.document;
}

// ─── extractSesskey ───────────────────────────────────────────────────────────

describe('extractSesskey', () => {
  it('extracts sesskey from M.cfg inline script', () => {
    const doc = getDoc();
    const key = extractSesskey(doc);
    expect(key).toBe('FAKEsesskey01');
  });

  it('extracts sesskey from input[name="sesskey"]', () => {
    const html = `<html><body><input name="sesskey" value="abc123" /></body></html>`;
    const doc = getDoc(html);
    expect(extractSesskey(doc)).toBe('abc123');
  });

  it('returns null when no sesskey present', () => {
    const html = `<html><body><p>No key here</p></body></html>`;
    const doc = getDoc(html);
    expect(extractSesskey(doc)).toBeNull();
  });
});

// ─── cleanAssignmentTitle ─────────────────────────────────────────────────────

describe('cleanAssignmentTitle', () => {
  it('strips single-quote Hebrew prefix', () => {
    expect(cleanAssignmentTitle("יש להגיש את 'תרגיל 2'")).toBe('תרגיל 2');
  });

  it('strips double-quote Hebrew prefix', () => {
    expect(cleanAssignmentTitle('יש להגיש את "תרגיל 2"')).toBe('תרגיל 2');
  });

  it('strips HTML-entity quotes', () => {
    // &#39; decodes to apostrophe in real page
    expect(cleanAssignmentTitle("יש להגיש את 'תרגיל 1 - הגשה עד ה-6.11.26'"))
      .toBe('תרגיל 1 - הגשה עד ה-6.11.26');
  });

  it('leaves non-prefixed title unchanged', () => {
    expect(cleanAssignmentTitle('Final Project')).toBe('Final Project');
  });

  it('handles Unicode quote characters', () => {
    expect(cleanAssignmentTitle('יש להגיש את \u2018Title Here\u2019')).toBe('Title Here');
  });
});

// ─── parseCalendarBlock ────────────────────────────────────────────────────────

describe('parseCalendarBlock', () => {
  const doc = getDoc();

  it('extracts mod_assign due items (default options)', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    expect(events.length).toBeGreaterThanOrEqual(6);
    expect(events.every((e) => e.component === 'mod_assign')).toBe(true);
    expect(events.every((e) => e.eventType === 'due')).toBe(true);
  });

  it('every event has a valid cmid', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    for (const ev of events) {
      expect(ev.cmid).toMatch(/^\d+$/);
    }
  });

  it('every event has a valid YYYY-MM-DD dueDateIso', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    for (const ev of events) {
      expect(ev.dueDateIso).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('every event has a valid URL', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    for (const ev of events) {
      expect(ev.url).toContain('mama.mta.ac.il/mod/assign/view.php?id=');
    }
  });

  it('assigns a cleaned title for Hebrew prefix events', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    // Titles should not start with "יש להגיש את"
    for (const ev of events) {
      expect(ev.title).not.toMatch(/^יש להגיש את/);
    }
  });

  it('extracts event IDs', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    const withId = events.filter((e) => e.eventId);
    expect(withId.length).toBeGreaterThan(0);
  });

  it('assigns source = "calendar" for all events', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    expect(events.every((e) => e.source === 'calendar')).toBe(true);
  });

  it('includes mod_quiz close events when includeQuizzes is true', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: true });
    const quizEvents = events.filter((e) => e.component === 'mod_quiz');
    expect(quizEvents.length).toBeGreaterThan(0);
    expect(quizEvents.every((e) => e.eventType === 'close')).toBe(true);
  });

  it('does NOT include mod_quiz open events even when includeQuizzes is true', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: true });
    const openQuiz = events.filter(
      (e) => e.component === 'mod_quiz' && e.eventType === 'open',
    );
    expect(openQuiz.length).toBe(0);
  });

  it('extracts known event: תרגיל 1 on 2026-11-06 with cmid=1001', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    const ev = events.find((e) => e.cmid === '1001');
    expect(ev).toBeDefined();
    expect(ev!.dueDateIso).toBe('2026-11-06');
    expect(ev!.eventId).toBe('501');
    expect(ev!.title).toBe('תרגיל 1 - הגשה עד ה-6.11.26');
  });

  it('extracts known event: תרגיל 2 on 2026-11-09 with cmid=1002', () => {
    const events = parseCalendarBlock(doc, { includeQuizzes: false });
    const ev = events.find((e) => e.cmid === '1002');
    expect(ev).toBeDefined();
    expect(ev!.dueDateIso).toBe('2026-11-09');
    expect(ev!.eventId).toBe('502');
  });
});

// ─── mergeAndDeduplicate ──────────────────────────────────────────────────────

describe('mergeAndDeduplicate', () => {
  it('deduplicates by cmid, keeping calendar event as base', () => {
    const cal = [
      {
        cmid: '100',
        eventId: 'e1',
        component: 'mod_assign' as const,
        eventType: 'due',
        rawTitle: 'Title',
        title: 'Title',
        url: 'https://mama.mta.ac.il/mod/assign/view.php?id=100',
        dueDateIso: '2026-11-10',
        hasTime: false,
        source: 'calendar' as const,
      },
    ];
    const timeline = [
      {
        cmid: '100',
        component: 'mod_assign' as const,
        eventType: 'due',
        rawTitle: 'Title',
        title: 'Title',
        url: 'https://mama.mta.ac.il/mod/assign/view.php?id=100',
        dueDateIso: '2026-11-10',
        dueTimestamp: 1794348000,
        hasTime: true,
        source: 'timeline' as const,
      },
    ];

    const merged = mergeAndDeduplicate(cal, timeline);
    expect(merged).toHaveLength(1);
    // Should pick up the timeline's time info
    expect(merged[0].hasTime).toBe(true);
    expect(merged[0].dueTimestamp).toBe(1794348000);
  });

  it('adds timeline events not in calendar', () => {
    const cal = [
      {
        cmid: '100',
        eventId: 'e1',
        component: 'mod_assign' as const,
        eventType: 'due',
        rawTitle: 'A',
        title: 'A',
        url: 'https://mama.mta.ac.il/mod/assign/view.php?id=100',
        dueDateIso: '2026-11-10',
        hasTime: false,
        source: 'calendar' as const,
      },
    ];
    const timeline = [
      {
        cmid: '200',
        component: 'mod_assign' as const,
        eventType: 'due',
        rawTitle: 'B',
        title: 'B',
        url: 'https://mama.mta.ac.il/mod/assign/view.php?id=200',
        dueDateIso: '2026-12-05',
        dueTimestamp: 1797264000,
        hasTime: true,
        source: 'timeline' as const,
      },
    ];

    const merged = mergeAndDeduplicate(cal, timeline);
    expect(merged).toHaveLength(2);
  });
});
