// Help, support and legal for people using the app: contact, report a problem, suggest an idea, download my data,
// delete my account (all under Settings → Help and your data), the announcement banner, and the admin's inbox.
import { useEffect, useState } from 'react';
import { api, session, saveBlob, OfflineError } from './api.js';
import { shrink } from './receipts.js';
import { Field, useToast } from './ui.jsx';

const DISMISSED = 'mt.dismissed-notices';
const dismissed = () => { try { return JSON.parse(localStorage.getItem(DISMISSED) || '[]'); } catch { return []; } };

/** Banners an admin or the Network Manager wrote (one whose words change shows again), and a notice after an important change to the privacy policy or terms; each goes away once dismissed. */
export function Announcements() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    api('GET', '/announcements').then((r) => {
      const list = r.announcements.map((a) => ({ key: `a:${a.id}:${a.text}`, old: `a:${a.id}`, text: a.text, level: a.level }));
      if (r.legalNotice) list.push({ key: `l:${r.legalNotice.kind}:${r.legalNotice.version}`, text: `We changed our ${r.legalNotice.kind === 'terms' ? 'terms' : r.legalNotice.kind === 'cookies' ? 'cookies page' : 'privacy policy'}.`, level: 'info', href: r.legalNotice.url });
      const seen = dismissed();
      setItems(list.filter((i) => !seen.includes(i.key) && !seen.includes(i.old)));
    }, () => {});
  }, []);
  const hide = (key) => {
    try { localStorage.setItem(DISMISSED, JSON.stringify([...dismissed(), key].slice(-50))); } catch { /* storage unavailable */ }
    setItems((l) => l.filter((i) => i.key !== key));
  };
  return items.map((i) => (
    <div key={i.key} className={`syncbar ${i.level === 'warn' || i.level === 'important' ? 'syncbar-maintenance' : ''}`} role="status">
      {i.level === 'important' && <strong>Important: </strong>}
      {i.href ? <a href={i.href} target="_blank" rel="noopener">{i.text} Read it.</a> : i.text}{' '}
      <button type="button" className="btn btn-quiet" onClick={() => hide(i.key)} aria-label="Dismiss">×</button>
    </div>
  ));
}

const base64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(new Error("That picture can't be read"));
  r.readAsDataURL(blob);
});

function Message({ kind, onSent }) {
  const [picture, setPicture] = useState(null);
  const [round, setRound] = useState(0);   // a new file field after sending, so it is empty again
  const toast = useToast();
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [ideas, setIdeas] = useState([]);
  const idea = kind === 'idea';
  const loadIdeas = () => idea && api('GET', '/feedback/ideas').then((r) => setIdeas(r.ideas), () => {});
  useEffect(() => { loadIdeas(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function send(e) {
    e.preventDefault();
    setError(null);
    try {
      await api('POST', '/feedback', { kind, text, page: location.hash.slice(1), version: __APP_VERSION__, screenshot: picture ? await base64(await shrink(picture)) : undefined });
      setText('');
      setPicture(null);
      setRound((n) => n + 1);
      toast(idea ? 'Thank you, your idea is sent' : 'Thank you, your report is sent');
      loadIdeas();
      onSent?.();
    } catch (err) { setError(err instanceof OfflineError ? 'Connect to the internet to send this' : err.message); }
  }
  async function meToo(id) {
    try { await api('POST', `/feedback/${id}/me-too`); loadIdeas(); } catch (err) { toast(err.message, 'error'); }
  }
  return (
    <section className="panel">
      <h2 className="panel-title">{idea ? 'Suggest an idea' : 'Report a problem'}</h2>
      {idea && ideas.length > 0 && (
        <>
          <p className="muted small">Ideas already sent. If one is yours too, say "Me too" instead of sending it again.</p>
          <ul className="plain">{ideas.map((i) => (
            <li key={i.id}>{i.text} <span className="muted small">({i.meToo} me too)</span>{' '}
              {!i.agreed && <button type="button" className="btn btn-quiet" onClick={() => meToo(i.id)}>Me too</button>}</li>
          ))}</ul>
        </>
      )}
      <form onSubmit={send} noValidate>
        <Field label={idea ? 'Your idea' : 'What went wrong?'} hint={idea ? '' : 'The page, the version and any error you just had are sent with it.'} error={error}>
          {(id) => <textarea id={id} rows={4} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
        {!idea && (
          <Field key={round} label="Screenshot (optional)" hint="Check it shows nothing you would rather keep private.">
            {(id) => <input id={id} type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setPicture(e.target.files[0] || null)} />}
          </Field>
        )}
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>Send</button>
      </form>
    </section>
  );
}

function Contact({ user }) {
  const toast = useToast();
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState(user.email || (user.username.includes('@') ? user.username : ''));
  const [error, setError] = useState(null);
  async function send(e) {
    e.preventDefault();
    setError(null);
    try {
      await api('POST', '/contact', { name: user.displayName, email, message });
      setMessage('');
      toast('Message sent. We will reply by email.');
    } catch (err) { setError(err instanceof OfflineError ? 'Connect to the internet to send this' : err.message); }
  }
  return (
    <section className="panel">
      <h2 className="panel-title">Contact us</h2>
      <p className="muted small">Replies come by email, and show in <a href="https://tavvi.app/messages" target="_blank" rel="noopener">tavvi.app → Messages</a> if you use a Tavvi.app account.</p>
      <form onSubmit={send} noValidate>
        <Field label="Your email address">{(id) => <input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Message" error={error}>{(id) => <textarea id={id} rows={4} maxLength={4000} value={message} onChange={(e) => setMessage(e.target.value)} />}</Field>
        <button type="submit" className="btn btn-primary" disabled={!message.trim()}>Send message</button>
      </form>
    </section>
  );
}

/** Which optional emails to get. Each one has a one-click unsubscribe link too. */
function EmailPrefs() {
  const toast = useToast();
  const [kinds, setKinds] = useState(null);
  useEffect(() => { api('GET', '/me/email-prefs').then((r) => setKinds(r.kinds), () => {}); }, []);
  async function flip(kind, on) {
    try { setKinds((await api('PUT', '/me/email-prefs', { [kind]: on })).kinds); } catch (err) { toast(err instanceof OfflineError ? 'Connect to the internet to change this' : err.message, 'error'); }
  }
  if (!kinds) return null;
  return (
    <section className="panel">
      <h2 className="panel-title">Emails</h2>
      <p className="muted small">Emails about signing in and your account (a reset link, a reply to you) are always sent. These are optional.</p>
      {kinds.map((k) => (
        <label key={k.kind} className="check"><input type="checkbox" checked={k.on} onChange={(e) => flip(k.kind, e.target.checked)} /><span>{k.label}</span></label>
      ))}
    </section>
  );
}

function YourData({ user, onDeleted }) {
  // Someone who only signs in with Tavvi.app has no password here; the server asks for a recent sign-in instead.
  const hasPassword = user.hasPassword !== false;
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState(null);
  async function download() {
    try {
      const res = await fetch('/api/me/export', { headers: { Authorization: `Bearer ${session.token}` } });
      if (!res.ok) throw new Error('Could not download your data');
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: 'mileage-tracker-my-data.json' });
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) { toast(err.message, 'error'); }
  }
  async function remove(e) {
    e.preventDefault();
    setError(null);
    if (!window.confirm('Delete your account and everything in it? This cannot be undone.')) return;
    try { await api('POST', '/me/delete', { password, confirm }); onDeleted(); } catch (err) { setError(err instanceof OfflineError ? 'Connect to the internet to delete your account' : err.message); }
  }
  return (
    <section className="panel">
      <h2 className="panel-title">Your data</h2>
      <p className="muted small">Download everything Mileage Tracker keeps about you, or delete your account. No one has to approve either.</p>
      <button type="button" className="btn" onClick={download}>Download my data</button>
      <h3>Delete my account</h3>
      <p className="muted small">Your journeys, fuel, receipts, vehicles and rates are deleted for good. If you use a Tavvi.app account, delete that at tavvi.app too.</p>
      <form onSubmit={remove} noValidate>
        {hasPassword ? <Field label="Your password">{(id) => <input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          : <p className="small">Sign out and in again with Tavvi.app first, then delete within 10 minutes.</p>}
        <Field label="Type DELETE to confirm" error={error}>{(id) => <input id={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}</Field>
        <button type="submit" className="btn btn-danger-quiet" disabled={(hasPassword && !password) || confirm !== 'DELETE'}>Delete my account</button>
      </form>
    </section>
  );
}

function AdminInbox() {
  const toast = useToast();
  const [messages, setMessages] = useState([]);
  const [notes, setNotes] = useState([]);
  const [text, setText] = useState('');
  const [until, setUntil] = useState('');
  const load = () => {
    api('GET', '/admin/messages').then((r) => setMessages(r.messages), () => {});
    api('GET', '/admin/announcements').then((r) => setNotes(r.announcements), () => {});
  };
  useEffect(load, []);
  const run = async (fn) => { try { await fn(); load(); } catch (err) { toast(err.message, 'error'); } };
  const screenshot = async (m) => {
    const res = await fetch(`/api/admin/messages/${m.id}/screenshot`, { headers: { Authorization: `Bearer ${session.token}` } });
    if (!res.ok) throw new Error('Could not open the screenshot');
    saveBlob(await res.blob(), `report-${m.id.slice(0, 8)}.${(res.headers.get('content-type') || '').split('/')[1]?.replace('jpeg', 'jpg') || 'png'}`);
  };
  const reply = (m) => { const t = window.prompt(`Reply to ${m.email}:`); if (t) run(() => api('POST', `/admin/messages/${m.id}/reply`, { text: t })); };
  return (
    <>
      <section className="panel">
        <h2 className="panel-title">Messages from people</h2>
        {messages.length === 0 && <p className="muted small">Nothing yet.</p>}
        <ul className="plain">{messages.map((m) => (
          <li key={m.id}><strong>{{ contact: 'Message', problem: 'Problem', idea: 'Idea' }[m.kind]}</strong> · {m.status} · {new Date(m.createdAt).toLocaleDateString('en-GB')}
            {m.kind === 'idea' && ` · ${m.meToo} me too`}<br />{m.text}
            <br /><span className="muted small">{[m.name, m.email, m.page && `page ${m.page}`, m.version && `v${m.version}`, m.errorId && `error #${m.errorId}`].filter(Boolean).join(' · ')}</span>
            <br />{m.email && <button type="button" className="btn btn-quiet" onClick={() => reply(m)}>Reply by email</button>}
            {m.hasScreenshot && <button type="button" className="btn btn-quiet" onClick={() => run(() => screenshot(m))}>Download screenshot</button>}
            {m.status !== 'closed' && <button type="button" className="btn btn-quiet" onClick={() => run(() => api('POST', `/admin/messages/${m.id}/status`, { status: 'closed' }))}>Close</button>}
          </li>))}</ul>
      </section>
      <section className="panel">
        <h2 className="panel-title">Announcements</h2>
        <p className="muted small">A banner everyone sees until they dismiss it or it ends.</p>
        <ul className="plain">{notes.map((n) => (
          <li key={n.id}>{n.text} <span className="muted small">{n.until_at ? `until ${new Date(n.until_at).toLocaleDateString('en-GB')}` : 'no end date'}</span>{' '}
            <button type="button" className="btn btn-quiet" onClick={() => run(() => api('DELETE', `/admin/announcements/${n.id}`))}>Remove</button></li>))}</ul>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', '/admin/announcements', { text, until: until || undefined }); setText(''); setUntil(''); }); }}>
          <Field label="Announcement">{(id) => <input id={id} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
          <Field label="Show until (optional)">{(id) => <input id={id} type="date" value={until} onChange={(e) => setUntil(e.target.value)} />}</Field>
          <button type="submit" className="btn btn-primary" disabled={!text.trim()}>Add announcement</button>
        </form>
      </section>
    </>
  );
}

export function SupportScreen({ user, back, onDeleted }) {
  return (
    <div className="screen">
      <header className="screen-head"><button type="button" className="back" onClick={back}>Settings</button><h1>Help and your data</h1></header>
      <p><a href="/help" target="_blank" rel="noopener">Help pages</a> · <a href="/privacy" target="_blank" rel="noopener">Privacy</a> · <a href="/terms" target="_blank" rel="noopener">Terms</a> · <a href="/cookies" target="_blank" rel="noopener">Cookies</a> · <a href="/accessibility" target="_blank" rel="noopener">Accessibility</a> · <a href="/status" target="_blank" rel="noopener">Status</a></p>
      <Contact user={user} />
      <Message kind="problem" />
      <Message kind="idea" />
      <EmailPrefs />
      <YourData user={user} onDeleted={onDeleted} />
      {user.isAdmin && <AdminInbox />}
    </div>
  );
}
