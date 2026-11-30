import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
} from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';
import { createQueueClient, type QueueMessage } from './queue.js';

describe('queue consume (FEAT-062 §5.6)', () => {
  it('gives each message an extendVisibility that sends ChangeMessageVisibility with its receipt handle', async () => {
    const client = createQueueClient({ region: 'ap-southeast-1', endpoint: 'http://127.0.0.1:1' });
    const ac = new AbortController();
    const sent: unknown[] = [];
    let received = false;
    client.sqs.send = (async (cmd: unknown) => {
      sent.push(cmd);
      if (cmd instanceof ReceiveMessageCommand) {
        if (received) {
          ac.abort();
          return { Messages: [] };
        }
        received = true;
        return {
          Messages: [
            {
              MessageId: 'm1',
              ReceiptHandle: 'rh-1',
              Body: '{"kind":"tenant_export"}',
              Attributes: { ApproximateReceiveCount: '2' },
              MessageAttributes: { outboxId: { DataType: 'String', StringValue: 'o1' } },
            },
          ],
        };
      }
      return {};
    }) as typeof client.sqs.send;
    const seen: QueueMessage<{ kind: string }>[] = [];
    await client.consume<{ kind: string }>(
      { queueUrl: 'https://sqs.test/q.fifo', signal: ac.signal, maxMessages: 1 },
      async (msg) => {
        seen.push(msg);
        await msg.extendVisibility!(900);
      },
    );
    expect(seen.map((m) => [m.id, m.body.kind, m.receiveCount])).toEqual([
      ['o1', 'tenant_export', 2],
    ]);
    const change = sent.find((c) => c instanceof ChangeMessageVisibilityCommand) as
      ChangeMessageVisibilityCommand | undefined;
    expect(change?.input).toEqual({
      QueueUrl: 'https://sqs.test/q.fifo',
      ReceiptHandle: 'rh-1',
      VisibilityTimeout: 900,
    });
    // The visibility change comes before the delete that ends the job.
    const idx = (k: unknown) => sent.findIndex((c) => c instanceof (k as never));
    expect(idx(ChangeMessageVisibilityCommand)).toBeLessThan(idx(DeleteMessageCommand));
  });
});
