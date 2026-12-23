// Administration screens: Status (with "Needs attention") and Scheduled jobs.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../ui.jsx';
import { plural } from '../util.js';
import { errText, useLoad } from './Admin.jsx';
import { ManagedLink } from './NetworkManager.jsx';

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
          <Visitors />
        </>
      )}
    </div>
  );
}

// ───────────────────────── Visitors and page speed ─────────────────────────

const RATING = { good: 'Good', 'needs improvement': 'Could be better', poor: 'Slow' };
const speedOf = (m, show) => (m ? `${show(m.p75)} (${RATING[m.rating].toLowerCase()})` : 'not measured yet');
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function Visitors() {
  const { data, error } = useLoad('/admin/visitors');
  return (
    <section className="panel">
      <h2 className="panel-title">Visitors and page speed</h2>
      <p className="muted small">The last 28 days, as totals that never say who. Speed is what three visitors in four had, or better.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && !data.pages.length && <p className="muted">Nobody has been counted yet.</p>}
      {data?.pages.length > 0 && (
        <dl className="facts">
          {data.pages.map((p) => (
            <div key={`${p.page}-${p.device}`}>
              <dt>{p.title}, {p.device}</dt>
              <dd>
                {plural(p.visits, 'visit')}{p.fromOutside > 0 && `, ${p.fromOutside} from other sites`}{' '}
                <span className="muted small">
                  Appears in {speedOf(p.lcp, seconds)}, answers a tap in {speedOf(p.inp, (v) => `${v} ms`)}, moves about {speedOf(p.cls, (v) => v)}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

// ───────────────────────── Updates ─────────────────────────

const MODE = { off: "Not checked for", notify: 'You are told, and you update', auto: 'Install by themselves' };

const CI = {
  passed: ['ok', "GitHub's checks passed"],
  failed: ['bad', "GitHub's checks failed"],
  pending: ['wait', "GitHub's checks are still running"],
  unknown: ['unknown', "GitHub's checks can't be seen"],
};

/** When an automatic update installs: in the window, at a safe moment. What it's waiting for, and the checks now. */
function SafeMoment({ u }) {
  const from = u.window?.from || u.time;
  const until = u.window?.until;
  const app = u.appWaitsFor || [];
  const ci = u.available && u.ci?.state && u.ci.sha === u.latest?.sha ? CI[u.ci.state] : null;
  const wait = u.autoWait?.reasons?.length ? u.autoWait : null;
  return (
    <div className="safe-moment">
      <h3 className="panel-subtitle">Waits for a safe moment</h3>
      <p className="muted small">
        Automatic updates install between {from}{until ? ` and ${until}` : ''}, once nothing is running, nobody has changed anything for 15 minutes, the last backup worked, there's room on the disk and GitHub's checks passed on the new version. Until the window closes it tries again every two minutes.
      </p>
      {wait && (
        <p className="notice small" role="status">
          <strong>Waiting to install {wait.version || 'the new version'}</strong> <span className="muted">(checked {when(wait.at)})</span>
          {wait.reasons.map((r, i) => <span key={i} className="safe-reason">{r}</span>)}
        </p>
      )}
      <ul className="safe-checks small">
        {app.length === 0
          ? <li className="is-ok">Nothing running and nobody changing anything right now</li>
          : app.map((r, i) => <li key={i} className="is-wait">{r}</li>)}
        {ci && <li className={`is-${ci[0]}`}>{ci[1]} on {u.latest.version}{u.ci.state === 'unknown' && u.ci.detail ? `: ${u.ci.detail}` : ''}</li>}
      </ul>
    </div>
  );
}

// When and how updates install. Saved as site settings (UPDATE_*), which the updater reads.
const HOW = [
  ['auto', 'By themselves, at a quiet time', 'Recommended. Only when it is safe: see below.'],
  ['notify', "Tell me, and I'll update", 'New versions show here and on the bell; you install them in the Network Manager.'],
  ['off', "Don't check for new versions", ''],
];
const addHours = (t, h) => { const [hh, mm] = t.split(':').map(Number); return `${String((hh + h) % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };

function UpdateSettings({ onClose, onSaved }) {
  const toast = useToast();
  const [start, setStart] = useState(null);
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('GET', '/admin/settings').then((d) => {
      const f = Object.fromEntries(d.fields.map((x) => [x.name, x.value || '']));
      const time = f.UPDATE_TIME || '03:30';
      const init = { UPDATE_MODE: f.UPDATE_MODE || 'auto', UPDATE_TIME: time, UPDATE_UNTIL: f.UPDATE_UNTIL || addHours(time, 2), UPDATE_BRANCH: f.UPDATE_BRANCH || 'main' };
      setStart(init); setV(init);
    }).catch((e) => { toast(errText(e), 'error'); onClose(); });
  }, [toast, onClose]);
  if (!v) return <p className="muted small">Loading…</p>;
  const set = (n) => (e) => setV({ ...v, [n]: e.target.value });

  async function save(e) {
    e.preventDefault();
    const values = {};
    for (const n of Object.keys(v)) if (v[n] !== start[n]) values[n] = v[n];
    if (!Object.keys(values).length) { onClose(); return; }
    setBusy(true);
    try {
      await api('PUT', '/admin/settings', { values });
      toast('Saved');
      onSaved();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(false); }
  }

  return (
    <form className="update-settings" onSubmit={save} noValidate>
      <fieldset>
        <legend>New versions install</legend>
        {HOW.map(([value, label, hint]) => (
          <label key={value} className="choice">
            <input type="radio" name="update-mode" value={value} checked={v.UPDATE_MODE === value} onChange={set('UPDATE_MODE')} />
            <span>{label}{hint && <span className="muted small"> {hint}</span>}</span>
          </label>
        ))}
      </fieldset>
      {v.UPDATE_MODE === 'auto' && (
        <div className="btn-row wrap">
          <label>Quiet time from <input type="time" value={v.UPDATE_TIME} onChange={set('UPDATE_TIME')} required /></label>
          <label>to <input type="time" value={v.UPDATE_UNTIL} onChange={set('UPDATE_UNTIL')} required /></label>
        </div>
      )}
      {v.UPDATE_MODE === 'auto' && <p className="muted small">In the server's time zone. It can run past midnight, like 23:00 to 01:00.</p>}
      <details>
        <summary>Advanced</summary>
        <label>Branch on GitHub <input value={v.UPDATE_BRANCH} onChange={set('UPDATE_BRANCH')} autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted small">Leave this as main unless you're testing another branch.</p>
      </details>
      <div className="btn-row">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

// ───── Installs without the updater (Dokploy, Docker Compose, Node): how to update there ─────

const KIND = { dokploy: 'Dokploy', docker: 'Docker Compose', node: 'Node, without Docker' };

function Commands({ lines }) {
  const toast = useToast();
  const text = lines.join('\n');
  return (
    <div className="commands">
      <pre className="stack">{text}</pre>
      <button type="button" className="btn btn-quiet btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast("Couldn't copy", 'error'))}>Copy</button>
    </div>
  );
}

function HowToUpdate({ kind }) {
  const backup = <li>Take a backup first: Settings, <a href="#backups">Backups</a>, Back up now.</li>;
  const after = <li>Come back here: Running shows the new version. Phones pick it up the next time the app is opened.</li>;
  if (kind === 'dokploy') {
    return (
      <ol className="how-to small">
        {backup}
        <li>In Dokploy, open this project and the Mileage Tracker app (or compose service).</li>
        <li>Press <strong>Deploy</strong>. Dokploy fetches the newest code from GitHub and rebuilds it. The app is away for a minute or two; journeys, fuel, receipts and settings stay as they are.</li>
        {after}
      </ol>
    );
  }
  if (kind === 'docker') {
    return (
      <ol className="how-to small">
        {backup}
        <li>On the server, go to the folder with <code>docker-compose.yml</code> and run:
          <Commands lines={['git pull', 'docker compose up -d --build']} />
          If you use HTTPS through Caddy, add <code>--profile https</code> after <code>compose</code>. The data is kept in Docker volumes, so it stays.
        </li>
        {after}
      </ol>
    );
  }
  return (
    <ol className="how-to small">
      {backup}
      <li>On the server, in the app's folder, run:
        <Commands lines={['git pull', 'cd client && npm ci && npm run build', 'rm -rf ../server/public && cp -r dist ../server/public', 'cd ../server && npm ci']} />
      </li>
      <li>Restart the server the way you started it (for example <code>systemctl restart mileage-tracker</code>, or stop and run <code>npm start</code> again).</li>
      {after}
    </ol>
  );
}

function ManualUpdates({ u, version }) {
  const kind = u?.kind || 'docker';
  const latest = u?.latest || {};
  return (
    <section className="panel">
      <h2 className="panel-title">Updates</h2>
      <dl className="facts">
        <div><dt>Running</dt><dd>{version}</dd></div>
        <div>
          <dt>On GitHub</dt>
          <dd>
            {latest.error ? <span className="warn-text">{latest.error}</span> : latest.version || (u?.state === 'checking' ? 'Checking…' : 'Not checked yet')}
            {latest.checkedAt && <span className="muted small"> · checked {when(latest.checkedAt)}</span>}
          </dd>
        </div>
        <div><dt>Installed with</dt><dd>{KIND[kind] || kind}</dd></div>
      </dl>
      {u?.available ? (
        <p className="notice" role="status"><strong>Version {latest.version} is available.</strong> This server can't update itself from here, so update it like this{u.repo ? <> (<a href={`https://github.com/${u.repo}/blob/main/CHANGELOG.md`} target="_blank" rel="noreferrer">what's new</a>)</> : ''}:</p>
      ) : (
        <p className="muted small">{latest.version && !latest.error ? "You're on the newest version. " : ''}When a new version comes out it shows here and on the bell. This server can't update itself from here; update it like this:</p>
      )}
      <HowToUpdate kind={kind} />
      <details>
        <summary>Updates by themselves instead</summary>
        <p className="muted small">On a Proxmox container made with <code>scripts/proxmox/mileage-lxc-from-dokploy.sh</code>, the updater installs new versions by itself at a quiet time, with Update now and Go back to this version on this page. To add it to such a container: <code>mileage-lxc-from-dokploy.sh --add-updater</code>.{kind === 'dokploy' ? ' In Dokploy, Auto Deploy does something similar: every push to the branch deploys by itself.' : ''}</p>
      </details>
    </section>
  );
}

/** The version, how the last update went, and when new ones install. Installing and going back are in the Network Manager. */
function Updates({ u, version, onChange }) {
  const [editing, setEditing] = useState(false);
  const closeEditing = useCallback(() => setEditing(false), []);
  if (!u?.present) return <ManualUpdates u={u} version={version} />;
  return (
    <section className="panel">
      <h2 className="panel-title">Updates</h2>
      {u.updaterQuiet && <p className="notice notice-warn">The updater on the container hasn't answered for a while. On the container: <code>systemctl status mileage-update.timer</code></p>}
      {u.state === 'installing' && <p className="notice" role="status">An update is being installed. The app restarts when it's done.</p>}
      <nav className="link-list"><ManagedLink page="updates" /></nav>
      <dl className="facts">
        <div><dt>Running</dt><dd>{version}</dd></div>
        <div>
          <dt>On GitHub</dt>
          <dd>
            {u.latest?.error ? <span className="warn-text">{u.latest.error}</span> : u.latest?.version || 'Not checked yet'}
            {u.latest?.checkedAt && <span className="muted small"> · checked {when(u.latest.checkedAt)}</span>}
          </dd>
        </div>
        <div>
          <dt>New versions</dt>
          <dd>
            {MODE[u.mode] || u.mode}{u.mode === 'auto' ? `, ${u.window?.until ? `${u.window.from || u.time} to ${u.window.until}` : `from ${u.time}`}` : ''}
            {!editing && <> · <button type="button" className="link-button" onClick={() => setEditing(true)}>Change</button></>}
          </dd>
        </div>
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
      {editing && <UpdateSettings onClose={closeEditing} onSaved={() => { setEditing(false); onChange(); }} />}
      {u.mode === 'auto' && <SafeMoment u={u} />}
      {u.hold ? (
        <p className="notice notice-warn small">Automatic updates are held since going back to {u.hold.to} ({when(u.hold.at)}). Resume them in the Network Manager.</p>
      ) : u.held && u.available && <p className="notice small">Automatic updates are leaving version {u.latest.version} alone because you went back from it. They start again when a newer version comes out.</p>}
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
