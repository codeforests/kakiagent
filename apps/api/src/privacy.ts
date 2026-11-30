import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  PrivacyNoticeBody,
  PrivacySettingsResponse,
  PurposeStatementBody,
  RetentionBody,
  RetentionPreviewQuery,
  type PrivacyDocuments,
  type RetentionErrorCode,
} from '@kaki/contracts';
import { desc, eq, schema, withTenant, type Tx } from '@kaki/db';
import {
  dataFlowPdf,
  DEFAULT_PURPOSE,
  DOCUMENTS_UPDATED_ON,
  dpaPdf,
  getPrivacySettings,
  NOTICE_CSS,
  noticeSections,
  privacyNoticeUrl,
  previewRetention,
  privacyReadiness,
  renderNoticeHtml,
  RetentionError,
  retentionPeriods,
  retentionSettings,
  saveRetention,
  savePrivacyNotice,
  savePurposeStatement,
  SUB_PROCESSORS,
  TRANSFERS,
  visitorPrivacy,
  type PrivacySettings,
  type WordingRef,
  wouldShorten,
} from '@kaki/governance';
import { can, CURRENT_TERMS, requireReauth, TERMS_DOCUMENTS } from '@kaki/identity';
import { getBusinessProfile, resolveWidgetKey, sgDay } from '@kaki/tenancy';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

/** The hosted notice's headers (FEAT-058 §3): no script, nothing embeddable, not indexed. */
export const NOTICE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-robots-tag': 'noindex',
  'x-content-type-options': 'nosniff',
};

const DOCUMENTS: PrivacyDocuments = {
  updatedOn: DOCUMENTS_UPDATED_ON,
  dpaVersion: CURRENT_TERMS.dpa.version,
  subProcessors: SUB_PROCESSORS.map((s) => ({ ...s })),
  transfers: TRANSFERS.map((t) => ({ ...t })),
};

const PDFS = {
  'data-flow.pdf': () => dataFlowPdf(),
  'dpa.pdf': () => dpaPdf({ dpaVersion: CURRENT_TERMS.dpa.version }),
} as const;
const DocParams = z.object({ doc: z.enum(['data-flow.pdf', 'dpa.pdf']) });

const RETENTION_STATUS: Record<RetentionErrorCode, number> = {
  state_changed: 409,
  invalid_period: 400,
};
const RETENTION_MESSAGE: Record<RetentionErrorCode, string> = {
  state_changed: 'These settings were changed by someone else',
  invalid_period: 'Choose a period from the list',
};
/** `RetentionError` → its status and `{ error, message }` (FEAT-059 §3). */
export function retentionErrorReply(
  err: unknown,
): { status: number; body: { error: RetentionErrorCode; message: string } } | null {
  if (!(err instanceof RetentionError)) return null;
  return {
    status: RETENTION_STATUS[err.code],
    body: { error: err.code, message: RETENTION_MESSAGE[err.code] },
  };
}
const PERIOD_KEYS = new Set<PropertyKey>(['conversationMonths', 'leadMonths']);

/** The token stylesheet plus the page's own rules, read once at start-up (D7). */
export function noticeCss(): string {
  const path = createRequire(import.meta.url).resolve('@kaki/design-tokens/tokens.css');
  return `${readFileSync(path, 'utf8')}\n${NOTICE_CSS}`;
}

const refOf = (w: WordingRef) => ({ seq: w.seq, savedAt: w.createdAt.toISOString() });

async function latestTerms(tx: Tx, tenantId: string) {
  const { termsAcceptances: t } = schema;
  const rows = await tx
    .select({ document: t.document, version: t.version, acceptedAt: t.acceptedAt })
    .from(t)
    .where(eq(t.tenantId, tenantId))
    .orderBy(desc(t.acceptedAt));
  return TERMS_DOCUMENTS.map((document) => {
    const latest = rows.find((r) => r.document === document);
    return {
      document,
      title: CURRENT_TERMS[document].title,
      currentVersion: CURRENT_TERMS[document].version,
      acceptedVersion: latest?.version ?? null,
      acceptedAt: latest?.acceptedAt.toISOString() ?? null,
    };
  });
}

/**
 * The privacy routes (GOV-14, GOV-07, GOV-11, LED-02; FEAT-058 §3, §5.2): the dashboard's
 * Privacy and data settings (Owner and Admin), its PDFs, and the public hosted notice.
 */
export function registerPrivacyRoutes(
  app: App,
  deps: Deps,
  sessionFrom: (req: FastifyRequest) => Promise<TenantSession>,
) {
  const { dashboardDb, visitorDb, config } = deps;
  const css = noticeCss();
  const pdfCache = new Map<keyof typeof PDFS, Promise<Uint8Array>>();

  async function manager(req: FastifyRequest) {
    const s = await sessionFrom(req);
    if (!can(s.role, 'settings.manage')) throw new ForbiddenError('settings.manage');
    return s;
  }

  async function response(tx: Tx, tenantId: string, settings: PrivacySettings) {
    const profile = await getBusinessProfile(tx, tenantId, sgDay(new Date()));
    const [tenant] = await tx
      .select({ widgetKey: schema.tenants.widgetKey })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, tenantId));
    const { notice, purpose } = settings;
    return PrivacySettingsResponse.parse({
      version: settings.version,
      notice:
        notice.mode === 'none'
          ? notice
          : notice.mode === 'link'
            ? { mode: 'link', url: notice.url, wording: refOf(notice.wording) }
            : {
                mode: 'template',
                fields: notice.fields,
                templateVersion: notice.templateVersion,
                publicUrl: privacyNoticeUrl(
                  {
                    mode: 'template',
                    templateVersion: notice.templateVersion,
                    fields: notice.fields,
                  },
                  tenant!.widgetKey,
                  config.PUBLIC_API_URL,
                ),
                wording: refOf(notice.wording),
              },
      purpose: { text: purpose.text, wording: purpose.wording ? refOf(purpose.wording) : null },
      defaults: {
        purpose: DEFAULT_PURPOSE,
        template: {
          organisationName: profile.name,
          uen: profile.uen,
          contactEmail: profile.contactEmail,
        },
      },
      readiness: await privacyReadiness(tx, tenantId),
      documents: DOCUMENTS,
      terms: await latestTerms(tx, tenantId),
    });
  }

  app.get('/api/v1/settings/privacy', async (req) => {
    const s = await manager(req);
    return withTenant(dashboardDb, s.tenantId, async (tx) =>
      response(tx, s.tenantId, await getPrivacySettings(tx, s.tenantId)),
    );
  });

  app.put('/api/v1/settings/privacy/notice', async (req) => {
    const s = await manager(req);
    const { version, ...notice } = PrivacyNoticeBody.parse(req.body);
    return withTenant(dashboardDb, s.tenantId, async (tx) => {
      const saved = await savePrivacyNotice(tx, {
        tenantId: s.tenantId,
        userId: s.userId,
        version,
        notice,
      });
      return response(tx, s.tenantId, saved);
    });
  });

  app.put('/api/v1/settings/privacy/purpose', async (req) => {
    const s = await manager(req);
    const { version, purpose } = PurposeStatementBody.parse(req.body);
    return withTenant(dashboardDb, s.tenantId, async (tx) => {
      const saved = await savePurposeStatement(tx, {
        tenantId: s.tenantId,
        userId: s.userId,
        version,
        purpose,
      });
      return response(tx, s.tenantId, saved);
    });
  });

  app.get('/api/v1/settings/privacy/documents/:doc', async (req, reply) => {
    await manager(req);
    const parsed = DocParams.safeParse(req.params);
    if (!parsed.success) return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    const { doc } = parsed.data;
    // The registry is static, so each PDF is made once per process.
    let pdf = pdfCache.get(doc);
    if (!pdf) pdfCache.set(doc, (pdf = PDFS[doc]()));
    const bytes = await pdf;
    return reply
      .header('content-type', 'application/pdf')
      .header(
        'content-disposition',
        `attachment; filename="kakiagent-${doc.replace('.pdf', '')}-${DOCUMENTS_UPDATED_ON}.pdf"`,
      )
      .header('cache-control', 'private, no-store')
      .send(Buffer.from(bytes));
  });

  // ---- Retention (GOV-06; FEAT-059 §3, §5.5) -------------------------------------------------

  app.get('/api/v1/settings/privacy/retention', async (req) => {
    const s = await manager(req);
    return withTenant(dashboardDb, s.tenantId, (tx) => retentionSettings(tx, s.tenantId));
  });

  app.get('/api/v1/settings/privacy/retention/preview', async (req) => {
    const s = await manager(req);
    const q = RetentionPreviewQuery.safeParse(req.query);
    if (!q.success) throw new RetentionError('invalid_period');
    return withTenant(dashboardDb, s.tenantId, (tx) => previewRetention(tx, q.data));
  });

  app.put('/api/v1/settings/privacy/retention', async (req) => {
    const s = await manager(req);
    const parsed = RetentionBody.safeParse(req.body);
    if (!parsed.success) {
      if (parsed.error.issues.some((i) => PERIOD_KEYS.has(i.path[0] as PropertyKey)))
        throw new RetentionError('invalid_period');
      throw parsed.error;
    }
    const body = parsed.data;
    // Shortening a period is a mass deletion: fresh re-auth first (D6). Lengthening isn't.
    const current = await withTenant(dashboardDb, s.tenantId, (tx) =>
      retentionSettings(tx, s.tenantId),
    );
    if (wouldShorten(current, body)) requireReauth(s);
    return withTenant(
      dashboardDb,
      s.tenantId,
      async (tx) => (await saveRetention(tx, s.tenantId, body, s.userId)).settings,
    );
  });

  const notAvailable = (reply: FastifyReply) =>
    reply
      .code(404)
      .headers({ ...NOTICE_HEADERS, 'cache-control': 'public, max-age=60' })
      .send(
        renderNoticeHtml(
          {
            title: 'This privacy notice isn’t available',
            sections: [
              {
                heading: 'What you can do',
                paragraphs: ['Ask the business for its privacy notice.'],
              },
            ],
            lastUpdated: '',
          },
          css,
        ),
      );

  // The hosted notice of a template tenant (GOV-14; D7): public, no session, no CORS.
  app.get('/privacy/:key', async (req, reply) => {
    const { key } = req.params as { key: string };
    const install = await resolveWidgetKey(visitorDb, key);
    if (!install || install.status !== 'active') return notAvailable(reply);
    const [v, retention] = await withTenant(
      visitorDb,
      install.tenantId,
      async (tx) =>
        [await visitorPrivacy(tx), await retentionPeriods(tx, install.tenantId)] as const,
    );
    if (!v || v.notice?.mode !== 'template' || !v.noticeSavedAt) return notAvailable(reply);
    const html = renderNoticeHtml(
      noticeSections({
        businessName: v.businessName,
        uen: v.uen,
        fields: v.notice.fields,
        purpose: v.purpose?.purpose.en ?? DEFAULT_PURPOSE.en,
        savedAt: v.noticeSavedAt,
        retention,
      }),
      css,
    );
    return reply.headers({ ...NOTICE_HEADERS, 'cache-control': 'public, max-age=60' }).send(html);
  });
}
