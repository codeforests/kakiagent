/**
 * Closing a business's channels when its Owner schedules deletion (AUTH-07; FEAT-010 §5.2,
 * D6, D7). Runs inside the scheduling transaction in the dashboard zone: every live
 * connection goes offline (audited `channel.offline` with reason `tenant_deletion`, actor
 * `system`), Telegram's credential, settings and alert links are cleared as in
 * `disconnectTelegram`, and the email custom domain is cleared. The Telegram token and the
 * domain come back so that the route can unhook the bot and delete the sending identity
 * after the commit, best effort.
 */
import { eq, schema, sql, type Tx } from '@kaki/db';
import { audit, auditCode, auditId } from '@kaki/governance';
import type { SecretSealer } from '@kaki/platform/secrets';
import { openTelegram } from './telegram/credential.js';
import { telegramCredentialOf } from './telegram/settings.js';

const cc = schema.channelConnections;
const ts = schema.telegramSettings;
const es = schema.emailSettings;

export interface ChannelsClosed {
  /** Kinds that were live before scheduling: the channels to turn back on after a restore. */
  liveKinds: string[];
  /** For a best-effort `deleteWebhook` after the commit; null when Telegram wasn't connected. */
  telegramToken: string | null;
  /** For a best-effort sending-identity removal after the commit; null when none was set. */
  emailDomain: string | null;
}

export async function closeChannelsForDeletion(
  tx: Tx,
  input: { tenantId: string; sealer: SecretSealer },
): Promise<ChannelsClosed> {
  const { tenantId } = input;
  const now = new Date();
  const rows = await tx
    .select({ id: cc.id, kind: cc.kind, state: cc.state })
    .from(cc)
    .where(eq(cc.tenantId, tenantId))
    .orderBy(cc.kind)
    .for('update');
  const liveKinds: string[] = [];
  for (const row of rows) {
    if (row.state !== 'live') continue;
    liveKinds.push(row.kind);
    await tx
      .update(cc)
      .set({
        state: 'offline',
        stateChangedAt: now,
        stateChangedBy: null,
        version: sql`${cc.version} + 1`,
        updatedAt: now,
      })
      .where(eq(cc.id, row.id));
    await audit.append(tx, tenantId, {
      action: 'channel.offline',
      actorType: 'system',
      subjectType: 'channel',
      subjectId: row.id,
      payload: {
        kind: auditCode(row.kind),
        connectionId: auditId(row.id),
        reason: auditCode('tenant_deletion'),
      },
    });
  }

  let telegramToken: string | null = null;
  const [tg] = await tx.select().from(ts).where(eq(ts.tenantId, tenantId)).for('update');
  if (tg) {
    const creds = await telegramCredentialOf(tx, tg.connectionId);
    telegramToken = await openTelegram(input.sealer, creds).then(
      (c) => c.token,
      () => null,
    );
    await tx
      .update(cc)
      .set({
        health: 'unknown',
        healthReason: null,
        healthFailures: 0,
        degradedSince: null,
        credentialCiphertext: null,
        credentialKeyRef: null,
        version: sql`${cc.version} + 1`,
        updatedAt: now,
      })
      .where(eq(cc.id, tg.connectionId));
    await tx.delete(ts).where(eq(ts.tenantId, tenantId));
    await tx.execute(sql`select telegram_alert_links_clear()`);
    await audit.append(tx, tenantId, {
      action: 'channel.disconnected',
      actorType: 'system',
      subjectType: 'channel',
      subjectId: tg.connectionId,
      payload: {
        kind: auditCode('telegram'),
        connectionId: auditId(tg.connectionId),
        reason: auditCode('tenant_deletion'),
      },
    });
  }

  const [mail] = await tx
    .select({ connectionId: es.connectionId, domain: es.domain })
    .from(es)
    .where(eq(es.tenantId, tenantId))
    .for('update');
  const emailDomain = mail?.domain ?? null;
  if (mail && emailDomain) {
    await tx
      .update(es)
      .set({
        domainAddress: null,
        domain: null,
        domainState: null,
        dkimTokens: [],
        mailFromDomain: null,
        domainCheckedAt: null,
        domainVerifiedAt: null,
        domainFailingSince: null,
        version: sql`${es.version} + 1`,
      })
      .where(eq(es.tenantId, tenantId));
    await audit.append(tx, tenantId, {
      action: 'channel.domain_removed',
      actorType: 'system',
      subjectType: 'channel',
      subjectId: mail.connectionId,
      payload: { reason: auditCode('tenant_deletion') },
    });
  }
  return { liveKinds, telegramToken, emailDomain };
}
