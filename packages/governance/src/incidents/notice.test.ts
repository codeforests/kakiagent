import { describe, expect, it } from 'vitest';
import {
  PDPC_TEXT,
  renderIncidentNotice,
  STILL_ASSESSING,
  type IncidentNoticeInput,
} from './notice.js';

const full: IncidentNoticeInput = {
  kind: 'initial',
  ref: 'INC-2026-007',
  tenantName: 'Kaki Bakery',
  summary: 'A read-only database key was exposed in a public log.',
  source: 'operator_alert',
  detectedAt: '2026-12-24T02:00:00Z',
  occurredFrom: '2026-12-23T16:30:00Z',
  occurredTo: '2026-12-24T01:00:00Z',
  cause: 'A misconfigured log export.',
  dataCategories: ['contact_details', 'conversation_content'],
  harm: 'Contact details could be used for phishing.',
  containment: 'The key was revoked and the log deleted.',
  tenantSteps: 'Watch for phishing emails that mention your bakery.',
  individuals: 1234,
  supportEmail: 'support@kakiagent.test',
  preparedAt: new Date('2026-12-24T06:00:00Z'),
};

describe('renderIncidentNotice (FEAT-072 §5.3, AC-4)', () => {
  it('carries every fact, times in SGT, the PDPC text and the contact', () => {
    const n = renderIncidentNotice(full);
    expect(n.subject).toBe(
      'Security incident notice INC-2026-007: your business data was affected',
    );
    expect(n.missing).toEqual([]);
    for (const s of [
      'INC-2026-007',
      'Kaki Bakery',
      full.summary,
      'Between 24 Dec 2026, 00:30 SGT and 24 Dec 2026, 09:00 SGT',
      'When we found it\n24 Dec 2026, 10:00 SGT',
      'Our monitoring raised an alert',
      full.cause!,
      '- Contact details (names, email addresses, phone numbers)',
      '- Conversation content',
      'About 1,234 of your customers or staff',
      full.harm!,
      full.containment!,
      full.tenantSteps!,
      PDPC_TEXT,
      'support@kakiagent.test',
      'Prepared 24 Dec 2026, 14:00 SGT',
    ])
      expect(n.text).toContain(s);
    expect(n.text).not.toMatch(/https?:\/\/(?!www\.pdpc\.gov\.sg)/);
  });

  it('marks empty facts "Still being assessed" and lists them', () => {
    const n = renderIncidentNotice({
      ...full,
      kind: 'update',
      occurredFrom: null,
      occurredTo: null,
      cause: null,
      harm: '  ',
      containment: null,
      tenantSteps: null,
      individuals: null,
      dataCategories: [],
    });
    expect(n.subject).toBe('Update to security incident INC-2026-007');
    expect(n.missing).toEqual(['occurred', 'cause', 'individuals', 'harm', 'containment']);
    // When, cause, kinds of data, how many, impact, what we did.
    expect(n.text.split(STILL_ASSESSING).length - 1).toBe(6);
    expect(n.text).toContain(`What you should do\n${PDPC_TEXT}`);
  });

  it('a zero count is a count, not "still being assessed"', () => {
    const n = renderIncidentNotice({ ...full, individuals: 0 });
    expect(n.text).toContain('About 0 of your customers or staff');
    expect(n.missing).not.toContain('individuals');
  });
});
