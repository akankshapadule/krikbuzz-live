import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowDown, Loader2, RefreshCw, Send, ShieldAlert, ShieldCheck, WifiOff } from 'lucide-react';
import type {
  ChatMessage,
  ChatModerationInfo,
  StreamStatus,
  UserProfile,
} from '../types/contract';

export const MAX_CHAT_LENGTH = 500;

type DeliveryState = 'idle' | 'pending' | 'confirmed' | 'unconfirmed_timeout' | 'failed';

function createClientMessageId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

interface ChatPanelProps {
  matchId?: string;
  messages: ChatMessage[];
  user: UserProfile | null;
  remainingQuota: number;
  dataMode: 'live' | 'preview';
  streamStatus?: StreamStatus;
  loading?: boolean;
  loadingOlder?: boolean;
  hasMore?: boolean;
  error?: string | null;
  moderationInfo?: ChatModerationInfo | null;
  onOpenAuth: () => void;
  onSendMessage: (
    text: string,
    options?: { clientMessageId?: string }
  ) => Promise<{
    ok: boolean;
    status?: number;
    code?: string;
    message?: string;
    reconciled?: boolean;
    deduplicated?: boolean;
  }>;
  onReconcileChat?: (matchId?: string) => Promise<ChatMessage[]>;
  onLoadOlder?: () => Promise<void>;
  onRetry?: () => Promise<void>;
  compact?: boolean;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ChatPanel({
  matchId,
  messages,
  user,
  remainingQuota,
  dataMode,
  streamStatus = 'preview',
  loading = false,
  loadingOlder = false,
  hasMore = false,
  error: loadError = null,
  moderationInfo = null,
  onOpenAuth,
  onSendMessage,
  onReconcileChat,
  onLoadOlder,
  onRetry,
  compact = false,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [deliveryState, setDeliveryState] = useState<DeliveryState>('idle');
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [sendError, setSendError] = useState<{
    status?: number;
    code?: string;
    message: string;
  } | null>(null);
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);

  const sendingRef = useRef(false);
  const isMountedRef = useRef(true);
  const pendingDraftRef = useRef<{ text: string; clientMessageId: string } | null>(null);
  const timedOutPendingRef = useRef<{
    text: string;
    startedAt: number;
    clientMessageId: string;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const prevLengthRef = useRef(messages.length);
  const prevLastIdRef = useRef<string | null>(messages[messages.length - 1]?.id ?? null);
  const forceScrollNextRef = useRef(false);

  const sending = deliveryState === 'pending';
  const isReconnecting = dataMode === 'live' && streamStatus === 'reconnecting';

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setSendError(null);
    setDeliveryState('idle');
    pendingDraftRef.current = null;
    timedOutPendingRef.current = null;
  }, [matchId, dataMode]);

  // Auto-confirm a timed-out send as soon as the committed message arrives over WebSocket or reconciliation.
  useEffect(() => {
    const pending = timedOutPendingRef.current;
    if (!pending || !user) return;
    const confirmed = messages.some(
      (m) =>
        m.userId === user.id &&
        m.text.trim() === pending.text &&
        new Date(m.createdAt).getTime() >= pending.startedAt - 15_000
    );
    if (confirmed) {
      timedOutPendingRef.current = null;
      pendingDraftRef.current = null;
      setSendError(null);
      setDeliveryState('confirmed');
      setText((current) => (current.trim() === pending.text ? '' : current));
    }
  }, [messages, user]);

  // Briefly clear confirmed indicator once user continues
  useEffect(() => {
    if (deliveryState !== 'confirmed') return;
    const timer = globalThis.setTimeout(() => {
      if (isMountedRef.current) {
        setDeliveryState((prev) => (prev === 'confirmed' ? 'idle' : prev));
      }
    }, 2500);
    return () => globalThis.clearTimeout(timer);
  }, [deliveryState]);

  function updateNearBottom() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 72;
    isNearBottomRef.current = near;
    if (near && hasUnseenBelow) {
      setHasUnseenBelow(false);
    }
  }

  function scrollToBottom(behavior: ScrollBehavior = 'smooth') {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    isNearBottomRef.current = true;
    setHasUnseenBelow(false);
  }

  useEffect(() => {
    const newLastId = messages[messages.length - 1]?.id ?? null;
    const appendedAtEnd =
      messages.length > prevLengthRef.current &&
      newLastId !== null &&
      newLastId !== prevLastIdRef.current;

    if (forceScrollNextRef.current) {
      forceScrollNextRef.current = false;
      scrollToBottom('smooth');
    } else if (prevLengthRef.current === 0 && messages.length > 0) {
      scrollToBottom('auto');
    } else if (appendedAtEnd) {
      if (isNearBottomRef.current) {
        scrollToBottom('smooth');
      } else {
        setHasUnseenBelow(true);
      }
    }

    prevLengthRef.current = messages.length;
    prevLastIdRef.current = newLastId;
  }, [messages]);

  async function handleCheckDeliveryStatus() {
    const pending = timedOutPendingRef.current;
    if (!pending || !user || !onReconcileChat || checkingStatus) return;
    setCheckingStatus(true);
    try {
      const latest = await onReconcileChat(matchId);
      if (!isMountedRef.current) return;
      const delivered = latest.some(
        (m) =>
          m.userId === user.id &&
          m.text.trim() === pending.text &&
          new Date(m.createdAt).getTime() >= pending.startedAt - 15_000
      );
      if (delivered) {
        timedOutPendingRef.current = null;
        pendingDraftRef.current = null;
        setSendError(null);
        setDeliveryState('confirmed');
        setText((current) => (current.trim() === pending.text ? '' : current));
      } else {
        setSendError({
          status: 408,
          code: 'REQUEST_TIMEOUT',
          message:
            'Not visible in chat history yet. You can safely retry with the same message ID — it will not post twice.',
        });
      }
    } finally {
      if (isMountedRef.current) {
        setCheckingStatus(false);
      }
    }
  }

  async function submitCurrentMessage() {
    if (sendingRef.current) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      setDeliveryState('failed');
      setSendError({ status: 400, message: 'Message cannot be empty.' });
      return;
    }
    if (trimmed.length > MAX_CHAT_LENGTH) {
      setDeliveryState('failed');
      setSendError({
        status: 400,
        message: `Keep messages under ${MAX_CHAT_LENGTH} characters.`,
      });
      return;
    }

    // Reuse the exact same clientMessageId if retrying the same draft after a timeout or transient failure
    const clientMessageId =
      pendingDraftRef.current && pendingDraftRef.current.text === trimmed
        ? pendingDraftRef.current.clientMessageId
        : createClientMessageId();
    pendingDraftRef.current = { text: trimmed, clientMessageId };

    sendingRef.current = true;
    setDeliveryState('pending');
    setSendError(null);
    timedOutPendingRef.current = null;
    forceScrollNextRef.current = true;
    const startedAt = Date.now();
    try {
      const res = await onSendMessage(trimmed, { clientMessageId });
      if (!isMountedRef.current) return;
      if (res.ok) {
        timedOutPendingRef.current = null;
        pendingDraftRef.current = null;
        setSendError(null);
        setDeliveryState('confirmed');
        setText('');
      } else if (res.code === 'REQUEST_ABORTED') {
        // Intentional request cancellation should never surface a red error banner
        forceScrollNextRef.current = false;
        setDeliveryState('idle');
      } else if (res.code === 'REQUEST_TIMEOUT') {
        forceScrollNextRef.current = false;
        timedOutPendingRef.current = { text: trimmed, startedAt, clientMessageId };
        setDeliveryState('unconfirmed_timeout');
        setSendError({
          status: 408,
          code: 'REQUEST_TIMEOUT',
          message:
            res.message ??
            'Delivery could not be confirmed yet. Check status before retrying so you do not send a duplicate.',
        });
      } else {
        forceScrollNextRef.current = false;
        // Rejected (422), rate-limited (429), or validation error (400) should get a fresh key on revised send
        if (res.status === 422 || res.status === 429 || res.status === 400) {
          pendingDraftRef.current = null;
        }
        setDeliveryState('failed');
        setSendError({
          status: res.status,
          code: res.code,
          message: res.message ?? 'Message could not be sent.',
        });
      }
    } finally {
      sendingRef.current = false;
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitCurrentMessage();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitCurrentMessage();
    }
  }

  async function handleLoadOlder() {
    if (!onLoadOlder || loadingOlder) return;
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    await onLoadOlder();
    if (el) {
      requestAnimationFrame(() => {
        el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
      });
    }
  }

  const moderationLabel =
    dataMode === 'preview'
      ? 'Local preview · not persisted'
      : moderationInfo?.aiEnabled
      ? 'Gemini AI moderation active'
      : 'Rule-based filter active';

  return (
    <section
      aria-label="Live fan chat"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 flex flex-col overflow-hidden"
    >
      <div className="px-4 sm:px-5 py-4 border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">Fan chat</h2>
          <p className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
            {dataMode === 'live' && (
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  moderationInfo?.aiEnabled ? 'text-[#22C55E]' : 'text-amber-400'
                }`}
                aria-hidden="true"
              />
            )}
            <span>5 messages / 10s · {moderationLabel}</span>
          </p>
        </div>
        {user && (
          <span
            aria-live="polite"
            className={`font-mono text-xs tabular-nums ${
              remainingQuota === 0 ? 'text-amber-400 font-semibold' : 'text-slate-400'
            }`}
          >
            {remainingQuota}/5 left
          </span>
        )}
      </div>

      {isReconnecting && (
        <div
          role="status"
          aria-live="polite"
          className="px-4 py-2 bg-amber-500/10 border-b border-amber-400/20 flex items-center gap-2 text-xs text-amber-300"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Reconnecting to live chat stream… missed messages will sync automatically.</span>
        </div>
      )}

      {/* Message stream */}
      <div className="relative flex-1">
        <div
          ref={scrollRef}
          onScroll={updateNearBottom}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          className={`overflow-y-auto divide-y divide-slate-400/10 ${
            compact ? 'max-h-[340px]' : 'min-h-[320px] max-h-[500px]'
          }`}
        >
          {hasMore && onLoadOlder && (
            <div className="px-4 py-2.5 text-center border-b border-slate-400/10">
              <button
                type="button"
                onClick={() => void handleLoadOlder()}
                disabled={loadingOlder}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 hover:bg-slate-800 border border-slate-400/15 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {loadingOlder && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                <span>{loadingOlder ? 'Loading older…' : 'Load older messages'}</span>
              </button>
            </div>
          )}

          {loading ? (
            <div className="p-5 space-y-4" aria-label="Loading chat messages">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="animate-pulse space-y-2">
                  <div className="h-3 w-28 rounded bg-slate-800" />
                  <div className="h-3.5 w-3/4 rounded bg-slate-800/80" />
                </div>
              ))}
            </div>
          ) : loadError && messages.length === 0 ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-sm text-red-300">{loadError}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={() => void onRetry()}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-lg text-xs font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-400/20 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Retry loading chat
                </button>
              )}
            </div>
          ) : messages.length === 0 ? (
            <p className="p-6 text-sm text-slate-400 text-center">
              No fan messages in this match room yet. Start the conversation below.
            </p>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className="px-4 sm:px-5 py-3.5 space-y-1">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-200">
                    {msg.userName}
                    {msg.userRole === 'admin' && (
                      <span className="text-[#22C55E] ml-1.5 font-normal">Admin</span>
                    )}
                  </span>
                  <time
                    dateTime={msg.createdAt}
                    className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0"
                  >
                    {formatTime(msg.createdAt)}
                  </time>
                </div>
                <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
                  {msg.text}
                </p>
              </div>
            ))
          )}
        </div>

        {hasUnseenBelow && (
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#22C55E] text-[#06210F] shadow-lg hover:bg-[#16A34A] hover:text-white transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
            New messages
          </button>
        )}
      </div>

      {/* Composer */}
      <div className="p-4 border-t border-slate-400/15 bg-[#0E1522] space-y-2.5">
        {deliveryState === 'unconfirmed_timeout' && sendError && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-start justify-between gap-2 text-xs rounded-lg px-3 py-2.5 border text-amber-200 bg-amber-500/10 border-amber-400/25"
          >
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" aria-hidden="true" />
              <span>{sendError.message}</span>
            </div>
            {onReconcileChat && (
              <button
                type="button"
                onClick={() => void handleCheckDeliveryStatus()}
                disabled={checkingStatus}
                className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold text-amber-100 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 transition-colors disabled:opacity-50 cursor-pointer shrink-0"
              >
                {checkingStatus ? (
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="w-3 h-3" aria-hidden="true" />
                )}
                <span>{checkingStatus ? 'Checking…' : 'Check status'}</span>
              </button>
            )}
          </div>
        )}

        {deliveryState === 'failed' && sendError && sendError.code !== 'REQUEST_ABORTED' && (
          <div
            role="alert"
            className={`flex items-start gap-2 text-xs rounded-lg px-3 py-2 border ${
              sendError.status === 429
                ? 'text-amber-200 bg-amber-500/10 border-amber-400/25'
                : 'text-red-300 bg-red-500/10 border-red-400/25'
            }`}
          >
            <ShieldAlert
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                sendError.status === 429 ? 'text-amber-400' : 'text-red-400'
              }`}
              aria-hidden="true"
            />
            <span>
              {sendError.status === 422
                ? 'Your message was rejected by moderation. Please revise it to keep the chat respectful and try again.'
                : sendError.status === 429
                ? `You're sending messages too quickly (max 5 per 10s). ${sendError.message}`
                : sendError.code === 'MODERATION_QUOTA_EXHAUSTED'
                ? 'AI moderation quota is currently exhausted. Please try again later.'
                : sendError.code === 'MODERATION_COOLDOWN' || sendError.code === 'MODERATION_RATE_LIMITED'
                ? 'Moderation is briefly cooling down due to high traffic. Please wait a few seconds and retry.'
                : sendError.message}
            </span>
          </div>
        )}

        {user ? (
          <form onSubmit={handleSubmit} className="space-y-2">
            <div className="flex items-end gap-2">
              <label
                htmlFor={compact ? 'chat-input-compact' : 'chat-input-full'}
                className="sr-only"
              >
                Write a message to fan chat (Enter to send, Shift+Enter for new line)
              </label>
              <textarea
                id={compact ? 'chat-input-compact' : 'chat-input-full'}
                rows={compact ? 1 : 2}
                value={text}
                disabled={sending}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setText(nextVal);
                  if (pendingDraftRef.current && nextVal.trim() !== pendingDraftRef.current.text) {
                    pendingDraftRef.current = null;
                    timedOutPendingRef.current = null;
                  }
                  if (sendError && sendError.status !== 429) {
                    setSendError(null);
                    setDeliveryState('idle');
                  }
                }}
                onKeyDown={handleKeyDown}
                maxLength={MAX_CHAT_LENGTH}
                placeholder="React to the latest ball… (Enter to send, Shift+Enter for newline)"
                className="flex-1 min-h-[44px] max-h-[120px] px-3.5 py-2.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none disabled:opacity-60 resize-y"
              />
              <button
                type="submit"
                disabled={sending || checkingStatus || !text.trim()}
                aria-label="Send chat message"
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-4 rounded-lg text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
              >
                {sending ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="w-4 h-4" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {sending
                    ? 'Checking'
                    : deliveryState === 'unconfirmed_timeout'
                    ? 'Retry'
                    : 'Send'}
                </span>
              </button>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span
                aria-live="polite"
                className={
                  deliveryState === 'confirmed'
                    ? 'text-[#22C55E] font-medium'
                    : deliveryState === 'pending'
                    ? 'text-slate-200 font-medium'
                    : deliveryState === 'failed'
                    ? 'text-red-300'
                    : deliveryState === 'unconfirmed_timeout'
                    ? 'text-amber-300'
                    : 'text-slate-500'
                }
              >
                {deliveryState === 'pending'
                  ? 'Checking message...'
                  : deliveryState === 'confirmed'
                  ? 'Message delivered'
                  : deliveryState === 'unconfirmed_timeout'
                  ? 'Delivery unconfirmed'
                  : deliveryState === 'failed'
                  ? 'Message not sent'
                  : 'Enter to send · Shift+Enter for new line'}
              </span>
              <span
                className={`font-mono tabular-nums ${
                  text.length >= 450 ? 'text-amber-400' : 'text-slate-500'
                }`}
              >
                {text.length}/{MAX_CHAT_LENGTH}
              </span>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={onOpenAuth}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-medium text-white bg-slate-800 hover:bg-slate-700 border border-slate-400/20 transition-colors cursor-pointer"
          >
            Sign in to join match chat
          </button>
        )}
      </div>
    </section>
  );
}
