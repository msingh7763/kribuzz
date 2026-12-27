import { useState, type FormEvent } from 'react';
import { Mic, MicOff, Sparkles, Volume2, VolumeX } from 'lucide-react';
import type { AskResponse } from '../../shared/types.ts';
import { ApiError, api } from '../api.ts';

interface AskMatchProps {
  matchId: string;
}

interface QAItem {
  id: string;
  question: string;
  response: AskResponse;
}

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who has the most wickets?',
  'What is the current run rate?',
  'How many sixes so far?',
  'What is the weather?',
];

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

export function AskMatch({ matchId }: AskMatchProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakOut, setSpeakOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QAItem[]>([]);

  const speechAvailable =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  const askQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const response = await api.ask(matchId, trimmed);
      setHistory((prev) => [
        { id: `${Date.now()}`, question: trimmed, response },
        ...prev.slice(0, 14),
      ]);
      setQuestion('');
      if (speakOut && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(response.answer);
        utter.rate = 1.05;
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to query match AI.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void askQuestion(question);
  };

  const handleVoice = () => {
    if (!speechAvailable) {
      setError('Voice recognition is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setListening(true);
    setError(null);

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setQuestion(transcript);
        void askQuestion(transcript);
      }
    };
    recognition.onerror = () => {
      setError('Could not capture voice input. Please try again.');
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
    };

    try {
      recognition.start();
    } catch {
      setListening(false);
    }
  };

  return (
    <section className="card" aria-label="Ask the match AI">
      <div className="card-header">
        <h2 className="card-title">
          <Sparkles size={15} color="#8b5cf6" aria-hidden="true" />
          Ask the Match
        </h2>
        <button
          type="button"
          className="btn btn-sm btn-icon"
          onClick={() => setSpeakOut((v) => !v)}
          aria-pressed={speakOut}
          aria-label={speakOut ? 'Disable read aloud' : 'Enable read aloud'}
          title={speakOut ? 'Read answers aloud: ON' : 'Read answers aloud: OFF'}
        >
          {speakOut ? <Volume2 size={14} color="#10b981" /> : <VolumeX size={14} />}
        </button>
      </div>

      <div className="card-body">
        <div className="quick-chips" role="group" aria-label="Suggested questions">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className="chip"
              disabled={loading}
              onClick={() => void askQuestion(s)}
            >
              {s}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="composer" style={{ marginTop: 0, marginBottom: 10 }}>
          <label htmlFor="ask-match-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-match-input"
            className="input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about scores, batters, wickets..."
            disabled={loading}
          />
          {speechAvailable && (
            <button
              type="button"
              className={`btn btn-icon mic-btn ${listening ? 'listening' : ''}`}
              onClick={handleVoice}
              disabled={loading || listening}
              aria-label="Ask using voice"
              title="Voice Ask the Match"
            >
              {listening ? <MicOff size={15} /> : <Mic size={15} />}
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || !question.trim()}
          >
            {loading ? '...' : 'Ask'}
          </button>
        </form>

        {error && (
          <div className="alert error" role="alert" style={{ marginBottom: 8 }}>
            {error}
          </div>
        )}

        <div className="scroll-area" style={{ maxHeight: 300 }}>
          {history.length === 0 ? (
            <div className="empty-state">
              Grounded strictly in stored ball-by-ball stats — never invents a number, and refuses questions outside match data.
            </div>
          ) : (
            history.map((item) => (
              <div key={item.id} className="qa-card">
                <div className="qa-q">Q: {item.question}</div>
                <div style={{ marginBottom: 6 }}>{item.response.answer}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`ai-pill ${item.response.refused ? 'refused' : 'grounded'}`}>
                    {item.response.refused ? 'Out of scope / Refused' : 'Grounded in DB'}
                  </span>
                  <span className="ai-pill">{item.response.mode.toUpperCase()}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
