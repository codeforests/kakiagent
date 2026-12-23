import {
  MemberEvent,
  RealtimeEvent,
  type ConversationList,
  type ConversationSummary,
  type ConversationThread,
  type Me,
  type Message,
} from '@kaki/contracts';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { AI_STATUS_KEY } from './ai-status.ts';
import { HOME_KEY } from './home.ts';
import { appendMessage, applySummary, COUNTS_KEY, filterOfKey, threadKey } from './inbox.ts';

export type LiveState = 'connecting' | 'live' | 'offline';

/** Visitor messages seen live, for the list's polite announcement (throttled by the page). */
export const inboxEvents = new EventTarget();

/** Approval changes seen live (FEAT-055): the queue announces rows decided by someone else. */
export const approvalEvents = new EventTarget();
export class ApprovalNotice extends Event {
  readonly id: string;
  readonly status: string;
  constructor(id: string, status: string) {
    super('approval');
    this.id = id;
    this.status = status;
  }
}

/** Events for the signed-in member only (FEAT-043): the shell turns them into toasts. */
export const memberEvents = new EventTarget();
/** The member events about a conversation (not FEAT-010's `role_changed`). */
export type ConversationMemberEvent = Exclude<MemberEvent, { type: 'role_changed' }>;
export class MemberEventNotice extends Event {
  readonly event: ConversationMemberEvent;
  constructor(event: ConversationMemberEvent) {
    super('member');
    this.event = event;
  }
}

// The socket lives in the shell (one per tab, so member toasts reach any page); the
// inbox reads its state from here.
let liveState: LiveState = 'connecting';
const liveListeners = new Set<() => void>();
function setLive(next: LiveState) {
  liveState = next;
  for (const l of liveListeners) l();
}
export const useLiveState = () =>
  useSyncExternalStore(
    (l) => {
      liveListeners.add(l);
      return () => liveListeners.delete(l);
    },
    () => liveState,
  );

const meIdOf = (queryClient: QueryClient) => queryClient.getQueryData<Me>(['me'])?.user.id ?? null;

type ListData = InfiniteData<ConversationList, unknown>;

/** A changed conversation patches every cached list view and the open thread. */
export function onConversation(queryClient: QueryClient, summary: ConversationSummary) {
  for (const [key] of queryClient.getQueriesData<ListData>({ queryKey: ['conversations'] })) {
    const filter = filterOfKey(key);
    const meId = meIdOf(queryClient);
    queryClient.setQueryData<ListData>(key, (old) => applySummary(old, summary, filter, meId));
  }
  void queryClient.invalidateQueries({ queryKey: COUNTS_KEY });
  void queryClient.invalidateQueries({ queryKey: HOME_KEY });
  const thread = queryClient.getQueryData<ConversationThread>(threadKey(summary.id));
  // A state or flag change needs the new version and divider: refetch the thread.
  if (
    thread &&
    (thread.conversation.status !== summary.status ||
      thread.conversation.flaggedAt !== summary.flaggedAt ||
      thread.conversation.owner?.userId !== summary.owner?.userId ||
      thread.conversation.escalation?.id !== summary.escalation?.id ||
      thread.conversation.escalation?.assignee?.userId !== summary.escalation?.assignee?.userId ||
      thread.conversation.escalation?.reminders !== summary.escalation?.reminders)
  )
    void queryClient.invalidateQueries({ queryKey: threadKey(summary.id) });
}

/**
 * A stored message appends to the cached thread; an AI answer also refetches it for its
 * fact chips, a staff or system one for its author (the socket's `Message` has no
 * `authorUserId`, so "You" needs the thread's copy).
 */
export function onMessage(queryClient: QueryClient, message: Message) {
  const key = threadKey(message.conversationId);
  const thread = queryClient.getQueryData<ConversationThread>(key);
  if (thread) {
    queryClient.setQueryData<ConversationThread>(key, (old) => appendMessage(old, message));
    if (message.author !== 'visitor') void queryClient.invalidateQueries({ queryKey: key });
  }
  if (message.author === 'visitor') inboxEvents.dispatchEvent(new Event('visitor-message'));
}

/**
 * The dashboard WebSocket (ADR-017). Events patch the inbox lists and the open thread;
 * on every (re)connect lists, counts and threads are refetched, because pub/sub only
 * notifies and Postgres is the record.
 */
export function useInboxSocket(enabled = true): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let attempt = 0;

    const connect = () => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
      socket = new WebSocket(url);
      socket.onmessage = (e) => {
        const data = JSON.parse(String(e.data)) as { type: string };
        if (data.type === 'ready') {
          attempt = 0;
          setLive('live');
          void queryClient.invalidateQueries({ queryKey: ['conversations'] });
          void queryClient.invalidateQueries({ queryKey: COUNTS_KEY });
          void queryClient.invalidateQueries({ queryKey: ['conversation'] });
          void queryClient.invalidateQueries({ queryKey: ['approvals'] });
          void queryClient.invalidateQueries({ queryKey: HOME_KEY });
          return;
        }
        const member = MemberEvent.safeParse(data);
        if (member.success) {
          const m = member.data;
          if (m.type === 'role_changed') {
            // An accepted ownership transfer (FEAT-010): my role changed, so does what I see.
            void queryClient.invalidateQueries({ queryKey: ['me'] });
            void queryClient.invalidateQueries({ queryKey: ['ownership'] });
            void queryClient.invalidateQueries({ queryKey: ['ownership-incoming'] });
            return;
          }
          // Taken from me: the open thread's dock becomes the owned bar.
          void queryClient.invalidateQueries({ queryKey: threadKey(m.conversationId) });
          memberEvents.dispatchEvent(new MemberEventNotice(m));
          return;
        }
        const event = RealtimeEvent.safeParse(data);
        if (!event.success) return;
        // The kill switch changed (FEAT-057): a nudge to refetch the status.
        if (event.data.type === 'ai_status')
          void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
        else if (event.data.type === 'conversation')
          onConversation(queryClient, event.data.conversation);
        else if (event.data.type === 'message') onMessage(queryClient, event.data.message);
        else if (event.data.type === 'approval') {
          // A draft, a decision or an expiry (FEAT-055): the queue, its count and the page.
          void queryClient.invalidateQueries({ queryKey: ['approvals'] });
          void queryClient.invalidateQueries({ queryKey: ['approval', event.data.id] });
          void queryClient.invalidateQueries({ queryKey: HOME_KEY });
          approvalEvents.dispatchEvent(new ApprovalNotice(event.data.id, event.data.status));
        }
      };
      socket.onclose = (e) => {
        if (closed) return;
        setLive('offline');
        // Refused for the session (4401) or the workspace (4403, also `TENANT_SUSPENDED_CLOSE`
        // when an operator suspends it, FEAT-070 §5.5): `me` routes the user to sign in,
        // create a workspace or the suspended page, so don't retry (FEAT-005 §3.6).
        if (e.code === 4401 || e.code === 4403) {
          void queryClient.invalidateQueries({ queryKey: ['me'] });
          return;
        }
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempt++));
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket?.close();
      setLive('connecting');
    };
  }, [queryClient, enabled]);
}
