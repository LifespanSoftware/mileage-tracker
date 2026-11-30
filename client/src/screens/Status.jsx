// Administration screens: Status (with "Needs attention"), Error log, Scheduled jobs and the release checklist.
import { useState } from 'react';
import { api } from '../api.js';
import { Empty, Md, Segmented, useToast } from '../ui.jsx';
import { plural } from '../util.js';
import { errText, useLoad } from './Admin.jsx';

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const bytes = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function duration(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${plural(d, 'day')}, ${plural(h, 'hour')}` : h ? `${plural(h, 'hour')}, ${plural(m, 'minute')}` : plural(m, 'minute');
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const LEVEL = { error: 'Problem', warn: 'Check', info: 'To do' };

function Head({ back, title }) {
  return (
    <header className="screen-head">
      <button type="button" className="back" onClick={back}>Settings</button>
      <h1>{title}</h1>
    </header>
  );
}

/** The "Needs attention" list, each item linking to the screen that deals with it. */
export function Attention({ items }) {
  if (!items.length) return <p className="attention-clear" role="status">Nothing needs attention.</p>;
  return (
    <ul className="attention">
      {items.map((a, i) => (
        <li key={i} className={`attention-${a.level}`}>
          <a href={`#${a.page}`}>
            <span className="attention-level">{LEVEL[a.level]}</span>
            <strong>{a.title}</strong>
            {a.detail && <span className="muted small">{a.detail}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── Status ─────────────────────────

export function StatusScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/status');
  return (
    <div className="screen">
      <Head back={back} title="Status" />
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <section className="panel">
            <div className="panel-title-row">
              <h2 className="panel-title">Needs attention</h2>
              <button type="button" className="btn btn-quiet btn-small" onClick={reload}>Refresh</button>
            </div>
            <Attention items={data.needsAttention} />
          </section>
          <Updates u={data.updates} version={data.version} onChange={reload} />
          <section className="panel">
            <h2 className="panel-title">This installation</h2>
            <dl className="facts">
              <div><dt>Version</dt><dd><a href="#changelog">{data.version}</a></dd></div>
              <div><dt>Running for</dt><dd>{duration(data.uptimeSeconds)} <span className="muted small">since {when(data.startedAt)}</span></dd></div>
              <div><dt>Database</dt><dd>PostgreSQL {data.database.version.split(' ')[0]}, {bytes(data.database.sizeBytes)}</dd></div>
              {data.disk && (
                <div><dt>Disk</dt><dd>{bytes(data.disk.freeBytes)} free of {bytes(data.disk.totalBytes)} <span className="muted small">({data.disk.path})</span></dd></div>
              )}
              <div><dt>Backups</dt><dd>{cap(data.backups.schedule)}, to {data.backups.places.join(' and ')}, keeping {data.backups.keep}</dd></div>
              <div><dt>Password reset email</dt><dd>{data.configured.passwordResetEmail ? 'On' : 'Off (no mail server set)'}</dd></div>
              <div><dt>Server</dt><dd>Node {data.server.node}, {bytes(data.server.memoryBytes)} memory, {data.server.timeZone}</dd></div>
            </dl>
          </section>
          <section className="panel">
            <h2 className="panel-title">Use</h2>
            <dl className="facts">
              <div><dt>People</dt><dd>{data.counts.users} <span className="muted small">({data.counts.canSignIn} can sign in)</span></dd></div>
              <div><dt>Journeys</dt><dd>{data.counts.journeys}</dd></div>
              <div><dt>Fuel purchases</dt><dd>{data.counts.fuelPurchases}</dd></div>
              <div><dt>Receipt photos</dt><dd>{data.counts.receiptPhotos}</dd></div>
            </dl>
          </section>
        </>
      )}
    </div>
  );
}

// ───────────────────────── Updates ─────────────────────────

const MODE = { off: "Off: it doesn't check", notify: 'Tells you about new versions', auto: 'Installs new versions itself' };

function Updates({ u, version, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!u?.present) {
    return (
      <section className="panel">
        <h2 className="panel-title">Updates</h2>
        <p className="muted small">This server has no updater, so update it the way it was installed: Dokploy redeploys from GitHub; a Proxmox container made by the script can have the updater added with <code>mileage-lxc-from-dokploy.sh --add-updater</code>.</p>
      </section>
    );
  }
  async function ask(action) {
    if (action === 'install' && !confirm(`Update to version ${u.latest.version}? A backup of the database is taken first. The app restarts, which takes a minute or two, and goes back to ${version} by itself if the new version doesn't start.`)) return;
    setBusy(true);
    try {
      await api('POST', `/admin/updates/${action}`);
      toast(action === 'install' ? 'Updating. It starts within two minutes; this page shows how it goes.' : 'Checking. The result shows here within two minutes.');
      onChange();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  const working = u.state === 'checking' || u.state === 'installing' || !!u.waiting;
  return (
    <section className="panel">
      <div className="panel-title-row">
        <h2 className="panel-title">Updates</h2>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy || working} onClick={() => ask('check')}>Check now</button>
      </div>
      {u.updaterQuiet && <p className="notice notice-warn">The updater on the container hasn't answered for a while. On the container: <code>systemctl status mileage-update.timer</code></p>}
      {working && <p className="notice" role="status">{u.state === 'installing' ? 'Installing the update…' : u.state === 'checking' ? 'Checking GitHub…' : 'Waiting for the updater to pick this up (within two minutes)…'}</p>}
      <dl className="facts">
        <div><dt>Running</dt><dd>{version}</dd></div>
        <div>
          <dt>On GitHub</dt>
          <dd>
            {u.latest?.error ? <span className="warn-text">{u.latest.error}</span> : u.latest?.version || 'Not checked yet'}
            {u.latest?.checkedAt && <span className="muted small"> · checked {when(u.latest.checkedAt)}</span>}
          </dd>
        </div>
        <div><dt>Mode</dt><dd>{MODE[u.mode] || u.mode}{u.mode === 'auto' ? `, at ${u.time}` : ''} · <a href="#site-settings">change</a></dd></div>
        <div>
          <dt>GitHub access</dt>
          <dd>
            {u.auth === 'deploy-key' ? 'Deploy key (read-only)' : u.auth === 'token' || (!u.auth && u.token) ? 'Token' : 'None (public repository)'}
            {u.auth !== 'deploy-key' && (u.token || u.latest?.error) && <span className="muted small"> · for a private repository, use a deploy key: on the container run <code>mileage-update deploy-key</code></span>}
          </dd>
        </div>
        {u.lastUpdate?.at && (
          <div><dt>Last update</dt><dd className={u.lastUpdate.ok ? '' : 'warn-text'}>{u.lastUpdate.message} <span className="muted small">({when(u.lastUpdate.at)}{u.lastUpdate.by ? `, ${u.lastUpdate.by}` : ''})</span></dd></div>
        )}
      </dl>
      {u.available && !working && (
        <div className="btn-row"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => ask('install')}>Update to {u.latest.version}</button></div>
      )}
      {u.deployKey && (
        <details>
          <summary>Deploy key</summary>
          <p className="muted small">If GitHub refuses it, add it to the repository: Settings, Deploy keys, Add deploy key, with "Allow write access" left off.</p>
          <pre className="stack">{u.deployKey}</pre>
        </details>
      )}
      {u.log && <details><summary>Update log</summary><pre className="stack">{u.log}</pre></details>}
    </section>
  );
}

// ───────────────────────── Error log ─────────────────────────

const SOURCE = { server: 'Server', app: 'In the app', job: 'Background job' };

export function ErrorLogScreen({ back }) {
  const [show, setShow] = useState('open');
  const { data, error, reload } = useLoad(show === 'open' ? '/admin/errors' : '/admin/errors?resolved=1');
  const toast = useToast();
  const [busy, setBusy] = useState(null);

  async function act(e, action) {
    setBusy(e.id);
    try {
      await api('POST', `/admin/errors/${e.id}/${action}`);
      toast(action === 'resolve' ? 'Resolved. It comes back if it happens again.' : 'Moved back to open');
      reload();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(null); }
  }

  return (
    <div className="screen">
      <Head back={back} title="Error log" />
      <p className="lede">Problems on the server, in background jobs and in the app on people's devices. Repeats are counted on one entry.</p>
      <Segmented label="Show" value={show} onChange={setShow} options={[
        { value: 'open', label: data ? `Open (${data.counts.open})` : 'Open' },
        { value: 'resolved', label: data ? `Resolved (${data.counts.resolved})` : 'Resolved' },
      ]} />
      {error && <p className="notice notice-warn mt">{error}</p>}
      {data && data.errors.length === 0 && (
        <Empty title={show === 'open' ? 'No open errors' : 'Nothing resolved yet'}>
          <p>{show === 'open' ? 'Nothing has gone wrong that still needs looking at.' : 'Errors you resolve are kept here until they are 90 days old.'}</p>
        </Empty>
      )}
      {data && data.errors.length > 0 && (
        <ul className="errors mt">
          {data.errors.map((e) => (
            <li key={e.id}>
              <div className="error-head">
                <span className="tag">{SOURCE[e.source] || e.source}</span>
                <span className="num muted small">{plural(e.count, 'time')}</span>
              </div>
              <p className="error-message">{e.message}</p>
              <p className="muted small">
                Last seen {when(e.lastAt)}{e.count > 1 ? `, first ${when(e.firstAt)}` : ''}
                {e.resolvedAt ? `. Resolved ${when(e.resolvedAt)}` : ''}
              </p>
              <details>
                <summary>Details</summary>
                {Object.keys(e.context || {}).length > 0 && (
                  <dl className="facts small">
                    {Object.entries(e.context).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>)}
                  </dl>
                )}
                {e.stack ? <pre className="stack">{e.stack}</pre> : <p className="muted small">No stack trace.</p>}
              </details>
              <div className="btn-row">
                {e.resolvedAt
                  ? <button type="button" className="btn btn-quiet btn-small" disabled={busy === e.id} onClick={() => act(e, 'reopen')}>Reopen</button>
                  : <button type="button" className="btn btn-primary btn-small" disabled={busy === e.id} onClick={() => act(e, 'resolve')}>Resolve</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ───────────────────────── Scheduled jobs ─────────────────────────

const TRIGGER = (t) => (t === 'schedule' ? 'on schedule' : t === 'start' ? 'when the server started' : `by ${t}`);

export function JobsScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/jobs');
  const toast = useToast();
  const [busy, setBusy] = useState(null);

  async function runNow(job) {
    setBusy(job.id);
    try {
      const { run } = await api('POST', `/admin/jobs/${job.id}/run`);
      toast(run.status === 'ok' ? `${job.name}: ${run.result || 'done'}` : `${job.name} failed: ${run.result}`, run.status === 'ok' ? 'ok' : 'error');
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(null); reload(); }
  }

  return (
    <div className="screen">
      <Head back={back} title="Scheduled jobs" />
      <p className="lede">What the server does on its own, when it last ran and how it went.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data?.jobs.map((job) => (
        <section key={job.id} className="panel job">
          <div className="panel-title-row">
            <h2 className="panel-title">{job.name}</h2>
            <button type="button" className="btn btn-quiet btn-small" disabled={!!busy || job.running} onClick={() => runNow(job)}>
              {busy === job.id || job.running ? 'Running…' : 'Run now'}
            </button>
          </div>
          <p className="muted small">{job.describe}</p>
          <dl className="facts">
            <div><dt>Schedule</dt><dd>{cap(job.schedule)}</dd></div>
            <div><dt>Next run</dt><dd>{job.nextRunAt ? when(job.nextRunAt) : 'Not scheduled'}</dd></div>
            <div>
              <dt>Last run</dt>
              <dd>
                {job.lastRun ? (
                  <>
                    <span className={job.lastRun.status === 'failed' ? 'warn-text' : ''}>{job.lastRun.status === 'ok' ? 'Done' : job.lastRun.status === 'failed' ? 'Failed' : 'Running'}</span>
                    {' '}{when(job.lastRun.startedAt)} {TRIGGER(job.lastRun.trigger)}
                    {job.lastRun.result && <span className="muted small job-result">{job.lastRun.result}</span>}
                  </>
                ) : 'Not yet'}
              </dd>
            </div>
          </dl>
          {job.recentRuns.length > 1 && (
            <details>
              <summary>Earlier runs</summary>
              <ul className="runs small">
                {job.recentRuns.slice(1).map((r) => (
                  <li key={r.id}>
                    <span className={r.status === 'failed' ? 'warn-text' : ''}>{r.status === 'ok' ? 'Done' : r.status === 'failed' ? 'Failed' : 'Running'}</span>
                    {' '}{when(r.startedAt)} {TRIGGER(r.trigger)}{r.result ? `: ${r.result}` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}

// ───────────────────────── Release checklist ─────────────────────────

function ChecklistLine({ version, line, onSaved }) {
  const toast = useToast();
  const [note, setNote] = useState(line.person?.note || '');
  const [busy, setBusy] = useState(false);

  async function mark(result) {
    setBusy(true);
    try {
      await api('PUT', '/admin/checklist', { version, key: line.key, result, note });
      onSaved();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  // Pressing the mark that's already set clears it.
  const toggle = (result) => mark(line.person?.result === result ? null : result);

  return (
    <li className={`check-line ${line.person ? `is-${line.person.result}` : ''}`}>
      <p><Md text={line.text} /></p>
      {/* The form lets Ctrl+S (or Enter in the note) save the note with the current mark. */}
      <form className="check-actions" onSubmit={(e) => { e.preventDefault(); if (line.person) mark(line.person.result); else toast('Choose Pass or Fail first'); }}>
        <button type="button" className={`btn btn-small ${line.person?.result === 'pass' ? 'btn-primary' : 'btn-quiet'}`} aria-pressed={line.person?.result === 'pass'} disabled={busy} onClick={() => toggle('pass')}>Pass</button>
        <button type="button" className={`btn btn-small ${line.person?.result === 'fail' ? 'btn-danger' : 'btn-quiet'}`} aria-pressed={line.person?.result === 'fail'} disabled={busy} onClick={() => toggle('fail')}>Fail</button>
        <input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <button type="submit" className="visually-hidden" tabIndex={-1} disabled={busy}>Save note</button>
      </form>
      {line.person && <p className="muted small">{line.person.result === 'pass' ? 'Passed' : 'Failed'} by {line.person.by}, {when(line.person.at)}</p>}
      {line.claude && (
        <p className="muted small claude-check">
          Claude checked: <strong>{line.claude.result === 'pass' ? 'pass' : 'fail'}</strong>, {when(line.claude.at)}{line.claude.note ? `. ${line.claude.note}` : ''}
        </p>
      )}
    </li>
  );
}

function ChecklistVersion({ v, current, onSaved }) {
  const done = v.lines.filter((l) => l.person).length;
  const failed = v.lines.filter((l) => l.person?.result === 'fail').length;
  const body = (
    <ul className="checklist">
      {v.lines.map((l) => <ChecklistLine key={l.key} version={v.version} line={l} onSaved={onSaved} />)}
    </ul>
  );
  const summary = `${done} of ${v.lines.length} checked${failed ? `, ${failed} failed` : ''}`;
  if (current) {
    return (
      <section className="panel">
        <h2 className="panel-title">Version {v.version} <span className="tag">This version</span></h2>
        <p className="muted small">{summary}</p>
        {body}
      </section>
    );
  }
  return (
    <details className="panel">
      <summary><strong>Version {v.version}</strong> <span className="muted small">{v.date} · {summary}</span></summary>
      {body}
    </details>
  );
}

export function ChecklistScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/checklist');
  return (
    <div className="screen">
      <Head back={back} title="Release checklist" />
      <p className="lede">Things to try after each release, from the "Try it" lines in the changelog. Mark each one Pass or Fail; press it again to clear it.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && data.versions.length === 0 && <Empty title="Nothing to try yet"><p>No release has "Try it" lines in its changelog.</p></Empty>}
      {data?.versions.map((v) => <ChecklistVersion key={v.version} v={v} current={v.version === data.current} onSaved={reload} />)}
    </div>
  );
}
