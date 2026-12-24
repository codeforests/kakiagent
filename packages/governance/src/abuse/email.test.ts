import { describe, expect, it } from 'vitest';
import { alertEmailText } from './email.js';

const RUNBOOK = 'https://example.test/runbook.md';
const links = { consoleUrl: 'http://console.test/', runbookUrl: RUNBOOK };
const incidentId = '00000000-0000-4000-8000-000000000003';

describe('alertEmailText: incident alerts (FEAT-072 §5.4, AC-10)', () => {
  it('a due alert names the deadline in SGT, links the incident and the runbook', () => {
    const t = alertEmailText(
      {
        kind: 'incident_notice_due',
        tenant_name: 'Kaki Bakery',
        detail: {
          incidentId,
          ref: 'INC-2026-004',
          confirmedAt: '2026-12-24T02:00:00.000Z',
          dueAt: '2026-12-25T02:00:00.000Z',
        },
      },
      links,
    );
    expect(t.subject).toBe('Incident INC-2026-004: notice to Kaki Bakery due by 25 Dec, 10:00 SGT');
    expect(t.lines).toContain(`Open the incident: http://console.test/incidents/${incidentId}`);
    expect(t.lines).toContain(`Runbook: ${RUNBOOK}`);
  });

  it('a failed alert carries the attempts and the runbook', () => {
    const t = alertEmailText(
      {
        kind: 'incident_notice_failed',
        tenant_name: 'Kaki Bakery',
        detail: { incidentId, ref: 'INC-2026-004', attempts: 30 },
      },
      links,
    );
    expect(t.subject).toContain('could not be sent');
    expect(t.lines[0]).toContain('30 attempts');
    expect(t.lines).toContain(`Runbook: ${RUNBOOK}`);
  });

  it('abuse alerts are unchanged (no runbook line)', () => {
    const t = alertEmailText(
      {
        kind: 'conversation_limit',
        tenant_name: 'Kaki Bakery',
        detail: { hour: '2026-12-24T10', refused: 3 },
      },
      links,
    );
    expect(t.lines.join('\n')).not.toContain('Runbook');
  });
});
