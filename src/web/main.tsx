import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  traces?: string[];
  pending?: boolean;
};

type Cart = {
  restaurant: { id: string; name: string } | null;
  items: Array<{
    id: string;
    quantity: number;
    lineTotal: number;
    dish: { name: string };
  }>;
  total: number;
};

const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const initialToken = localStorage.getItem('twiggy_token') ?? '';
const initialConversation = localStorage.getItem('twiggy_conversation') ?? '';

function App() {
  const [token, setToken] = useState(initialToken);
  const [conversationId, setConversationId] = useState(initialConversation);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (token) {
      void refreshCart(token);
      if (conversationId) {
        void loadConversation(token, conversationId);
      }
    }
  }, [token]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function refreshCart(authToken: string) {
    try {
      const response = await fetch('/api/cart', { headers: authHeaders(authToken) });
      if (response.ok) {
        setCart(await response.json() as Cart);
      }
    } catch (requestError) {
      setError(messageOf(requestError));
    }
  }

  async function loadConversation(authToken: string, id: string) {
    try {
      const response = await fetch(`/api/chat/${encodeURIComponent(id)}`, {
        headers: authHeaders(authToken),
      });
      if (response.ok) {
        const data = await response.json() as { messages: ChatMessage[] };
        setMessages(data.messages);
      }
    } catch (requestError) {
      setError(messageOf(requestError));
    }
  }

  async function authenticate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const mode = String(formData.get('mode'));
    const payload = {
      email: String(formData.get('email')),
      password: String(formData.get('password')),
      diet: String(formData.get('diet')),
      allergens: String(formData.get('allergens'))
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      city: String(formData.get('city')),
      address: String(formData.get('address')),
    };
    setError('');
    try {
      const response = await fetch(mode === 'signup' ? '/api/auth/signup' : '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json() as { token?: string; error?: { message?: string } };
      if (!response.ok || !data.token) {
        setError(data.error?.message ?? 'Could not sign in. Please check your details.');
        return;
      }
      localStorage.setItem('twiggy_token', data.token);
      setToken(data.token);
      setMessages([]);
    } catch (requestError) {
      setError(messageOf(requestError));
    }
  }

  function signOut() {
    localStorage.removeItem('twiggy_token');
    localStorage.removeItem('twiggy_conversation');
    setToken('');
    setConversationId('');
    setMessages([]);
    setCart(null);
  }

  async function sendMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || busy) return;
    setDraft('');
    setError('');
    setBusy(true);
    const assistantIndex = messages.length + 1;
    setMessages((current) => [
      ...current,
      { role: 'user', content: message },
      { role: 'assistant', content: '', traces: [], pending: true },
    ]);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { ...authHeaders(token), 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(conversationId ? { conversationId } : {}),
          message,
        }),
      });
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({})) as {
          error?: { message?: string };
        };
        throw new Error(data.error?.message ?? `Chat request failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const line = block.split('\n').find((item) => item.startsWith('data: '));
          if (!line) continue;
          handleStreamEvent(JSON.parse(line.slice(6)) as Record<string, unknown>, assistantIndex);
        }
      }
      await refreshCart(token);
    } catch (requestError) {
      setError(messageOf(requestError));
      setMessages((current) => current.map((item, index) =>
        index === assistantIndex ? { ...item, pending: false } : item,
      ));
    } finally {
      setBusy(false);
    }
  }

  function handleStreamEvent(event: Record<string, unknown>, assistantIndex: number) {
    if (event.type === 'conversation' && typeof event.conversationId === 'string') {
      setConversationId(event.conversationId);
      localStorage.setItem('twiggy_conversation', event.conversationId);
    } else if (event.type === 'text-delta' && typeof event.text === 'string') {
      setMessages((current) => current.map((item, index) =>
        index === assistantIndex ? { ...item, content: item.content + event.text } : item,
      ));
    } else if (event.type === 'tool-call') {
      const label = `Using ${String(event.toolName).replaceAll('_', ' ')}…`;
      setMessages((current) => current.map((item, index) =>
        index === assistantIndex
          ? { ...item, traces: [...(item.traces ?? []), label] }
          : item,
      ));
    } else if (event.type === 'tool-result') {
      const label = `${String(event.toolName).replaceAll('_', ' ')} returned ${safePreview(event.output)}`;
      setMessages((current) => current.map((item, index) =>
        index === assistantIndex
          ? { ...item, traces: [...(item.traces ?? []), label] }
          : item,
      ));
    } else if (event.type === 'error' && typeof event.message === 'string') {
      setError(event.message);
    } else if (event.type === 'done') {
      setMessages((current) => current.map((item, index) =>
        index === assistantIndex ? { ...item, pending: false } : item,
      ));
    }
  }

  if (!token) {
    return <AuthPage onSubmit={authenticate} error={error} />;
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Twiggy Genie home">
          <span className="brand-mark">t</span>
          <span>Twiggy <b>Genie</b></span>
        </a>
        <div className="topbar-right">
          <span className="secure-label"><span className="status-dot" /> Your safe food assistant</span>
          <button className="text-button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <div className="workspace">
        <section className="chat-panel">
          <div className="conversation-header">
            <div>
              <p className="eyebrow">YOUR FOOD, YOUR RULES</p>
              <h1>What sounds good?</h1>
              <p className="subheading">Tell Genie what you’re craving. Your dietary needs stay protected.</p>
            </div>
            <div className="diet-chip"><span>✦</span> Profile-aware</div>
          </div>

          <div className="messages">
            {messages.length === 0 && (
              <div className="welcome-card">
                <div className="sparkle">✳</div>
                <h2>Hi, I’m Genie.</h2>
                <p>I can find something delicious around you while respecting your diet and allergens.</p>
                <div className="suggestions">
                  {[
                    'Spicy vegetarian dinner under ₹300',
                    'Show me Jain-friendly dishes nearby',
                    'Something without peanuts, ready in 30 minutes',
                  ].map((suggestion) => (
                    <button key={suggestion} onClick={() => setDraft(suggestion)}>{suggestion}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((item, index) => (
              <article className={`message ${item.role}`} key={`${index}-${item.role}`}>
                <div className="message-avatar">{item.role === 'assistant' ? 't' : 'you'}</div>
                <div className="message-body">
                  {item.traces?.map((trace, traceIndex) => (
                    <div className="tool-trace" key={`${traceIndex}-${trace.slice(0, 20)}`}>
                      <span className="trace-dot" />{trace}
                    </div>
                  ))}
                  {item.content && <p className="message-text">{item.content}</p>}
                  {item.pending && !item.content && <div className="typing-indicator"><i /><i /><i /></div>}
                </div>
              </article>
            ))}
            {error && <div className="inline-error">{error}</div>}
            <div ref={bottomRef} />
          </div>

          <form className="composer" onSubmit={sendMessage}>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Tell Genie what you're craving…"
              rows={2}
              maxLength={4_000}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="composer-footer">
              <span>Genie always asks before placing your order.</span>
              <button className="send-button" type="submit" disabled={busy || !draft.trim()}>
                {busy ? 'Thinking…' : 'Send'} <span>↗</span>
              </button>
            </div>
          </form>
        </section>

        <aside className="cart-panel">
          <div className="cart-title">
            <div>
              <p className="eyebrow">YOUR ORDER</p>
              <h2>Cart <span>{cart?.items.length ?? 0}</span></h2>
            </div>
            <span className="cart-icon">▤</span>
          </div>
          {!cart || cart.items.length === 0 ? (
            <div className="empty-cart">
              <div className="empty-illustration">♧</div>
              <h3>Your cart is waiting</h3>
              <p>Ask Genie to find a dish you’ll love. It’ll appear here before you order.</p>
            </div>
          ) : (
            <>
              {cart.restaurant && <div className="restaurant-label">{cart.restaurant.name}</div>}
              <div className="cart-items">
                {cart.items.map((item) => (
                  <div className="cart-item" key={item.id}>
                    <span><b>{item.quantity}×</b> {item.dish.name}</span>
                    <span>₹{item.lineTotal}</span>
                  </div>
                ))}
              </div>
              <div className="cart-total"><span>Total</span><strong>₹{cart.total}</strong></div>
              <div className="cart-note"><span>✓</span> You’ll review the full total before confirming.</div>
            </>
          )}
          <div className="safety-card">
            <div className="safety-icon">♡</div>
            <div><b>Safety comes first</b><p>Diet and allergen checks happen before every cart update and order.</p></div>
          </div>
        </aside>
      </div>
      <footer className="footer"><span>Twiggy Genie</span><span>Made for mindful meals</span></footer>
    </main>
  );
}

function AuthPage({ onSubmit, error }: {
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  error: string;
}) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  return (
    <main className="auth-page">
      <section className="auth-card">
        <a className="brand auth-brand" href="/"><span className="brand-mark">t</span><span>Twiggy <b>Genie</b></span></a>
        <p className="eyebrow">GOOD FOOD, GOOD TO GO</p>
        <h1>{mode === 'login' ? 'Welcome back.' : 'Let’s get to know you.'}</h1>
        <p className="subheading">Your cravings, your choices, your safety.</p>
        <form className="auth-form" onSubmit={onSubmit}>
          <input type="hidden" name="mode" value={mode} />
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Password<input name="password" type="password" minLength={mode === 'signup' ? 12 : 1} required autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
          {mode === 'signup' && (
            <>
              <div className="form-grid">
                <label>Diet
                  <select name="diet"><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select>
                </label>
                <label>City
                  <select name="city">{cities.map((city) => <option key={city}>{city}</option>)}</select>
                </label>
              </div>
              <label>Allergens <span className="field-note">(comma separated)</span><input name="allergens" placeholder="peanut, dairy" /></label>
              <label>Delivery address<input name="address" required minLength={1} maxLength={500} autoComplete="street-address" /></label>
            </>
          )}
          {error && <div className="inline-error">{error}</div>}
          <button className="primary-button" type="submit">{mode === 'login' ? 'Sign in' : 'Create account'} <span>→</span></button>
        </form>
        <p className="mode-toggle">
          {mode === 'login' ? 'New to Twiggy Genie?' : 'Already have an account?'}
          <button onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? 'Create account' : 'Sign in'}
          </button>
        </p>
      </section>
      <div className="auth-side"><div className="auth-side-art">✳</div><h2>A little more<br />care in every bite.</h2><p>Menus, recommendations and orders that respect what matters to you.</p><div className="auth-side-bottom">Thoughtful food, delivered.</div></div>
    </main>
  );
}

function authHeaders(authToken: string): HeadersInit {
  return { authorization: `Bearer ${authToken}` };
}

function safePreview(value: unknown): string {
  try {
    const stringValue = JSON.stringify(value, (key, entry: unknown) =>
      key === 'confirmationId' ? '[hidden]' : entry,
    );
    return (stringValue ?? '').slice(0, 220);
  } catch {
    return 'completed';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'A network error occurred.';
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
