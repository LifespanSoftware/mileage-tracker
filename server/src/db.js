import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Return DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifting).
pg.types.setTypeParser(1082, (v) => v);
// Return NUMERIC as JS numbers (values here are small: miles and pence).
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

// The database in use: the app's own (DATABASE_URL), or its database on the Tavvi.app network (networkdb.js decides at start).
let pool = null;
let onNetwork = false;
const openPool = ({ url, ssl }) => {
  const p = new pg.Pool({ connectionString: url, ssl });
  // An idle connection the server closed (a restart, a new password) must not stop the app: the pool opens another.
  p.on('error', (e) => console.warn('A database connection was lost:', e.message));
  return p;
};
export function useDatabase(address, { network = false } = {}) {
  pool = openPool(address);
  onNetwork = network;
}
export const closeDatabase = () => pool?.end();
const db = () => {
  if (!pool) throw new Error("The database isn't ready yet");
  return pool;
};

export const query = async (text, params) => db().query(text, params);

/** Bring a database to this version's layout: the one in use, or the one at `address`. */
export async function migrate(address) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = fs.readFileSync(path.join(dir, 'schema.sql'), 'utf8');
  const on = address ? openPool(address) : db();
  try {
    await on.query(sql);
    await markDatabaseFormat(on);
  } finally {
    if (address) await on.end();
  }
}

// The database's format: raised by a release that changes the database so that older versions can't read it
// ("databaseFormat" in server/package.json). It only ever goes up, so going back to an older version can be refused.
const PKG = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
export const DATABASE_FORMAT = Number(PKG.databaseFormat) || 1;
// Format 2 is a version that knows about the network database. The app's own database stays readable by older versions
// (OWN_FORMAT); once the app runs on the network database they would start on the old data left here, so they're refused.
const OWN_FORMAT = 1;
async function markDatabaseFormat(on) {
  await on.query(
    `INSERT INTO meta (key, value) VALUES ('database_format', $1) ON CONFLICT (key)
       DO UPDATE SET value = GREATEST(meta.value::int, EXCLUDED.value::int)::text`, [String(onNetwork ? DATABASE_FORMAT : OWN_FORMAT)]);
}
/** The format of the database as it is now (a newer version may have raised it). */
export async function databaseFormat() {
  const { rows: [r] } = await query("SELECT value FROM meta WHERE key='database_format'");
  return Number(r?.value) || OWN_FORMAT;
}

export async function withTx(fn) {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
