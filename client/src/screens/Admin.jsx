import { useCallback, useEffect, useState } from 'react';
import { api, downloadWithAuth, OfflineError } from '../api.js';
import { Field, Sheet, useToast } from '../ui.jsx';
import { fmtDate, plural } from '../util.js';
import { useFeature } from '../features.js';

export const errText = (e) => (e instanceof OfflineError ? 'Administration needs an internet connection' : e.message);

export function useLoad(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    try { setData(await api('GET', path)); setError(null); } catch (e) { setError(errText(e)); }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load };
}

// ───────────────────────── Users ─────────────────────────

function UserForm({ user, me, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({
    username: '', email: user?.email || '', password: '', displayName: user?.displayName || '', vehicle: user?.vehicle || '',
    isAdmin: user?.isAdmin || false, isActive: user ? user.isActive : true, mustChangePassword: true,
    resetTwoFactor: false,
  });
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const isMe = user && user.id === me.id;

  async function submit(e) {
    e.preventDefault();
    setError(null);
    try {
      if (user) {
        const body = { displayName: f.displayName, email: f.email, isAdmin: f.isAdmin, isActive: f.isActive };
        if (f.password) body.password = f.password;
        if (f.resetTwoFactor) body.resetTwoFactor = true;
        await api('PATCH', `/users/${user.id}`, body);
        toast(f.password ? 'Saved. Their password is reset and they are signed out.' : 'User saved');
      } else {
        await api('POST', '/users', f);
        toast(`Account created for ${f.username.toLowerCase()}`);
      }
      onDone(true);
    } catch (err) { setError(errText(err)); }
  }

  async function resend() {
    try {
      await api('POST', `/users/${user.id}/invite`);
      toast(`Invite sent again to ${user.username}. The earlier link no longer works.`);
    } catch (err) { setError(errText(err)); }
  }

  async function remove() {
    if (!confirm(`Delete ${user.username} and all of their journeys and rates? This can't be undone, except by restoring a backup.`)) return;
    try {
      await api('DELETE', `/users/${user.id}`);
      toast('User deleted');
      onDone(true);
    } catch (err) { setError(errText(err)); }
  }

  return (
    <form onSubmit={submit} noValidate>
      {!user && (
        <Field label="Email or username" hint="They sign in with this">
          {(id) => <input id={id} type="email" value={f.username} onChange={set('username')} autoCapitalize="none" autoComplete="off" spellCheck={false} />}
        </Field>
      )}
      <Field label="Name">{(id) => <input id={id} value={f.displayName} onChange={set('displayName')} />}</Field>
      {(user ? !user.username.includes('@') : !f.username.includes('@')) && (
        <Field label="Email address" hint="Optional. Where Forgot your password? sends the reset link, as their username isn't an email address.">
          {(id) => <input id={id} type="email" value={f.email} onChange={set('email')} autoCapitalize="none" autoComplete="off" spellCheck={false} />}
        </Field>
      )}
      {!user && (
        <Field label="Vehicle" hint="Optional. Their first vehicle; they can add more in Settings.">
          {(id) => <input id={id} value={f.vehicle} maxLength={100} onChange={set('vehicle')} placeholder="Ford Focus AB12 CDE" />}
        </Field>
      )}
      <Field label={user ? 'New password' : 'Password'} hint={user ? 'Leave empty to keep their current password. They will be asked to change it.' : 'At least 8 characters. Share it with them securely.'}>
        {(id) => <input id={id} type="text" autoComplete="off" value={f.password} onChange={set('password')} />}
      </Field>
      {!user && (
        <label className="check"><input type="checkbox" checked={f.mustChangePassword} onChange={set('mustChangePassword')} /><span>Ask them to choose their own password when they first sign in</span></label>
      )}
      <label className="check"><input type="checkbox" checked={f.isAdmin} onChange={set('isAdmin')} /><span>Administrator</span></label>
      {user && !isMe && (
        <label className="check"><input type="checkbox" checked={f.isActive} onChange={set('isActive')} /><span>Can sign in</span></label>
      )}
      {user?.twoFactor && !isMe && (
        <label className="check"><input type="checkbox" checked={f.resetTwoFactor} onChange={set('resetTwoFactor')} /><span>Turn off their two-step sign-in (if they've lost their phone and recovery codes)</span></label>
      )}
      {user?.invitePending && (
        <p className="notice mt-s">
          Invited, but they haven't chosen a password yet.{' '}
          <button type="button" className="link-btn" onClick={resend}>Send the invite again</button>
        </p>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="btn-row">
        {user && !isMe && <button type="button" className="btn btn-danger-quiet" onClick={remove}>Delete user</button>}
        <button type="submit" className="btn btn-primary">{user ? 'Save' : 'Create account'}</button>
      </div>
    </form>
  );
}

function InviteForm({ onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ username: '', displayName: '', vehicle: '', isAdmin: false });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api('POST', '/users/invite', f);
      toast(`Invite sent to ${f.username.trim().toLowerCase()}`);
      onDone(true);
    } catch (err) {
      setError(errText(err));
      if (err.status === 502) onDone(true); // the account was made; only the email failed
    } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate>
      <p className="muted small">They get an email with a link to choose their own password. The link works for 7 days. You never see or set their password.</p>
      <Field label="Their email address" hint="They sign in with this">
        {(id) => <input id={id} type="email" value={f.username} onChange={set('username')} autoCapitalize="none" autoComplete="off" spellCheck={false} />}
      </Field>
      <Field label="Name">{(id) => <input id={id} value={f.displayName} onChange={set('displayName')} />}</Field>
      <Field label="Vehicle" hint="Optional.">
        {(id) => <input id={id} value={f.vehicle} maxLength={100} onChange={set('vehicle')} placeholder="Ford Focus AB12 CDE" />}
      </Field>
      <label className="check"><input type="checkbox" checked={f.isAdmin} onChange={set('isAdmin')} /><span>Administrator</span></label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="btn-row"><button type="submit" className="btn btn-primary" disabled={busy || !f.username.trim()}>{busy ? 'Sending…' : 'Send invite'}</button></div>
    </form>
  );
}

export function UsersScreen({ me, back }) {
  const { data, error, reload } = useLoad('/users');
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);
  const [inviting, setInviting] = useState(false);
  const invitesOn = useFeature('invites');
  const toast = useToast();
  async function decide(u, what) {
    if (what === 'reject' && !window.confirm(`Reject ${u.username}? Their sign-up is deleted.`)) return;
    try { await api('POST', `/users/${u.id}/${what}`); toast(what === 'approve' ? 'Approved. They have been emailed.' : 'Rejected'); reload(); } catch (e) { toast(errText(e), 'error'); }
  }
  const done = (changed) => { setEditing(null); setAdding(false); setInviting(false); if (changed) reload(); };

  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>Users</h1>
        <span className="head-actions">
          {invitesOn && <button type="button" className="btn btn-quiet btn-small" onClick={() => setInviting(true)}>Invite by email</button>}
          <button type="button" className="btn btn-primary btn-small" onClick={() => setAdding(true)}>Add user</button>
        </span>
      </header>
      <p className="lede">Invite someone by email, or create an account here and give them their username and password. Whether people can also sign themselves up is under Site settings → Sign-up.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <ul className="rates">
          {data.users.map((u) => (
            <li key={u.id}>
              <button type="button" className="rate-row" onClick={() => setEditing(u)}>
                <span className="rate-info">
                  <span className="rate-label">
                    {u.displayName || u.username}
                    {u.isAdmin && <em className="tag">Admin</em>}
                    {u.twoFactor && <em className="tag">Two-step</em>}
                    {!u.isActive && <em className="tag tag-off">Can't sign in</em>}
                    {u.invitePending && <em className="tag">Invited</em>}
                    {u.pendingApproval && <em className="tag">Waiting for approval{u.emailConfirmed ? '' : ' (email not confirmed)'}</em>}
                    {!u.emailConfirmed && !u.pendingApproval && <em className="tag tag-off">Email not confirmed</em>}
                  </span>
                  <span className="muted">{u.username}, {plural(u.tripCount, 'journey')}{u.lastTrip ? `, last ${fmtDate(u.lastTrip)}` : ''}</span>
                </span>
              </button>
              {u.pendingApproval && (
                <span className="btn-row">
                  <button type="button" className="btn btn-primary btn-small" onClick={() => decide(u, 'approve')}>Approve</button>
                  <button type="button" className="btn btn-quiet btn-small" onClick={() => decide(u, 'reject')}>Reject</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <Sheet open={inviting} onClose={() => setInviting(false)} title="Invite by email">
        {inviting && <InviteForm onDone={done} />}
      </Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a user">
        {adding && <UserForm me={me} onDone={done} />}
      </Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing ? `Edit ${editing.username}` : ''}>
        {editing && <UserForm user={editing} me={me} onDone={done} />}
      </Sheet>
    </div>
  );
}

// ───────────────────────── Activity log ─────────────────────────

/** One log entry as a plain sentence. */
function describe({ action, target, detail }) {
  switch (action) {
    case 'user.create': return `Created the account ${target}${detail?.admin ? ' as an admin' : ''}`;
    case 'user.update': return `Changed ${target}: ${(detail?.changes || []).join(', ')}`;
    case 'user.delete': return `Deleted the account ${target} and its records`;
    case 'backup.create': return `Made a backup${target ? ` (${target})` : ''}`;
    case 'backup.download': return `Downloaded the backup ${target}`;
    case 'backup.restore': return `Restored the database from ${target}`;
    case 'backup.delete': return `Deleted the backup ${target}${detail?.fileError ? ` from the history; its file could not be deleted (${detail.fileError})` : ''}`;
    case 'connector.connect': return `Connected ${target} to this app`;
    case 'connector.disconnect': return `Disconnected ${target}`;
    case 'connector.settings': return detail?.allowChanges ? 'Let Claude suggest and request changes' : 'Stopped Claude suggesting and requesting changes';
    case 'change.request': return `Asked for a change: ${target}`;
    case 'change.approve': return `Approved a change Claude asked for: ${target}${detail?.outcome === 'failed' ? ` (it couldn't be done: ${detail.result})` : ''}`;
    case 'change.reject': return `Rejected a change Claude asked for: ${target}`;
    case 'backup.settings': return `Set backups to keep to ${detail?.keep} (was ${detail?.before})${detail?.removed ? `, deleting ${detail.removed} older ${detail.removed === 1 ? 'backup' : 'backups'}` : ''}`;
    case 'auth.password_change': return `${target} changed their password`;
    case 'auth.password_reset_request': return `A password reset email was sent to ${target}`;
    case 'auth.password_reset': return `${target} set a new password from a reset email`;
    case 'auth.2fa_enable': return `${target} turned on two-step sign-in`;
    case 'auth.2fa_disable': return `${target} turned off two-step sign-in`;
    case 'user.invite': return `Invited ${target}${detail?.admin ? ' as an admin' : ''}${detail?.emailed === false ? " (the email couldn't be sent)" : ''}`;
    case 'user.invite_resent': return `Sent the invite to ${target} again`;
    case 'auth.invite_accepted': return `${target} accepted their invite and chose a password`;
    case 'feature.on': return `Switched on ${target}`;
    case 'feature.off': return `Switched off ${target}`;
    case 'settings.change': return `Changed site settings: ${target}`;
    case 'settings.test_email': return `Sent a test email to ${target}${detail?.ok === false ? " (it couldn't be sent)" : ''}`;
    case 'settings.test_s3': return 'Tested S3';
    case 'settings.test_smb': return 'Tested the SMB share';
    case 'maintenance.on': return 'Turned on maintenance mode';
    case 'maintenance.off': return 'Turned off maintenance mode';
    case 'auth.sign_out_device': return `${target} signed out ${detail?.device || 'a device'}`;
    case 'auth.sign_out_others': return `${target} signed out all their other devices`;
    case 'job.run': return `Ran ${target} now${detail?.status === 'failed' ? ` (it failed: ${detail.result})` : ''}`;
    case 'error.resolve': return `Resolved the error "${target}"`;
    case 'error.reopen': return `Reopened the error "${target}"`;
    case 'checklist.mark': return `Marked "${target}" ${detail?.result === null ? 'unchecked' : detail?.result}`;
    case 'update.check': return 'Checked for an update';
    case 'update.install': return `Started updating${target ? ` to ${target}` : ''}`;
    case 'update.resume': return 'Resumed automatic updates';
    case 'update.goback': return `Started going back${target ? ` to ${target}` : ''}`;
    case 'auth.recovery_code_used': return `${target} signed in with a recovery code`;
    default: return `${action} ${target}`.trim();
  }
}

export function ActivityScreen({ back }) {
  const [entries, setEntries] = useState(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async (before) => {
    try {
      const res = await api('GET', `/audit${before ? `?before=${before}` : ''}`);
      setEntries((cur) => (before ? [...(cur || []), ...res.entries] : res.entries));
      setMore(res.more);
      setError(null);
    } catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>Activity log</h1>
      </header>
      <p className="lede">Changes to accounts and backups, and security changes people made to their own account. Kept for two years.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {!entries && !error && <p className="muted">Loading…</p>}
      {entries?.length === 0 && <p className="muted">Nothing has been recorded yet.</p>}
      {entries?.length > 0 && (
        <ul className="activity">
          {entries.map((e) => (
            <li key={e.id}>
              <span>{describe(e)}</span>
              <span className="muted small">{when(e.at)}{e.actor && e.actor !== e.target ? `, by ${e.actor}` : ''}{e.ip ? `, from ${e.ip}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
      {more && <button type="button" className="btn btn-quiet btn-block mt" onClick={() => load(entries[entries.length - 1].id)}>Show earlier</button>}
    </div>
  );
}

// ───────────────────────── Backups ─────────────────────────

const size = (b) => (b === null ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const targetName = { local: 'Server folder', s3: 'S3 bucket', smb: 'SMB share', network: 'Network Manager' };

export function BackupsScreen({ back }) {
  const { data, error, reload } = useLoad('/backups');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [keep, setKeep] = useState('');
  useEffect(() => { if (data) setKeep(String(data.config.keep)); }, [data?.config.keep]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveKeep(e) {
    e.preventDefault();
    const n = Number(keep);
    const stored = data.backups.filter((b) => b.status === 'ok' && b.target === 'local').length;
    if (n < data.config.keep && stored > n && !confirm(`Keep only the newest ${n}? Older backups will be deleted now and can't be brought back.`)) return;
    setBusy(true);
    try {
      const res = await api('PUT', '/backups/settings', { keep: n });
      toast(res.removed ? `Saved. ${plural(res.removed, 'older backup')} deleted.` : 'Saved');
      reload();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(false); }
  }
  const keepValid = /^\d+$/.test(keep) && Number(keep) >= 1 && Number(keep) <= (data?.config.maxKeep || 365);

  async function remove(b) {
    const what = b.status === 'ok' && b.target !== 'network'
      ? `Delete the backup from ${when(b.createdAt)} (${targetName[b.target] || b.target})? The file is deleted too and can't be brought back.`
      : 'Remove this entry from the history?';
    if (!confirm(what)) return;
    setBusy(true);
    try {
      const res = await api('DELETE', `/backups/${b.id}`);
      if (res.fileError) toast(`Removed from the history, but the file couldn't be deleted: ${res.fileError}`, 'error');
      else toast(res.fileDeleted ? 'Backup deleted' : 'Entry removed');
      reload();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }

  async function backupNow(targets) {
    setBusy(true);
    try {
      const { results } = await api('POST', '/backups', { targets });
      const failed = results.filter((r) => r.status !== 'ok');
      toast(failed.length ? `Backup failed: ${failed.map((f) => f.error).join('; ')}` : 'Backup complete', failed.length ? 'error' : 'ok');
      reload();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }

  async function restore() {
    setBusy(true);
    try {
      await api('POST', `/backups/${restoring.id}/restore`, { confirm: confirmText });
      setRestoring(null);
      setConfirmText('');
      toast('Restored. Every device will reload its data on the next sync.');
      reload();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }

  const cfg = data?.config;
  // Every place that is set up, for a one-off backup to all of them.
  const everywhere = cfg ? ['local', ...(cfg.s3 ? ['s3'] : []), ...(cfg.smb ? ['smb'] : [])] : [];
  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>Backups</h1>
      </header>
      {error && <p className="notice notice-warn">{error}</p>}
      {cfg && (
        <section className="panel">
          {cfg.network ? (
            <p>Mileage Tracker runs on the network database, so the Network Manager backs it up every night. To restore a backup, open Network Manager, Database, Backups. The ones below from before the move are from its own database.</p>
          ) : (
            <>
              <p>
                Automatic backups: <strong>{cfg.schedule}</strong>, to {cfg.defaultTargets.map((t) => targetName[t]).join(' and ')}.
              </p>
              <p className="muted small">Server folder: {cfg.localDir}. S3: {cfg.s3 ? 'set up' : 'not set up'}. SMB share: {cfg.smb ? 'set up' : 'not set up'}. Change these on <a href="#site-settings">Site settings</a>.</p>
            </>
          )}
          <div className="btn-row wrap">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => backupNow(cfg.defaultTargets)}>
              {busy ? 'Working…' : 'Back up now'}
            </button>
            {!cfg.network && everywhere.length > cfg.defaultTargets.length && (
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => backupNow(everywhere)}>
                {everywhere.length === 2 ? 'Back up to both' : 'Back up everywhere'}
              </button>
            )}
          </div>
          {!cfg.network && <form className="mt" onSubmit={saveKeep} noValidate>
            <Field label="Backups to keep" hint={`In each place. When there are more, the oldest are deleted. 1 to ${cfg.maxKeep}.`}
              error={keep !== '' && !keepValid ? `Enter a whole number from 1 to ${cfg.maxKeep}` : null}>
              {(id) => <input id={id} inputMode="numeric" autoComplete="off" value={keep} onChange={(e) => setKeep(e.target.value.trim())} />}
            </Field>
            <button type="submit" className="btn btn-quiet" disabled={busy || !keepValid || Number(keep) === cfg.keep}>Save</button>
          </form>}
        </section>
      )}
      {data && (
        <section className="list-section">
          <div className="list-head"><h2>History</h2></div>
          {data.backups.length === 0 && <p className="muted pad">No backups yet.</p>}
          <ul className="backups">
            {data.backups.map((b) => (
              <li key={b.id} className={b.status === 'failed' ? 'is-failed' : ''}>
                <div>
                  <p className="b-when">{when(b.createdAt)}</p>
                  <p className="muted small">
                    {b.status === 'restored' ? `Restored from ${b.filename}` : `${targetName[b.target] || b.target}${b.sizeBytes ? `, ${size(b.sizeBytes)}` : ''}, by ${b.createdBy}`}
                  </p>
                  {b.status === 'ok' && b.target !== 'local' && <p className="muted small b-location">{b.location}</p>}
                  {b.status === 'failed' && <p className="warn-text small">{b.error}</p>}
                </div>
                <div className="b-actions">
                  {b.status === 'ok' && b.target !== 'network' && (
                    <>
                      <button type="button" className="btn btn-quiet btn-small"
                        onClick={() => downloadWithAuth(`/backups/${b.id}/download`, b.filename).catch((e) => toast(errText(e), 'error'))}>Download</button>
                      {!cfg.network && <button type="button" className="btn btn-danger-quiet btn-small" onClick={() => setRestoring(b)}>Restore</button>}
                    </>
                  )}
                  <button type="button" className="btn btn-danger-quiet btn-small" disabled={busy} onClick={() => remove(b)}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Sheet open={!!restoring} onClose={() => setRestoring(null)} title="Restore this backup?">
        {restoring && (
          <div>
            <p>All users' journeys, rates and accounts will go back to how they were at <strong>{when(restoring.createdAt)}</strong>. A backup of the current data is taken first, so you can undo this.</p>
            <p>Changes still waiting on people's phones will sync up afterwards.</p>
            <Field label="Type RESTORE to confirm">
              {(id) => <input id={id} value={confirmText} autoCapitalize="characters" onChange={(e) => setConfirmText(e.target.value)} />}
            </Field>
            <div className="btn-row">
              <button type="button" className="btn btn-danger" disabled={busy || confirmText !== 'RESTORE'} onClick={restore}>
                {busy ? 'Restoring…' : 'Restore backup'}
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
