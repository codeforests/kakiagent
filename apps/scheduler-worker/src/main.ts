import { DEFAULT_GOVERNOR, runCostGovernor } from '@kaki/analytics';
import { createZoneDb, ping } from '@kaki/db';
import {
  anchorHeads,
  createS3AnchorStore,
  emailOperatorAlerts,
  sweepSpend,
} from '@kaki/governance';
import {
  sendPendingEmailChanges,
  sendPendingInvitations,
  sendPendingMagicLinks,
} from '@kaki/identity';
import {
  createLogger,
  createQueueClient,
  createSmtpMailer,
  envSchemas,
  loadConfig,
  startHealthServer,
  startTelemetry,
} from '@kaki/platform';
import { sendDueNotifications } from '@kaki/platform/notifications';
import { approvalLinkKey } from '@kaki/approvals';
import { alertLinkOf } from './alert-links.js';
import { createDispatcher } from '@kaki/platform/outbox';
import {
  CHANNEL_REGISTRY,
  identityProvider,
  runChannelHealth,
  telegramAdapter,
  telegramAlerts,
  withAdapter,
  withEmailHealth,
} from '@kaki/channels';
import { localSealer } from '@kaki/platform/secrets';
import { z } from 'zod';
import { channelHealthOnce } from './channel-health.js';
import { gapClusterOnce } from './gap-cluster.js';
import { staleScanOnce } from './stale-scan.js';
import { approvalTimersOnce } from './approval-timers.js';
import { channelDeliveriesOnce } from './channel-deliveries.js';
import { autoCloseOnce } from './auto-close.js';
import { dsrDueOnce } from './dsr-due.js';
import { exportSweepOnce } from './export-sweep.js';
import { incidentNoticesOnce } from './incident-notices.js';
import { legalNoticesOnce } from './legal-notices.js';
import { spendAlertsOnce } from './spend-alerts.js';
import { tenantDeletionOnce } from './tenant-deletion.js';
import { planTimersOnce } from './plan-timers.js';
import { retentionPurgeOnce } from './retention-purge.js';
import { handoffPurgeOnce } from './handoff-purge.js';
import { trackingPurgeOnce } from './tracking-purge.js';
import { escalationRemindersOnce } from './escalation-reminders.js';

const config = loadConfig(
  envSchemas.base
    .extend(envSchemas.aws.shape)
    .extend(envSchemas.ingestQueue.shape)
    .extend(envSchemas.channelSendQueue.shape)
    .extend({
      HEALTH_PORT: envSchemas.port.default(3004),
      /** The health server's address, e.g. 127.0.0.1 on the droplet (ADR-028); all when unset. */
      HEALTH_HOST: z.string().optional(),
      OUTBOX_DATABASE_URL: z.string().startsWith('postgres'),
      OUTBOX_SWEEP_MS: z.coerce.number().int().positive().default(5000),
      /** The S3 Object Lock bucket for audit chain heads (ADR-014 decision 5). */
      AUDIT_ANCHOR_BUCKET: z.string().min(3),
      AUDIT_ANCHOR_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(15 * 60_000),
      /** Sign-in links whose first send failed are retried from here (FEAT-005, NFR-17). */
      IDENTITY_DATABASE_URL: z.string().startsWith('postgres'),
      MAGIC_LINK_SECRET: envSchemas.secret,
      PUBLIC_APP_URL: envSchemas.url,
      SMTP_URL: z.string().regex(/^smtps?:\/\//),
      EMAIL_FROM: z.string().min(3).default('KakiAgent <no-reply@kakiagent.local>'),
      MAGIC_LINK_SWEEP_MS: z.coerce.number().int().positive().default(5000),
      /** Owner alerts (FEAT-052 §5.3, ADR-012): the 5-second poll of due and held alerts. */
      NOTIFY_SWEEP_MS: z.coerce.number().int().positive().default(5000),
      /** The cost governor (ADR-007 decision 3, FEAT-004 D9): hourly, on the 7-day average. */
      COST_GOVERNOR_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(60 * 60_000),
      COST_GOVERNOR_TARGET_SGD: z.coerce.number().positive().default(DEFAULT_GOVERNOR.targetSgd),
      COST_GOVERNOR_RELAX_SGD: z.coerce.number().positive().default(DEFAULT_GOVERNOR.relaxSgd),
      USD_SGD_RATE: z.coerce.number().positive().default(DEFAULT_GOVERNOR.usdToSgd),
      COST_GOVERNOR_MIN_CONVERSATIONS: z.coerce
        .number()
        .int()
        .positive()
        .default(DEFAULT_GOVERNOR.minConversations),
      /** The stale-fact scan (KB-17, FEAT-018 §5.5): daily, first run at start-up. */
      STALE_SCAN_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(24 * 60 * 60_000),
      /** Coverage-gap grouping (KB-09, FEAT-019 §5.5): every 10 minutes, first run at start-up. */
      GAP_CLUSTER_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(10 * 60_000),
      /** Channel health checks (CHN-12, FEAT-034 §5.2): every 5 minutes, first run at start-up. */
      CHANNEL_HEALTH_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(5 * 60_000),
      /** Auto-close of idle conversations (INB-08, FEAT-042 §5.3): every minute, first run at start-up. */
      AUTO_CLOSE_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
      /** Escalation reminders (INB-05, FEAT-044 §5.5): every 30 seconds, first run at start-up. */
      ESCALATION_SWEEP_MS: z.coerce.number().int().positive().default(30_000),
      /** Approval timers (APR-04, APR-06; FEAT-055 §5.4): every 30 seconds, first run at start-up. */
      APPROVAL_SWEEP_MS: z.coerce.number().int().positive().default(30_000),
      /** Adapter-channel delivery retries and timeouts (FEAT-036 §5.3). */
      DELIVERY_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
      /** Purges used and expired handoff links 7 days after expiry (FEAT-038 §5.9): daily. */
      HANDOFF_PURGE_MS: z.coerce.number().int().positive().default(86_400_000),
      /** Purges page events past 180 days and tracking choices past 13 months (FEAT-029 §5.9): daily. */
      TRACKING_PURGE_MS: z.coerce.number().int().positive().default(86_400_000),
      /** Data-request due alerts at 7 days before the legal deadline (FEAT-061 §5.6): hourly. */
      DSR_DUE_SWEEP_MS: z.coerce.number().int().positive().default(3_600_000),
      EXPORT_SWEEP_MS: z.coerce.number().int().positive().default(300_000),
      /** Tenant deletion (FEAT-010 §5.3): claims due tenants and sends the 7-day reminder; hourly. */
      TENANT_DELETION_SWEEP_MS: z.coerce.number().int().positive().default(3_600_000),
      PLAN_SWEEP_MS: z.coerce.number().int().positive().default(3_600_000),
      /** Spend spikes and the operator alert emails (FEAT-071 §5.4): hourly. */
      SPEND_SWEEP_MS: z.coerce.number().int().positive().default(3_600_000),
      /** Tenant incident notices and the 12-hour alert sweep (FEAT-072 §5.4): every minute. */
      INCIDENT_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
      /** Legal version notices and withdrawals to tenants (FEAT-073 §5.4): every minute. */
      LEGAL_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
      /** The incident runbook, linked from incident alert emails (FEAT-072 §5.4, §5.5). */
      INCIDENT_RUNBOOK_URL: envSchemas.url.default(
        'https://github.com/codeforests/kakiagent/blob/main/docs/operations/incident-runbook.md',
      ),
      /** The operator console's origin, for the link in alert emails (FEAT-071 §5.4). */
      OPERATOR_CONSOLE_URL: envSchemas.url.default('http://localhost:5174'),
      /** The retention purge (FEAT-059 §5.4): hourly ticks; each tenant runs once a day from 03:00 SGT. */
      RETENTION_SWEEP_MS: z.coerce.number().int().positive().default(3_600_000),
      /** Rows per stage per batch transaction, and batches per tenant per tick (D7). */
      RETENTION_BATCH: z.coerce.number().int().positive().max(1000).default(200),
      RETENTION_MAX_BATCHES: z.coerce.number().int().positive().default(25),
      /** The custom sending domain's checks (FEAT-036 §5.1): SES v2, or `fixture` locally. */
      EMAIL_IDENTITY_PROVIDER: z.enum(['ses', 'fixture']).default('ses'),
      SES_CONFIGURATION_SET: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
      /** Telegram alerts read the member's link and the bot's credential here (FEAT-037 D9). */
      VISITOR_DATABASE_URL: z.string().startsWith('postgres'),
      /** Opens channel credentials (FEAT-037 §5.2); the same key as the api's. */
      CHANNEL_SECRET_KEY: z
        .string()
        .refine((v) => Buffer.from(v, 'base64url').length === 32, 'must be 32 bytes, base64url'),
      /** The Telegram Bot API; the local fake in dev and E2E (FEAT-037 §5.6). */
      TELEGRAM_API_BASE: envSchemas.url.default('https://api.telegram.org'),
      /** The api's public origin: Telegram's health check re-registers a missing webhook there. */
      PUBLIC_HOOKS_URL: envSchemas.url.transform((u) => u.replace(/\/+$/, '')),
    }),
);
const stopTelemetry = startTelemetry('scheduler-worker', config.OTEL_EXPORTER_OTLP_ENDPOINT);
const logger = createLogger('scheduler-worker', config.LOG_LEVEL);

const outboxDb = createZoneDb('outbox', config.OUTBOX_DATABASE_URL, 3);
const queue = createQueueClient({ region: config.AWS_REGION, endpoint: config.AWS_ENDPOINT_URL });
const identityDb = createZoneDb('identity', config.IDENTITY_DATABASE_URL, 2);
const visitorDb = createZoneDb('visitor', config.VISITOR_DATABASE_URL, 2);
const channelSealer = localSealer(Buffer.from(config.CHANNEL_SECRET_KEY, 'base64url'));
const telegramApiOptions = { base: config.TELEGRAM_API_BASE };
const health = startHealthServer(
  config.HEALTH_PORT,
  { database: () => ping(outboxDb) },
  config.HEALTH_HOST,
);
const abort = new AbortController();

// The outbox dispatcher (ADR-012). Durable timers (`timers` table, SKIP LOCKED poll)
// and recurring jobs join this role with the first feature that needs them.
const dispatcher = createDispatcher({
  zdb: outboxDb,
  queue,
  queueUrls: {
    'conversation-turns': config.SQS_TURNS_QUEUE_URL,
    ingest: config.SQS_INGEST_QUEUE_URL,
    'channel-send': config.SQS_CHANNEL_SEND_QUEUE_URL,
  },
  logger,
  sweepIntervalMs: config.OUTBOX_SWEEP_MS,
});
const running = dispatcher.run(abort.signal);
logger.info('scheduler-worker dispatching the outbox');

// Audit anchoring (ADR-014 decision 5): every chain head that moved since its last
// anchor goes to the Object Lock bucket, at start-up and then every 15 minutes.
const anchors = createS3AnchorStore({
  bucket: config.AUDIT_ANCHOR_BUCKET,
  region: config.AWS_REGION,
  endpoint: config.AWS_ENDPOINT_URL,
});
async function anchorOnce() {
  try {
    const { anchored } = await anchorHeads(outboxDb, anchors);
    logger.info({ anchored }, 'audit anchor run');
  } catch (err) {
    logger.error({ err }, 'audit anchor run failed; retrying on the next tick');
  }
}
const anchorRun = anchorOnce();
const anchorTimer = setInterval(() => void anchorOnce(), config.AUDIT_ANCHOR_INTERVAL_MS);

// Sign-in links (FEAT-005 D6): the api sends each link at once; any that failed are
// retried here with backoff while the link has more than a minute left, and rows older
// than 24 hours are purged. Team invitations (FEAT-007 §5.3) and email changes (FEAT-008
// §5.3) ride the same tick.
const mailer = createSmtpMailer(config.SMTP_URL, config.EMAIL_FROM);
const linkConfig = { secret: config.MAGIC_LINK_SECRET, appUrl: config.PUBLIC_APP_URL };
let sweeping = Promise.resolve();
async function sweepLinks() {
  try {
    const r = await sendPendingMagicLinks(identityDb, mailer, linkConfig);
    if (r.sent || r.failed || r.purged) logger.info(r, 'magic-link sweep');
  } catch (err) {
    logger.error({ err }, 'magic-link sweep failed; retrying on the next tick');
  }
  try {
    const r = await sendPendingInvitations(identityDb, mailer, linkConfig);
    if (r.sent || r.failed || r.purged) logger.info(r, 'invitation sweep');
  } catch (err) {
    logger.error({ err }, 'invitation sweep failed; retrying on the next tick');
  }
  try {
    const r = await sendPendingEmailChanges(identityDb, mailer, linkConfig);
    if (r.sent || r.failed || r.purged) logger.info(r, 'email-change sweep');
  } catch (err) {
    logger.error({ err }, 'email-change sweep failed; retrying on the next tick');
  }
}
const linkTimer = setInterval(() => {
  sweeping = sweeping.then(sweepLinks);
}, config.MAGIC_LINK_SWEEP_MS);

// Owner alerts (FEAT-052 §5.2, D2, D10): sends due alerts, holds those in a member's quiet
// hours and sends what was held as one digest when they end; chained so ticks never overlap.
// `approval_pending` carries the approver's signed single-use link (FEAT-056 §5.2, D2, D3).
const alertLinks = alertLinkOf(approvalLinkKey(config.MAGIC_LINK_SECRET), config.PUBLIC_APP_URL);
let notifying = Promise.resolve();
async function sweepAlerts() {
  try {
    const r = await sendDueNotifications(identityDb, mailer, {
      appUrl: config.PUBLIC_APP_URL,
      log: logger,
      linkOf: alertLinks,
      // FEAT-037 §5.5: Telegram rows go to the member's linked chat through the business's bot.
      telegram: telegramAlerts({ zdb: visitorDb, sealer: channelSealer, api: telegramApiOptions }),
    });
    if (Object.values(r).some((n) => n > 0)) logger.info(r, 'alert sweep');
  } catch (err) {
    logger.error({ err }, 'alert sweep failed; retrying on the next tick');
  }
}
const notifyTimer = setInterval(() => {
  notifying = notifying.then(sweepAlerts);
}, config.NOTIFY_SWEEP_MS);

// The cost governor (FEAT-004 §5.6): moves a tenant's routing threshold one step when
// its 7-day cost per conversation leaves the band. Each change is a `warn` line, the
// operator's alert until MD's metric filter and FEAT-070's console.
const governorConfig = {
  targetSgd: config.COST_GOVERNOR_TARGET_SGD,
  relaxSgd: config.COST_GOVERNOR_RELAX_SGD,
  usdToSgd: config.USD_SGD_RATE,
  minConversations: config.COST_GOVERNOR_MIN_CONVERSATIONS,
};
if (governorConfig.relaxSgd >= governorConfig.targetSgd)
  throw new Error('COST_GOVERNOR_RELAX_SGD must be below COST_GOVERNOR_TARGET_SGD');
async function governOnce() {
  try {
    const changes = await runCostGovernor(outboxDb, governorConfig);
    for (const c of changes)
      logger.warn({ event: 'cost_governor.step_changed', ...c }, 'cost governor step changed');
    logger.info({ changed: changes.length }, 'cost governor run');
  } catch (err) {
    logger.error({ err }, 'cost governor run failed; retrying on the next tick');
  }
}
const governorRun = governOnce();
const governorTimer = setInterval(() => void governOnce(), config.COST_GOVERNOR_INTERVAL_MS);

// The stale-fact scan (FEAT-018 §5.5): flags approved facts past their review interval
// as corrections and closes items whose fact moved on.
const staleRun = staleScanOnce(outboxDb, logger);
const staleTimer = setInterval(
  () => void staleScanOnce(outboxDb, logger),
  config.STALE_SCAN_INTERVAL_MS,
);

// Coverage gaps (FEAT-019 §5.5): files the questions turns couldn't answer under
// `coverage_gap` corrections and closes items with no question left.
const gapRun = gapClusterOnce(outboxDb, logger);
const gapTimer = setInterval(
  () => void gapClusterOnce(outboxDb, logger),
  config.GAP_CLUSTER_INTERVAL_MS,
);

// Channel health (FEAT-034 §5.2): checks every health-checked connection and marks a broken
// one degraded (two checks 5 minutes apart meet CHN-12's 15 minutes).
// FEAT-036: email's check is the custom sending domain (SES identity and DMARC).
// FEAT-037: Telegram's check is getMe and the webhook (re-registered when Telegram dropped it).
const healthRegistry = withAdapter(
  withEmailHealth(CHANNEL_REGISTRY, {
    zdb: outboxDb,
    ...identityProvider(config.EMAIL_IDENTITY_PROVIDER, {
      region: config.AWS_REGION,
      configurationSet: config.SES_CONFIGURATION_SET,
    }),
  }),
  'telegram',
  () =>
    telegramAdapter({
      sealer: channelSealer,
      api: telegramApiOptions,
      hookUrl: (id) => `${config.PUBLIC_HOOKS_URL}/hooks/telegram/${id}`,
    }),
);
const runHealth = (zdb: typeof outboxDb) => runChannelHealth(zdb, { registry: healthRegistry });
const channelRun = channelHealthOnce(outboxDb, logger, runHealth);
const channelTimer = setInterval(
  () => void channelHealthOnce(outboxDb, logger, runHealth),
  config.CHANNEL_HEALTH_INTERVAL_MS,
);

// Auto-close (FEAT-042 §5.3, D3): queues a close job for each conversation idle past its
// channel's limit; the agent-worker closes it with reason `inactive`.
const autoCloseRun = autoCloseOnce(outboxDb, logger);
const autoCloseTimer = setInterval(
  () => void autoCloseOnce(outboxDb, logger),
  config.AUTO_CLOSE_INTERVAL_MS,
);

// Handoff links (FEAT-038 §5.9; ADR-015): once a day, deletes links 7 days past expiry.
const handoffPurgeRun = handoffPurgeOnce(outboxDb, logger);
const handoffPurgeTimer = setInterval(
  () => void handoffPurgeOnce(outboxDb, logger),
  config.HANDOFF_PURGE_MS,
);

// Page tracking (FEAT-029 §5.9, D6; ADR-015): once a day, deletes events past 180 days and
// choices past 13 months.
const trackingPurgeRun = trackingPurgeOnce(outboxDb, logger);
const trackingPurgeTimer = setInterval(
  () => void trackingPurgeOnce(outboxDb, logger),
  config.TRACKING_PURGE_MS,
);

// Data-subject requests (GOV-05; FEAT-061 §5.6, D8): once an hour, alerts Owners and Admins
// about each request 7 days or less from due, once per request.
const dsrDueRun = dsrDueOnce(outboxDb, logger);
const dsrDueTimer = setInterval(() => void dsrDueOnce(outboxDb, logger), config.DSR_DUE_SWEEP_MS);

// Tenant exports (GOV-12; FEAT-062 §5.4): every 5 minutes, expires ready exports past 24 hours
// (queueing the file's deletion) and fails exports stuck for 2 hours.
const exportSweepRun = exportSweepOnce(outboxDb, logger);
const exportSweepTimer = setInterval(
  () => void exportSweepOnce(outboxDb, logger),
  config.EXPORT_SWEEP_MS,
);

// Tenant deletion (AUTH-07; FEAT-010 §5.3): hourly, claims tenants whose 30 days are over
// (the ingest worker purges them) and reminds Owners 7 days before.
const tenantDeletionRun = tenantDeletionOnce(outboxDb, logger);
const tenantDeletionTimer = setInterval(
  () => void tenantDeletionOnce(outboxDb, logger),
  config.TENANT_DELETION_SWEEP_MS,
);

// Plans (DSH-07, DSH-08; FEAT-067 §5.3): hourly, applies downgrades whose 7 days are over and
// alerts Owners at 80 % and 100 % of a limit.
const planRun = planTimersOnce(outboxDb, logger);
const planTimer = setInterval(() => void planTimersOnce(outboxDb, logger), config.PLAN_SWEEP_MS);

// Operator alerts (GOV-13; FEAT-071 §5.4): hourly, raises spend-spike alerts and emails every
// new alert (spend and abuse flags) once to the active operators.
// FEAT-072: incident alerts in that email carry the incident link and the runbook.
const spendDeps = {
  sweep: (z: typeof outboxDb) => sweepSpend(z),
  email: (z: typeof outboxDb, m: typeof mailer, url: string) =>
    emailOperatorAlerts(z, m, url, config.INCIDENT_RUNBOOK_URL),
};
const spendRun = spendAlertsOnce(outboxDb, mailer, config.OPERATOR_CONSOLE_URL, logger, spendDeps);
const spendTimer = setInterval(
  () => void spendAlertsOnce(outboxDb, mailer, config.OPERATOR_CONSOLE_URL, logger, spendDeps),
  config.SPEND_SWEEP_MS,
);

// Security incidents (GOV-10; FEAT-072 §5.4): every minute, sends queued tenant notices with
// retries, then raises the 12-hour alert for affected tenants not yet notified.
const incidentRun = incidentNoticesOnce(outboxDb, mailer, logger);
const incidentTimer = setInterval(
  () => void incidentNoticesOnce(outboxDb, mailer, logger),
  config.INCIDENT_SWEEP_MS,
);

// Legal documents (GOV-07, AUTH-08; FEAT-073 §5.4): every minute, emails queued notices of new
// terms and sub-processor versions (and withdrawals) to Owners, and Admins for sub-processors.
const legalRun = legalNoticesOnce(outboxDb, mailer, logger);
const legalTimer = setInterval(
  () => void legalNoticesOnce(outboxDb, mailer, logger),
  config.LEGAL_SWEEP_MS,
);

// Retention purge (GOV-06; FEAT-059 §5.4): from 03:00 Singapore time, each tenant's conversations,
// leads and left-over contacts past its periods are deleted in audited batches.
const retentionOpts = { batch: config.RETENTION_BATCH, maxBatches: config.RETENTION_MAX_BATCHES };
const retentionRun = retentionPurgeOnce(outboxDb, logger, retentionOpts);
const retentionTimer = setInterval(
  () => void retentionPurgeOnce(outboxDb, logger, retentionOpts),
  config.RETENTION_SWEEP_MS,
);

// Escalation reminders (FEAT-044 §5.5): queues a reminder job for each open escalation whose
// time has come; the agent-worker reminds the assignee (and from the third, owners and admins).
const escalationRun = escalationRemindersOnce(outboxDb, logger);
const escalationTimer = setInterval(
  () => void escalationRemindersOnce(outboxDb, logger),
  config.ESCALATION_SWEEP_MS,
);

// Approval timers (FEAT-055 §5.4, D10): marks and queues each due urgent alert, SLA escalation
// and 7-day expiry; the agent-worker runs it and re-checks that the approval is still pending.
const approvalRun = approvalTimersOnce(outboxDb, logger);
const approvalTimer = setInterval(
  () => void approvalTimersOnce(outboxDb, logger),
  config.APPROVAL_SWEEP_MS,
);

// Delivery retries and 24-hour timeouts (NFR-17; FEAT-036 §5.3): due retries go back on
// channel-send; timed-out ones are escalated by the agent-worker.
const deliveryRun = channelDeliveriesOnce(outboxDb, logger);
const deliveryTimer = setInterval(
  () => void channelDeliveriesOnce(outboxDb, logger),
  config.DELIVERY_SWEEP_MS,
);

async function shutdown() {
  abort.abort();
  clearInterval(anchorTimer);
  clearInterval(linkTimer);
  clearInterval(notifyTimer);
  clearInterval(governorTimer);
  clearInterval(staleTimer);
  clearInterval(gapTimer);
  clearInterval(channelTimer);
  clearInterval(autoCloseTimer);
  clearInterval(handoffPurgeTimer);
  clearInterval(trackingPurgeTimer);
  clearInterval(dsrDueTimer);
  clearInterval(exportSweepTimer);
  clearInterval(tenantDeletionTimer);
  clearInterval(planTimer);
  clearInterval(spendTimer);
  clearInterval(incidentTimer);
  clearInterval(legalTimer);
  clearInterval(retentionTimer);
  clearInterval(escalationTimer);
  clearInterval(approvalTimer);
  clearInterval(deliveryTimer);
  await Promise.all([
    running.catch(() => {}),
    anchorRun,
    sweeping,
    notifying,
    governorRun,
    staleRun,
    gapRun,
    channelRun,
    autoCloseRun,
    handoffPurgeRun,
    trackingPurgeRun,
    dsrDueRun,
    exportSweepRun,
    tenantDeletionRun,
    planRun,
    spendRun,
    incidentRun,
    legalRun,
    retentionRun,
    escalationRun,
    approvalRun,
    deliveryRun,
  ]);
  health.close();
  await mailer.close();
  await Promise.all([outboxDb.pool.end(), identityDb.pool.end()]);
  await stopTelemetry();
  process.exit(0);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
