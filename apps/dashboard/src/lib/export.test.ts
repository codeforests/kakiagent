import { EXPORT_STEPS, type TenantExport } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api.ts';
import { eventText } from './audit.ts';
import {
  announcement,
  canRequest,
  countsText,
  expiryText,
  progressPercent,
  progressText,
  reloadsOn,
  sizeText,
  statusOf,
  stepLabel,
  tooManyText,
} from './export.ts';

const NOW = new Date('2026-11-30T07:00:00Z');

const base: TenantExport = {
  id: '00000000-0000-4000-8000-000000000001',
  status: 'ready',
  step: null,
  progress: null,
  requestedAt: '2026-11-30T06:50:00Z',
  requestedBy: { id: '00000000-0000-4000-8000-000000000002', name: 'Mei Ling' },
  startedAt: '2026-11-30T06:50:05Z',
  readyAt: '2026-11-30T06:55:00Z',
  expiresAt: '2026-12-01T06:55:00Z',
  bytes: 3_900_000,
  counts: {
    facts: 10,
    sources: 2,
    conversations: 12,
    messages: 340,
    attachments: 0,
    contacts: 1,
    leads: 0,
    consents: 3,
    auditEntries: 500,
    files: 4,
  },
  failure: null,
  downloads: 0,
};

describe('stepLabel', () => {
  it('names every step', () => {
    expect(EXPORT_STEPS.map(stepLabel)).toEqual([
      'Settings',
      'Knowledge base',
      'Conversations',
      'Contacts',
      'Leads',
      'Consent records',
      'Website visits',
      'Data requests',
      'Audit log',
      'Files',
      'Finishing',
    ]);
  });
});

describe('progressText and progressPercent', () => {
  it('waits, names the step, then counts when the total is known', () => {
    expect(progressText({ status: 'queued', step: null, progress: null })).toBe('Waiting to start');
    expect(progressText({ status: 'running', step: 'kb', progress: null })).toBe('Knowledge base');
    expect(
      progressText({
        status: 'running',
        step: 'conversations',
        progress: { done: 1200, total: 4000 },
      }),
    ).toBe('Conversations: 1,200 of 4,000');
    expect(progressPercent({ progress: { done: 1200, total: 4000 } })).toBe(30);
    expect(progressPercent({ progress: null })).toBeNull();
    expect(progressPercent({ progress: { done: 0, total: 0 } })).toBeNull();
  });
});

describe('sizeText', () => {
  it('uses B, KB, MB and GB', () => {
    expect(sizeText(512)).toBe('512 B');
    expect(sizeText(4300)).toBe('4.2 KB');
    expect(sizeText(2048)).toBe('2 KB');
    expect(sizeText(38 * 1024 * 1024)).toBe('38 MB');
    expect(sizeText(1.3 * 1024 ** 3)).toBe('1.3 GB');
  });
});

describe('expiryText', () => {
  it('says hours left, minutes left in the last hour, then expired', () => {
    expect(expiryText('2026-12-01T06:55:00Z', NOW)).toBe('in 23 hours');
    expect(expiryText('2026-11-30T08:30:00Z', NOW)).toBe('in 1 hour');
    expect(expiryText('2026-11-30T07:45:00Z', NOW)).toBe('in 45 minutes');
    expect(expiryText('2026-11-30T07:00:30Z', NOW)).toBe('in 1 minute');
    expect(expiryText('2026-11-30T07:00:00Z', NOW)).toBe('Expired');
  });
});

describe('statusOf', () => {
  it('turns a ready export past its expiry into expired', () => {
    expect(statusOf(base, NOW)).toBe('ready');
    expect(statusOf(base, new Date('2026-12-01T06:55:00Z'))).toBe('expired');
    expect(statusOf({ status: 'running', expiresAt: null }, NOW)).toBe('running');
    expect(statusOf({ status: 'failed', expiresAt: null }, NOW)).toBe('failed');
  });
});

describe('canRequest and tooManyText', () => {
  it('needs no live export and a request left', () => {
    expect(canRequest({ latest: null, requestsLeft: 3 })).toBe(true);
    expect(canRequest({ latest: base, requestsLeft: 1 })).toBe(true);
    expect(canRequest({ latest: base, requestsLeft: 0 })).toBe(false);
    expect(canRequest({ latest: { ...base, status: 'queued' }, requestsLeft: 2 })).toBe(false);
    expect(canRequest({ latest: { ...base, status: 'running' }, requestsLeft: 2 })).toBe(false);
  });
  it('says when the next request is allowed, in Singapore time', () => {
    expect(tooManyText('2026-12-01T07:05:00Z')).toBe(
      'You can request up to 3 exports a day. Next one from 3:05 pm, 1 Dec.',
    );
    expect(tooManyText(null)).toBe('You can request up to 3 exports a day.');
  });
});

describe('countsText', () => {
  it('lists the counts, zeros left out', () => {
    expect(countsText(base.counts!)).toBe('12 conversations · 340 messages · 1 contact · 4 files');
    expect(
      countsText({ ...base.counts!, conversations: 0, messages: 0, contacts: 0, files: 0 }),
    ).toBe('');
  });
});

describe('announcement', () => {
  it('announces steps and the finish, never counts', () => {
    expect(announcement(null)).toBe('');
    expect(announcement({ status: 'running', step: 'audit' })).toBe('Exporting: Audit log');
    expect(announcement({ status: 'ready', step: null })).toBe('Your export is ready.');
  });
});

describe('reloadsOn', () => {
  it('reloads on the export state errors only', () => {
    expect(reloadsOn(new ApiError(409, 'export_running', 'x'))).toBe(true);
    expect(reloadsOn(new ApiError(410, 'expired', 'x'))).toBe(true);
    expect(reloadsOn(new ApiError(500, 'error', 'x'))).toBe(false);
    expect(reloadsOn(new Error('network'))).toBe(false);
  });
});

describe('audit texts', () => {
  it('words every export event', () => {
    expect(eventText('export.requested')).toBe('Requested a full data export');
    expect(eventText('export.completed')).toBe('Data export ready');
    expect(eventText('export.failed')).toBe('Data export failed');
    expect(eventText('export.downloaded')).toBe('Downloaded the data export');
    expect(eventText('export.expired')).toBe('Data export expired and was deleted');
  });
});
