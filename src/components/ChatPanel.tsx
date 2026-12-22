import { useState, type FormEvent } from 'react';
import { Send, ShieldAlert } from 'lucide-react';
import type { ChatMessage, UserProfile } from '../types/contract';

interface ChatPanelProps {
  messages: ChatMessage[];
  user: UserProfile | null;
  remainingQuota: number;
  backendAvailable: boolean;
  onOpenAuth: () => void;
  onSendMessage: (text: string) => Promise<{ ok: boolean; status?: number; message?: string }>;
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
  messages,
  user,
  remainingQuota,
  backendAvailable,
  onOpenAuth,
  onSendMessage,
  compact = false,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await onSendMessage(text);
      if (res.ok) {
        setText('');
      } else {
        setError({ status: res.status, message: res.message ?? 'Message could not be sent.' });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-label="Live fan chat"
      className="rounded-2xl bg-[#111827] border border-slate-400/15 flex flex-col overflow-hidden"
    >
      <div className="px-4 sm:px-5 py-4 border-b border-slate-400/15 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-semibold text-white">Fan chat</h2>
          <p className="text-xs text-slate-400">
            5 messages / 10s · {backendAvailable ? 'Server AI moderation active' : 'Local preview · AI moderation connects in Phase 4'}
          </p>
        </div>
        {user && (
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {remainingQuota}/5 left
          </span>
        )}
      </div>

      {/* Message stream */}
      <div
        className={`flex-1 overflow-y-auto divide-y divide-slate-400/10 ${
          compact ? 'max-h-[340px]' : 'min-h-[300px] max-h-[480px]'
        }`}
      >
        {messages.length === 0 ? (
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
              <p className="text-sm text-slate-200 leading-relaxed break-words">{msg.text}</p>
            </div>
          ))
        )}
      </div>

      {/* Composer */}
      <div className="p-4 border-t border-slate-400/15 bg-[#0E1522] space-y-2.5">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 text-xs text-red-300 bg-red-500/10 border border-red-400/25 rounded-lg px-3 py-2"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-400" aria-hidden="true" />
            <span>
              {error.status === 422 ? 'Blocked by moderation: ' : ''}
              {error.message}
            </span>
          </div>
        )}

        {user ? (
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <label htmlFor={compact ? 'chat-input-compact' : 'chat-input-full'} className="sr-only">
              Write a message to fan chat
            </label>
            <input
              id={compact ? 'chat-input-compact' : 'chat-input-full'}
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={280}
              placeholder="React to the latest ball..."
              className="flex-1 min-h-[44px] px-3.5 rounded-lg bg-[#0B0F17] border border-slate-400/20 text-sm text-white placeholder:text-slate-500 focus:border-[#22C55E] focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label="Send chat message"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] px-4 rounded-lg text-sm font-semibold bg-[#22C55E] text-[#06210F] hover:bg-[#16A34A] hover:text-white transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Send</span>
            </button>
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
