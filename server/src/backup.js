// Database backups with pg_dump to a local folder and/or any S3-compatible bucket.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { queueEvent } from './outbox.js';
import { query, migrate } from './db.js';
import { netdb } from './networkdb.js';
import { HttpError } from './http.js';
import { logError } from './errors.js';
import { setting } from './settings.js';

const env = process.env;
export const BACKUP_DIR = path.resolve(env.BACKUP_DIR || '/backups');
// One backup, restore or clean-up at a time.
let busy = false;
/** Whether a backup, restore or clean-up is running now. */
export const backupBusy = () => busy;
export async function exclusive(fn) {
  if (busy) throw new HttpError(409, 'A backup or restore is already running');
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

export const MAX_KEEP = 365;
const clampKeep = (n) => Math.min(MAX_KEEP, Math.max(1, Math.floor(Number(n)) || 30));

/** How many backups to keep in each place: the number set on the Backups screen, else BACKUP_KEEP, else 30. */
export async function getKeep() {
  const { rows } = await query("SELECT value FROM meta WHERE key='backup_keep'");
  return clampKeep(rows[0]?.value ?? env.BACKUP_KEEP);
}

export async function setKeep(n) {
  await query(`INSERT INTO meta (key, value) VALUES ('backup_keep', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [String(clampKeep(n))]);
}

export const TARGETS = ['local', 's3', 'smb'];
/** BACKUP_TARGET: local, s3, smb or several separated by commas. "both" (from before SMB) means local and S3. */
export function defaultTargets() {
  const t = (setting('BACKUP_TARGET') || 'local').toLowerCase();
  if (t === 'both') return ['local', 's3'];
  const list = TARGETS.filter((x) => t.split(',').map((s) => s.trim()).includes(x));
  return list.length ? list : ['local'];
}
export const s3Configured = () => !!setting('S3_BUCKET');

// ── S3 (AWS, MinIO, Backblaze B2, Wasabi, Cloudflare R2…) ──
let s3mod;
let s3client;
let s3for = '';
async function s3() {
  if (!s3mod) {
    try {
      s3mod = await import('@aws-sdk/client-s3');
    } catch {
      throw new Error('S3 support is not installed (npm install @aws-sdk/client-s3)');
    }
  }
  // Rebuilt whenever Site settings change.
  const keyId = setting('AWS_ACCESS_KEY_ID');
  const secretKey = setting('AWS_SECRET_ACCESS_KEY');
  const config = {
    region: setting('S3_REGION') || 'eu-west-2',
    endpoint: setting('S3_ENDPOINT') || undefined,
    forcePathStyle: setting('S3_FORCE_PATH_STYLE') === 'true',
    // Keys from Site settings or the environment; without them, the SDK's own chain (e.g. an instance role).
    credentials: keyId && secretKey ? { accessKeyId: keyId, secretAccessKey: secretKey } : undefined,
  };
  const sig = JSON.stringify(config);
  if (!s3client || sig !== s3for) { s3client = new s3mod.S3Client(config); s3for = sig; }
  return { m: s3mod, c: s3client };
}
const bucket = () => setting('S3_BUCKET');
const sse = () => setting('S3_SSE') || undefined;

/** Check S3 works with the current settings: list the backup folder, then write and delete a small file. */
export async function testS3() {
  if (!s3Configured()) throw new HttpError(400, 'Set the S3 bucket first');
  const { m, c } = await s3();
  const Key = `${s3Prefix()}write-test-${Date.now()}.txt`;
  await c.send(new m.ListObjectsV2Command({ Bucket: bucket(), Prefix: s3Prefix(), MaxKeys: 1 }));
  await c.send(new m.PutObjectCommand({ Bucket: bucket(), Key, Body: 'Mileage Tracker S3 test', ServerSideEncryption: sse() }));
  await c.send(new m.DeleteObjectCommand({ Bucket: bucket(), Key }));
  return `Listed, wrote and deleted a test file in s3://${bucket()}/${s3Prefix()}`;
}
// "Folder in the bucket". It always ends in / so "backups" and "backups/" are the same folder (before 1.2.3,
// "backups" put files at the top of the bucket named "backupsmileage-…"). Empty means the top of the bucket.
const s3Prefix = () => {
  const p = String(setting('S3_PREFIX') ?? 'mileage-tracker/').trim().replace(/^\/+/, '');
  return p && !p.endsWith('/') ? `${p}/` : p;
};

// ── SMB share (Windows, a NAS, Samba), through smbclient ──
export const smbConfigured = () => !!setting('SMB_SHARE');
const smbFolder = () => String(setting('SMB_FOLDER') ?? 'mileage-tracker').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
const smbPath = (folder, name) => [folder, name].filter(Boolean).join('/').replace(/\//g, '\\');
const SMB_MISSING = /NT_STATUS_(OBJECT_NAME_NOT_FOUND|OBJECT_PATH_NOT_FOUND|NO_SUCH_FILE)/;

/** Run smbclient commands on a share. The password goes in a credentials file only this process can read. */
async function smb(commands, share = setting('SMB_SHARE')) {
  if (!share) throw new HttpError(400, 'No SMB share is set (Settings, Site settings)');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'smb-'));
  try {
    const args = [share, '-m', 'SMB3', '-c', commands];
    const user = setting('SMB_USER');
    if (user) {
      const auth = path.join(dir, 'auth');
      const domain = setting('SMB_DOMAIN');
      await fsp.writeFile(auth, `username = ${user}\npassword = ${setting('SMB_PASSWORD') || ''}\n${domain ? `domain = ${domain}\n` : ''}`, { mode: 0o600 });
      args.push('-A', auth);
    } else {
      args.push('-N'); // guest
    }
    return await new Promise((resolve, reject) => {
      const p = spawn('smbclient', args, { env: process.env });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error('smbclient is not installed on the server') : e));
      // smbclient carries on after a failed command, so look for an NT_STATUS error as well as the exit code.
      p.on('close', (code) => {
        const status = /NT_STATUS_[A-Z_]+/.exec(out);
        if (code !== 0 || status) reject(new Error(status ? `${status[0]}${/LOGON_FAILURE/.test(status[0]) ? ' (wrong user name or password)' : /BAD_NETWORK_NAME/.test(status[0]) ? ' (no share by that name)' : ''}` : out.trim() || `smbclient exited with ${code}`));
        else resolve(out);
      });
    });
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** Make the backup folder on the share, a level at a time; levels that are already there are fine. */
async function smbEnsureFolder() {
  const parts = smbFolder().split('/').filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    await smb(`mkdir "${smbPath(parts.slice(0, i).join('/'))}"`).catch((e) => {
      if (!/OBJECT_NAME_COLLISION/.test(e.message)) throw e;
    });
  }
}
const smbLocation = (name) => `smb:${setting('SMB_SHARE')}/${[smbFolder(), name].filter(Boolean).join('/')}`;
/** smb://server/share/folder/file → { share, file } */
function parseSmb(location) {
  const m = /^smb:(\/\/[^/]+\/[^/]+)\/(.+)$/.exec(location);
  if (!m) throw new Error('Bad SMB location');
  return { share: m[1], file: m[2] };
}

async function listSmb() {
  const out = await smb(`ls "${smbPath(smbFolder(), 'mileage-*.dump')}"`).catch((e) => {
    if (SMB_MISSING.test(e.message)) return '';
    throw e;
  });
  return [...out.matchAll(/^\s+(mileage-\S+\.dump)\s/gm)].map((m) => m[1]).sort();
}

/** Check the share works: make the folder, write a small file, find it and delete it. */
export async function testSmb() {
  if (!smbConfigured()) throw new HttpError(400, 'Set the SMB share first');
  await smbEnsureFolder();
  const tmp = path.join(os.tmpdir(), `smb-test-${Date.now()}.txt`);
  await fsp.writeFile(tmp, 'Mileage Tracker SMB test');
  const name = path.basename(tmp);
  try {
    await smb(`put "${tmp}" "${smbPath(smbFolder(), name)}"; ls "${smbPath(smbFolder(), name)}"; del "${smbPath(smbFolder(), name)}"`);
  } finally {
    await fsp.unlink(tmp).catch(() => {});
  }
  return `Wrote and deleted a test file in ${setting('SMB_SHARE')}/${smbFolder()}`;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: process.env });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`${cmd} is not installed on the server`) : e));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} exited with ${code}`))));
  });
}

async function record(row) {
  await query(
    `INSERT INTO backups (filename,target,location,size_bytes,status,error,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [row.filename, row.target, row.location || '-', row.size ?? null, row.status, row.error ?? null, row.createdBy]
  );
}

// Names sort by time, so the oldest come first. Deleted backups also leave the history list,
// which only offers Download and Restore for files that still exist.
const forget = (target, filenames) => (filenames.length
  ? query("DELETE FROM backups WHERE target=$1 AND status='ok' AND filename = ANY($2)", [target, filenames])
  : null);

async function pruneLocal(keep) {
  const files = (await fsp.readdir(BACKUP_DIR)).filter((f) => /^mileage-.*\.dump$/.test(f)).sort();
  const old = files.slice(0, Math.max(0, files.length - keep));
  for (const f of old) await fsp.unlink(path.join(BACKUP_DIR, f)).catch(() => {});
  await forget('local', old);
  return old.length;
}

async function pruneS3(keep) {
  const { m, c } = await s3();
  const list = await c.send(new m.ListObjectsV2Command({ Bucket: bucket(), Prefix: s3Prefix() }));
  const keys = (list.Contents || []).map((o) => o.Key).filter((k) => /mileage-.*\.dump$/.test(k)).sort();
  const old = keys.slice(0, Math.max(0, keys.length - keep));
  if (old.length) {
    await c.send(new m.DeleteObjectsCommand({ Bucket: bucket(), Delete: { Objects: old.map((Key) => ({ Key })) } }));
  }
  await forget('s3', old.map((k) => path.posix.basename(k)));
  return old.length;
}

/**
 * The history can list backups the folder or bucket no longer shows: made under an earlier S3 bucket or
 * prefix, or deleted outside the app. Entries beyond the newest `keep` go too, with their file wherever
 * the entry says it was stored. If that file can't be reached the entry still goes.
 */
async function pruneHistory(target, keep) {
  const { rows } = await query(
    "SELECT * FROM backups WHERE target=$1 AND status='ok' ORDER BY created_at DESC, id DESC OFFSET $2", [target, keep]);
  for (const b of rows) {
    await deleteBackupFile(b).catch(() => {});
    await query('DELETE FROM backups WHERE id=$1', [b.id]);
  }
  return rows.length;
}

async function pruneSmb(keep) {
  const names = await listSmb();
  const old = names.slice(0, Math.max(0, names.length - keep));
  for (const n of old) await smb(`del "${smbPath(smbFolder(), n)}"`).catch(() => {});
  await forget('smb', old);
  return old.length;
}

async function pruneTarget(target, keep) {
  let removed = 0;
  if (target === 'local' && fs.existsSync(BACKUP_DIR)) removed += await pruneLocal(keep);
  if (target === 's3' && s3Configured()) removed += await pruneS3(keep);
  if (target === 'smb' && smbConfigured()) removed += await pruneSmb(keep);
  return removed + await pruneHistory(target, keep);
}

/** Delete backups beyond the number to keep, in each place. Returns how many went. */
export async function pruneBackups() {
  const keep = await getKeep();
  let removed = 0;
  for (const t of TARGETS) removed += await pruneTarget(t, keep);
  return removed;
}

/** Dump the whole database (pg_dump custom format, compressed) and store it in each target. */
/** Tell the Network Manager how a backup went. */
const announce = (results) => {
  const bad = results.filter((r) => r.status !== 'ok');
  return queueEvent(bad.length ? 'backup.failed' : 'backup.finished', {
    file: results[0]?.filename, size: results[0]?.size ?? null, places: results.map((r) => r.target), message: bad.map((r) => `${r.target}: ${r.error}`).join('; '),
  });
};

export const NETWORK_RESTORE = 'The app runs on the network database: restore it on Network Manager, Database, Backups.';

/** On the network database the Network Manager keeps the backups: ask it for one, and note it in the history here. */
async function networkBackup(createdBy) {
  const row = { filename: 'network-database', target: 'network', location: 'Network Manager, Database, Backups', createdBy };
  try {
    const { file, size } = await netdb.bankBackup(createdBy);
    Object.assign(row, { filename: file, size, status: 'ok' });
  } catch (e) {
    Object.assign(row, { status: 'failed', error: e.message });
  }
  await record(row);
  await announce([row]);
  return [row];
}

export async function runBackup({ targets = defaultTargets(), createdBy = 'schedule', prune = true } = {}) {
  if (netdb.onNetwork()) return networkBackup(createdBy);
  // Millisecond timestamp plus a random suffix: names sort chronologically and can never collide.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 23);
  const filename = `mileage-${stamp}-${crypto.randomBytes(3).toString('hex')}.dump`;
  const tmp = path.join(os.tmpdir(), filename);
  const results = [];

  try {
    await run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', tmp, env.DATABASE_URL]);
  } catch (e) {
    for (const target of targets) {
      const row = { filename, target, status: 'failed', error: e.message, createdBy };
      await record(row);
      results.push(row);
    }
    await announce(results);
    return results;
  }
  const size = (await fsp.stat(tmp)).size;
  const keep = await getKeep();

  for (const target of targets) {
    const row = { filename, target, size, createdBy };
    try {
      if (target === 'local') {
        await fsp.mkdir(BACKUP_DIR, { recursive: true });
        row.location = path.join(BACKUP_DIR, filename);
        await fsp.copyFile(tmp, row.location, fs.constants.COPYFILE_EXCL);
      } else if (target === 's3') {
        if (!s3Configured()) throw new Error('No S3 bucket is set (Settings, Site settings, or S3_BUCKET)');
        const { m, c } = await s3();
        const Key = s3Prefix() + filename;
        await c.send(new m.PutObjectCommand({
          Bucket: bucket(), Key, Body: fs.createReadStream(tmp), ContentLength: size,
          ContentType: 'application/octet-stream', ServerSideEncryption: sse(),
        }));
        row.location = `s3://${bucket()}/${Key}`;
      } else if (target === 'smb') {
        if (!smbConfigured()) throw new Error('No SMB share is set (Settings, Site settings, or SMB_SHARE)');
        await smbEnsureFolder();
        await smb(`put "${tmp}" "${smbPath(smbFolder(), filename)}"`);
        row.location = smbLocation(filename);
      } else {
        throw new Error(`Unknown backup target "${target}"`);
      }
      row.status = 'ok';
    } catch (e) {
      row.status = 'failed';
      row.error = e.message;
    }
    await record(row);
    results.push(row);
    // After recording, so the new backup counts towards the number kept. A clean-up that fails
    // is noted but doesn't make a backup that was stored look failed.
    if (prune && row.status === 'ok') {
      await pruneTarget(target, keep).catch((e) => logError('job', e, { job: 'deleting old backups', place: target }));
    }
  }
  await fsp.unlink(tmp).catch(() => {});
  await announce(results);
  return results;
}

/** Make a backup available as a local file (downloading it from S3 if needed). */
export async function fetchBackupFile(b) {
  if (b.target === 'network') throw new HttpError(409, 'The Network Manager keeps that backup: see Network Manager, Database, Backups.');
  if (b.target === 'local') {
    // Only ever read from inside the backup folder.
    const p = path.resolve(b.location);
    if (!p.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(p)) {
      throw new HttpError(410, "That backup's file is no longer in the backup folder. Delete the entry to tidy the list.");
    }
    return { path: p, temp: false };
  }
  if (b.target === 'smb') {
    const { share, file } = parseSmb(b.location);
    const tmp = path.join(os.tmpdir(), `restore-${Date.now()}-${path.basename(b.filename)}`);
    try {
      await smb(`get "${file.replace(/\//g, '\\')}" "${tmp}"`, share);
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      if (SMB_MISSING.test(e.message)) throw new HttpError(410, `That backup's file is no longer on the SMB share (${b.location}). Delete the entry to tidy the list.`);
      throw e;
    }
    return { path: tmp, temp: true };
  }
  const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(b.location);
  if (!match) throw new Error('Bad S3 location');
  const { m, c } = await s3();
  let obj;
  try {
    obj = await c.send(new m.GetObjectCommand({ Bucket: match[1], Key: match[2] }));
  } catch (e) {
    // Without permission to list the bucket, S3 answers "Access Denied" for a file that isn't there.
    const status = e.$metadata?.httpStatusCode;
    if (e.name === 'NoSuchKey' || e.name === 'AccessDenied' || status === 403 || status === 404) {
      throw new HttpError(410, `That backup's file is no longer in the S3 bucket (${b.location}), or the app may no longer read it. Delete the entry to tidy the list.`);
    }
    throw e;
  }
  const tmp = path.join(os.tmpdir(), `restore-${Date.now()}-${path.basename(b.filename)}`);
  await pipeline(obj.Body, fs.createWriteStream(tmp));
  return { path: tmp, temp: true };
}

/**
 * Delete a backup's file, wherever its history entry says it was stored. Throws if it can't be
 * deleted (e.g. the S3 bucket has since changed); a file that is already gone counts as deleted.
 */
export async function deleteBackupFile(b) {
  if (b.target === 'network') throw new Error('the Network Manager keeps it, and deletes old ones itself');
  if (b.target === 'local') {
    const p = path.resolve(b.location);
    if (!p.startsWith(BACKUP_DIR + path.sep)) throw new Error('The file is outside the current backup folder');
    await fsp.unlink(p).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    return;
  }
  if (b.target === 'smb') {
    const { share, file } = parseSmb(b.location);
    await smb(`del "${file.replace(/\//g, '\\')}"`, share).catch((e) => { if (!SMB_MISSING.test(e.message)) throw e; });
    return;
  }
  const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(b.location);
  if (!match) throw new Error('Bad S3 location');
  const { m, c } = await s3();
  await c.send(new m.DeleteObjectCommand({ Bucket: match[1], Key: match[2] }));
}

// Site settings and signed-in devices are about this server too: a restore mustn't change where backups go or sign people out.
const KEPT_TABLES = ['job_runs', 'checklist_marks', 'site_settings', 'sessions', 'alerts'];

/** Replace the database contents with a backup, then tell devices to re-download. */
export async function restoreBackup(b) {
  if (netdb.onNetwork()) throw new HttpError(409, NETWORK_RESTORE);
  const file = await fetchBackupFile(b);
  // The backup log lives in the same database; keep today's log rather than the restored (older) one.
  const { rows: log } = await query('SELECT * FROM backups ORDER BY id');
  // Likewise the activity log: a restore must not erase the record of what was done since the backup.
  const { rows: activity } = await query('SELECT * FROM audit_log ORDER BY id');
  // And how many backups to keep: restoring old data shouldn't quietly change what gets deleted.
  const keep = await getKeep();
  // Likewise the record of background jobs and the release checklist, which are about this server, not the data.
  const kept = {};
  for (const t of KEPT_TABLES) kept[t] = (await query(`SELECT coalesce(json_agg(x), '[]') AS rows FROM ${t} x`)).rows[0].rows;
  try {
    await run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction',
      '--dbname', env.DATABASE_URL, file.path]);
    await migrate(); // a backup from an older version won't have newer tables and columns
    await query("UPDATE meta SET value = gen_random_uuid()::text WHERE key='data_epoch'");
    await query('TRUNCATE backups');
    for (const r of log) {
      await query(
        `INSERT INTO backups (id,filename,target,location,size_bytes,status,error,created_by,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [r.id, r.filename, r.target, r.location, r.size_bytes, r.status, r.error, r.created_by, r.created_at]
      );
    }
    await query("SELECT setval(pg_get_serial_sequence('backups','id'), GREATEST((SELECT max(id) FROM backups), 1))");
    await setKeep(keep);
    for (const t of KEPT_TABLES) {
      await query(`TRUNCATE ${t}`);
      await query(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(null::${t}, $1)`, [JSON.stringify(kept[t])]);
    }
    for (const t of ['job_runs', 'alerts']) {
      await query(`SELECT setval(pg_get_serial_sequence('${t}','id'), GREATEST((SELECT max(id) FROM ${t}), 1))`);
    }
    await query('TRUNCATE audit_log');
    for (const r of activity) {
      await query('INSERT INTO audit_log (id,at,actor,action,target,detail,ip) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [r.id, r.at, r.actor, r.action, r.target, JSON.stringify(r.detail), r.ip]);
    }
    await query("SELECT setval(pg_get_serial_sequence('audit_log','id'), GREATEST((SELECT max(id) FROM audit_log), 1))");
    await query('INSERT INTO backups (filename,target,location,status,created_by) VALUES ($1,$2,$3,$4,$5)',
      [b.filename, b.target, b.location, 'restored', 'restore']);
  } finally {
    if (file.temp) await fsp.unlink(file.path).catch(() => {});
  }
}

// ── Schedule: BACKUP_TIME=HH:MM (server local time, TZ env) runs daily. Empty or "off" disables. ──
export function backupSchedule() {
  if (netdb.onNetwork()) return 'nightly, by the Network Manager';
  const t = (setting('BACKUP_TIME') ?? '02:00').trim();
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(t) ? `daily at ${t}` : 'off';
}

/** When the next scheduled backup is due after `now`, or null when scheduled backups are off. */
export function nextBackupAt(now = new Date()) {
  if (netdb.onNetwork()) return null;
  const t = (setting('BACKUP_TIME') ?? '02:00').trim();
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(t)) return null;
  const [h, mi] = t.split(':').map(Number);
  const next = new Date(now);
  next.setHours(h, mi, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}
export function warnAboutBackupTime() {
  if (netdb.onNetwork()) return;
  const t = (setting('BACKUP_TIME') ?? '02:00').trim();
  if (t && t !== 'off' && !nextBackupAt()) console.warn(`BACKUP_TIME "${t}" is not HH:MM; scheduled backups are off.`);
}

// User report PDFs are separate from rotating database dumps and never auto-pruned.
export async function putReportObject(Key, Body) {
  const { m, c } = await s3();
  await c.send(new m.PutObjectCommand({ Bucket: bucket(), Key, Body, ContentType: 'application/pdf', ServerSideEncryption: sse() }));
}
export async function getReportObject(Key) {
  const { m, c } = await s3();
  const obj = await c.send(new m.GetObjectCommand({ Bucket: bucket(), Key }));
  return Buffer.from(await obj.Body.transformToByteArray());
}
export async function deleteReportObject(Key) {
  const { m, c } = await s3();
  await c.send(new m.DeleteObjectCommand({ Bucket: bucket(), Key }));
}
export const reportObjectKey = (userId, id) => `${s3Prefix().replace(/\/?$/, '/')}reports/${userId}/${id}.pdf`;
