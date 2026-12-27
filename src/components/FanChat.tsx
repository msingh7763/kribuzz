import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageSquare, Send, ShieldCheck } from 'lucide-react';
import type { ChatMessage, User } from '../../shared/types.ts';
import { ApiError, api } from '../api.ts';

interface FanChatProps {
  matchId: string;
  messages: ChatMessage[];
  user: User | null;
  onRequireAuth: () => void;
}

export function FanChat({ matchId, messages, user, onRequireAuth }: FanChatProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setError(null);
    try {
      await api.sendChat(matchId, trimmed);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setError(`Blocked by AI moderation (422): ${err.message}`);
        } else if (err.status === 429) {
          setError(`Slow down! ${err.message}`);
        } else {
          setError(err.message);
        }
      } else {
        setError('Failed to send message.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card" aria-label="Live fan chat">
      <div className="card-header">
        <h2 className="card-title">
          <MessageSquare size={15} color="#0ea5e9" aria-hidden="true" />
          Fan Chat
        </h2>
        <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <ShieldCheck size={12} color="#10b981" /> AI moderated · 5 / 10s
        </span>
      </div>

      <div className="card-body">
        <div className="scroll-area" role="log" aria-live="polite">
          {messages.length === 0 ? (
            <div className="empty-state">
              No messages yet. Cheer your team — keep it friendly!
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`chat-msg ${user?.id === m.userId ? 'mine' : ''}`}
              >
                <div className="chat-meta">
                  <span>
                    <span className="chat-author">{m.userName}</span>
                    {m.userRole === 'admin' && <span className="role-tag">ADMIN</span>}
                  </span>
                  <span className="tabular">
                    {new Date(m.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div style={{ lineHeight: 1.4, wordBreak: 'break-word' }}>{m.text}</div>
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>

        <form onSubmit={handleSubmit} className="composer">
          <label htmlFor="fan-chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="fan-chat-input"
            className="input"
            type="text"
            maxLength={400}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={user ? 'Say something to the crowd...' : 'Sign in to join fan chat'}
            disabled={sending}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={sending || (Boolean(user) && !text.trim())}
            aria-label="Send chat message"
          >
            <Send size={15} />
          </button>
        </form>

        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
