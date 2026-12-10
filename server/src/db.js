import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Return DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifting).
pg.types.setTypeParser(1082, (v) => v);
// Return NUMERIC as JS numbers (values here are small: miles and pence).
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export const query = (text, params) => pool.query(text, params);

export async function migrate() {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sql = fs.readFileSync(path.join(dir, 'schema.sql'), 'utf8');
  await pool.query(sql);
  await markDatabaseFormat();
}

// The database's format: raised by a release that changes the database so that older versions can't read it
// ("databaseFormat" in server/package.json). It only ever goes up, so going back to an older version can be refused.
const PKG = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
export const DATABASE_FORMAT = Number(PKG.databaseFormat) || 1;
async function markDatabaseFormat() {
  await pool.query(
    `INSERT INTO meta (key, value) VALUES ('database_format', $1) ON CONFLICT (key)
       DO UPDATE SET value = GREATEST(meta.value::int, EXCLUDED.value::int)::text`, [String(DATABASE_FORMAT)]);
}
/** The format of the database as it is now (a newer version may have raised it). */
export async function databaseFormat() {
  const { rows: [r] } = await pool.query("SELECT value FROM meta WHERE key='database_format'");
  return Number(r?.value) || DATABASE_FORMAT;
}

export async function withTx(fn) {
  const client = await pool.connect();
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
