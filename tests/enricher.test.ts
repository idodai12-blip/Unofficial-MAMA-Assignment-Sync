import { describe, it, expect, vi, beforeEach } from 'vitest';
import { htmlToPlainText, cleanCourseName } from '../src/content/enricher';

// ─── htmlToPlainText ──────────────────────────────────────────────────────────

describe('htmlToPlainText', () => {
  it('converts simple paragraph to text', () => {
    const html = '<p>Hello world</p>';
    expect(htmlToPlainText(html).trim()).toBe('Hello world');
  });

  it('converts <br> to newlines', () => {
    const html = 'Line one<br>Line two<br>Line three';
    const text = htmlToPlainText(html);
    expect(text).toContain('\n');
    expect(text).toContain('Line one');
    expect(text).toContain('Line two');
  });

  it('includes link text and URL', () => {
    const html = '<a href="https://example.com">Click here</a>';
    const text = htmlToPlainText(html);
    expect(text).toContain('Click here');
    expect(text).toContain('https://example.com');
  });

  it('strips HTML tags and preserves text', () => {
    const html = '<div><strong>Bold</strong> and <em>italic</em></div>';
    const text = htmlToPlainText(html).trim();
    expect(text).toContain('Bold');
    expect(text).toContain('italic');
  });

  it('handles empty string', () => {
    expect(htmlToPlainText('')).toBe('');
  });

  it('collapses multiple blank lines', () => {
    const html = '<p>Para 1</p><p></p><p></p><p>Para 2</p>';
    const text = htmlToPlainText(html);
    // Should not have more than 2 consecutive newlines
    expect(text).not.toMatch(/\n{3,}/);
  });
});

// ─── cleanCourseName ──────────────────────────────────────────────────────────

describe('cleanCourseName', () => {
  it('strips "ID - " prefix and lecture suffix', () => {
    expect(cleanCourseName('12111401 - אלגברה ליניארית 2 שיעור')).toBe('אלגברה ליניארית 2');
  });

  it('drops schedule info after the course name', () => {
    expect(cleanCourseName('96002701 - Hacking Tech English- Wednesday - 19:00-20:30')).toBe(
      'Hacking Tech English',
    );
  });

  it('drops a suffix like מאוחד', () => {
    expect(cleanCourseName('13111323 - חישוביות - מאוחד')).toBe('חישוביות');
  });

  it('handles "ID | name" format', () => {
    expect(cleanCourseName("14220303 | ג'אווה - Guess Market| א' 16:15 - 20")).toBe("ג'אווה");
  });

  it('keeps hyphenated words intact', () => {
    expect(cleanCourseName('12345 - Pre-Calculus - Monday')).toBe('Pre-Calculus');
  });

  it('leaves names without an ID untouched', () => {
    expect(cleanCourseName('Intro to CS')).toBe('Intro to CS');
  });

  it('handles undefined', () => {
    expect(cleanCourseName(undefined)).toBeUndefined();
  });
});
