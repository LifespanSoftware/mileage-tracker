// Administration: the alerts behind the bell on Settings.
import { useEffect } from 'react';
import { api } from '../api.js';
import { Empty } from '../ui.jsx';
import { useLoad } from './Admin.jsx';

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
