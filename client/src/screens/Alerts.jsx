// Administration: the alerts behind the bell on Settings, and feature flags.
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Empty, useToast } from '../ui.jsx';
import { setFeatures } from '../features.js';
import { errText, useLoad } from './Admin.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const LEVEL = { error: 'Problem', warn: 'Check', info: 'News' };

function Head({ back, title }) {
  return (
    <header className="screen-head">
      <button type="button" className="back" onClick={back}>Settings</button>
      <h1>{title}</h1>
    </header>
  );
}

export function AlertsScreen({ back }) {
  const { data, error } = useLoad('/admin/alerts');
  // Seeing them marks them read, so the next alert of each kind can be raised again.
  useEffect(() => { if (data?.unread) api('POST', '/admin/alerts/read').catch(() => {}); }, [data]);
  return (
    <div className="screen">
      <Head back={back} title="Alerts" />
      <p className="lede">
        New and returning errors, a nearly full disk, an overdue backup, saved keys that can't be read, and updates.{' '}
        {data && (data.emailTo
          ? <>Problems are also emailed to {data.emailTo}.</>
          : <>To get them by email too, set <a href="#site-settings">Send alerts to</a> on Site settings.</>)}
      </p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && data.alerts.length === 0 && <Empty title="No alerts"><p>Nothing has needed your attention.</p></Empty>}
      {data && data.alerts.length > 0 && (
        <ul className="attention">
          {data.alerts.map((a) => (
            <li key={a.id} className={`attention-${a.level}${a.read ? ' is-read' : ''}`}>
              <a href={`#${a.page}`}>
                <span className="attention-level">{LEVEL[a.level]}{!a.read && ' · New'}</span>
                <strong>{a.title}</strong>
                {a.detail && <span className="muted small">{a.detail}</span>}
                <span className="muted small">{when(a.createdAt)}{a.repeats ? `, and ${a.repeats} more time${a.repeats === 1 ? '' : 's'} since` : ''}{a.emailed ? ', emailed' : ''}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FeaturesScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/features');
  const toast = useToast();
  const [busy, setBusy] = useState(null);

  async function flip(f) {
    if (f.on && !confirm(`Switch off "${f.title}"? It disappears for everyone until you switch it back on. Nothing is deleted.`)) return;
    setBusy(f.name);
    try {
      const r = await api('PUT', `/admin/features/${f.name}`, { on: !f.on });
      toast(`${r.feature.title} is ${r.feature.on ? 'on' : 'off'}`);
      // This device sees the change straight away; others the next time they check in.
      const me = await api('GET', '/auth/me').catch(() => null);
      if (me?.features) setFeatures(me.features);
      reload();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(null); }
  }

  return (
    <div className="screen">
      <Head back={back} title="Feature flags" />
      <p className="lede">Switch parts of the app off for everyone without a new release, and back on. Switching off hides a feature; nothing is deleted.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && (
        <section className="panel">
          <ul className="flags">
            {data.features.map((f) => (
              <li key={f.name}>
                <label className="check">
                  <input type="checkbox" checked={f.on} disabled={busy === f.name} onChange={() => flip(f)} />
                  <span><strong>{f.title}</strong><span className="muted small flag-describe">{f.describe}</span></span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
