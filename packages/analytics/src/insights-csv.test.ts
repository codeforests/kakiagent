/** `insightsCsv` (FEAT-066 AC-10, D8): long format, BOM, CRLF, aggregates only. */
import type { AnalyticsView } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { csvCell, insightsCsv, insightsCsvFileName } from './insights-csv.js';

const view: AnalyticsView = {
  scope: 'business',
  generatedAt: '2031-03-12T04:00:00.000Z',
  range: { from: '2031-03-09', to: '2031-03-10', days: 2, bucket: 'day' },
  trend: {
    buckets: ['2031-03-09', '2031-03-10'],
    channels: [
      { channel: 'widget', total: 3, counts: [1, 2] },
      { channel: 'email', total: 0, counts: [0, 0] },
      { channel: 'telegram', total: 1, counts: [0, 1] },
    ],
    total: 4,
  },
  topQuestions: [
    { factId: '00000000-0000-4000-8000-000000000001', label: '=Cake, "big"', answers: 2 },
  ],
  unanswered: {
    asks: 3,
    ungrouped: 1,
    byReason: { unavailable: 1, unsure: 1, escalated: 1 },
    topics: [
      {
        correctionId: '00000000-0000-4000-8000-000000000002',
        question: 'MARKER-QUESTION do you deliver?',
        asks: 2,
        open: true,
      },
    ],
  },
  conversion: {
    conversations: 4,
    withLead: 1,
    byChannel: [{ channel: 'widget', conversations: 3, withLead: 1 }],
  },
  responseTimes: {
    ai: { count: 2, medianSeconds: 3, p90Seconds: null },
    staff: { count: 0, medianSeconds: null, p90Seconds: null, unanswered: 1 },
  },
  feedback: { thumbsDown: 1, conversations: 1 },
  approvals: {
    created: 2,
    pending: 0,
    approved: 1,
    editedApproved: 0,
    rejected: 1,
    expired: 0,
    undeliverable: 0,
    meanDecideSeconds: 60,
    medianDecideSeconds: 60,
    editChanges: [{ change: 'price', count: 1 }],
    latestReasons: [
      {
        status: 'rejected',
        reason: 'MARKER-REASON too cheap',
        decidedAt: '2031-03-10T04:00:00.000Z',
      },
    ],
  },
};

describe('insightsCsv', () => {
  it('writes BOM, CRLF, the header and one row per figure', () => {
    const csv = insightsCsv(view);
    expect(csv.startsWith('\uFEFFsection,metric,dimension,period_start,value\r\n')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    const rows = csv.slice(1).trimEnd().split('\r\n');
    expect(rows).toContain('trend,conversations,widget,2031-03-10,2');
    expect(rows).toContain('trend,total,all,,4');
    expect(rows).toContain('unanswered,asks,unsure,,1');
    expect(rows).toContain('response_times,ai_p90_seconds,all,,');
    expect(rows).toContain('approvals,edit_change,price,,1');
    expect(rows).toContain(`top_questions,answers,"'=Cake, ""big""",,2`);
  });

  it('never writes visitor question or staff reason text', () => {
    const csv = insightsCsv(view);
    expect(csv).not.toContain('MARKER-QUESTION');
    expect(csv).not.toContain('MARKER-REASON');
  });

  it('omits null sections', () => {
    const own = insightsCsv({
      ...view,
      scope: 'own',
      topQuestions: null,
      unanswered: null,
      conversion: null,
      feedback: null,
      approvals: null,
      responseTimes: { ...view.responseTimes, ai: null },
    });
    for (const s of [
      'top_questions',
      'unanswered',
      'conversion',
      'feedback',
      'approvals',
      'ai_count',
    ]) {
      expect(own).not.toContain(`\r\n${s},`);
    }
    expect(own).toContain('staff_unanswered');
  });

  it('prefixes formula cells and names the file by range', () => {
    expect(csvCell('=SUM(1)')).toBe("'=SUM(1)");
    for (const s of ['+1', '-1', '@x', '\tx']) expect(csvCell(s).includes(`'${s[0]}`)).toBe(true);
    expect(csvCell(null)).toBe('');
    expect(insightsCsvFileName({ from: '2031-03-01', to: '2031-03-10' })).toBe(
      'insights-2031-03-01-to-2031-03-10.csv',
    );
  });
});
