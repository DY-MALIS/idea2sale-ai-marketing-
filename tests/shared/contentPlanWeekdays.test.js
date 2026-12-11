import { describe, expect, it } from 'vitest';
import { anchorWeeklyContentPlanRows, contentPlanSpreadsheetCellText, dateForWeeklyPlanDay } from '../../shared/contentPlanWeekdays.js';

describe('weekly Content Plan dates', () => {
  const now = new Date('2026-12-11T04:00:00Z');

  it('maps Khmer weekday rows to the next Bangkok week, with one video on each chosen day', () => {
    const input = [
      'ថ្ងៃ,ប្រធានបទ,Format,Facebook,TikTok,YouTube,Telegram',
      'ចន្ទ,AI leaders,Poster,21:00,,,21:00',
      'ចន្ទ,AI news,Poster,21:00,,,21:00',
      'អង្គារ,AI prompts,Video,21:00,21:00,21:00,21:00',
      'ពុធ,DG Chat,Video,21:00,21:00,21:00,21:00',
      'ព្រហស្បតិ៍,Future of work,Poster,21:00,,,21:00',
      'សុក្រ,Workshop,Photo album,21:00,,,21:00',
      'សៅរ៍,AI tips,Infographic,21:00,21:00,,21:00',
      'អាទិត្យ,Podcast,Video,21:00,21:00,21:00,21:00',
    ].join('\n');
    const dated = anchorWeeklyContentPlanRows(input, now);
    expect(dated).toContain('2026-12-14 ចន្ទ,AI leaders,Poster,21:00');
    expect(dated).toContain('2026-12-15 អង្គារ,AI prompts,Video,21:00');
    expect(dated).toContain('2026-12-16 ពុធ,DG Chat,Video,21:00');
    expect(dated).toContain('2026-12-20 អាទិត្យ,Podcast,Video,21:00');
    expect(dated).not.toContain('2026-12-31');
  });

  it('preserves explicit dates and converts Excel time-only cells to clock times', () => {
    expect(dateForWeeklyPlanDay('សុក្រ', now)).toBe('2026-12-18');
    expect(anchorWeeklyContentPlanRows('2026-12-12,Topic,Video,21:00', now)).toBe('2026-12-12,Topic,Video,21:00');
    expect(contentPlanSpreadsheetCellText(new Date('1899-12-30T21:00:00Z'))).toBe('21:00');
  });
});
