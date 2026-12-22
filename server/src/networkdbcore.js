import pg from 'pg';

/*
 * The network database (knowledge-bank NETWORK_DATABASE.md section 4), for an app whose own database is PostgreSQL.
 * Every app that moves has this same file; what differs per app is in the hooks it is given.
 *
 * - GET {api}/v1/database with the app key gives the app's own database on the network's server. Its settings are kept
 *   (encrypted) and fetched again every hour, and when the server refuses the password.
 * - copy(): every row copied across in one transaction, each table counted on both sides. The app stays on its own
 *   database, so it can be repeated.
 * - useNetwork(): the same copy with the app's own tables locked against changes until it restarts, so nothing written
 *   in between is lost, then the app starts again on the network database.
 * - useOwn(): the way back, for 30 days: everything copied back first, then the app starts again on its own database.
 *
 * What is kept (settings, the choice, the last copy) lives in one small table in the app's OWN database, whichever
 * database is in use: it is read before the app connects to anything else. That table is never copied.
 */

export const WAY_BACK_DAYS = 30;
const RESTART_MS = 1500;
/** Text fetched and sent at a time, so a table of large rows doesn't fill the memory. */
const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_ROWS = 1000;

const ident = (s) => `"${s.replace(/"/g, '""')}"`;
const message = (err) => (err instanceof Error && err.message ? err.message : String(err?.code ?? err));

// ---------------------------------------------------------------- the copy

/** The database's own tables (not an extension's), with their columns, by "schema.table". */
async function tablesOf(c, skip) {
  const { rows } = await c.query(`
    SELECT n.nspname AS schema, t.relname AS name, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type, a.attgenerated <> '' AS generated,
           COALESCE(array_position(i.indkey::int2[], a.attnum), 0) AS pk
      FROM pg_class t
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_index i ON i.indrelid = t.oid AND i.indisprimary
     WHERE t.relkind = 'r' AND t.relpersistence = 'p' AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.classid = 'pg_class'::regclass AND d.deptype = 'e')
     ORDER BY 1, 2, a.attnum`);
  const out = new Map();
  const keys = new Map();
  for (const r of rows) {
    if (skip.has(r.name)) continue;
    const key = `${r.schema}.${r.name}`;
    if (!out.has(key)) out.set(key, { schema: r.schema, name: r.name, key, columns: [], primaryKey: [] });
    out.get(key).columns.push({ name: r.col, type: r.type, generated: r.generated });
    if (r.pk) keys.set(key, [...(keys.get(key) ?? []), [Number(r.pk), r.col]]);
  }
  for (const [key, cols] of keys) out.get(key).primaryKey = cols.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return out;
}

const full = (t) => `${ident(t.schema)}.${ident(t.name)}`;

/** The same text for the same value on both servers, whatever their settings. */
const PLAIN_TEXT =
  "SET LOCAL timezone = 'UTC'; SET LOCAL datestyle = 'ISO, YMD'; SET LOCAL intervalstyle = 'postgres'; SET LOCAL bytea_output = 'hex'; SET LOCAL extra_float_digits = 1; SET LOCAL statement_timeout = 0; SET LOCAL idle_in_transaction_session_timeout = 0";

/**
 * Copies every row of `from` into `to`, whose tables the app's migrations have already made. Both connections must be
 * in a transaction; nothing is kept unless the caller commits `to`. Values travel as PostgreSQL's own text, so every
 * type arrives exactly as it was. A table or column the migrations don't make (left from an older version) is added, so
 * nothing is left behind. Foreign keys are taken off while the rows go in and put back after, which checks them.
 */
export async function copyRows(from, to, skipTables) {
  const skip = new Set(skipTables);
  await from.query(PLAIN_TEXT);
  await to.query(PLAIN_TEXT);
  const source = await tablesOf(from, skip);
  let target = await tablesOf(to, skip);
  if (!source.size) throw new Error('There are no tables to copy.');

  let added = false;
  for (const t of source.values()) {
    const there = target.get(t.key);
    if (!there) {
      await to.query(`CREATE SCHEMA IF NOT EXISTS ${ident(t.schema)}`);
      const pk = t.primaryKey.length ? `, PRIMARY KEY (${t.primaryKey.map(ident).join(', ')})` : '';
      await to.query(`CREATE TABLE ${full(t)} (${t.columns.map((c) => `${ident(c.name)} ${c.type}`).join(', ')}${pk})`);
      added = true;
      continue;
    }
    for (const c of t.columns.filter((x) => !there.columns.some((y) => y.name === x.name))) {
      await to.query(`ALTER TABLE ${full(t)} ADD COLUMN ${ident(c.name)} ${c.type}`);
      added = true;
    }
  }
  if (added) target = await tablesOf(to, skip);

  const mine = [...source.keys()].map((k) => target.get(k));
  const names = mine.map(full);
  const foreign = (
    await to.query(
      `SELECT conrelid::regclass::text AS tab, conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'f' AND (conrelid = ANY($1::regclass[]) OR confrelid = ANY($1::regclass[]))`,
      [names],
    )
  ).rows;
  for (const f of foreign) await to.query(`ALTER TABLE ${f.tab} DROP CONSTRAINT ${ident(f.name)}`);
  const triggers = (
    await to.query(
      `SELECT tgrelid::regclass::text AS tab, tgname AS name FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O' AND tgrelid = ANY($1::regclass[])`,
      [names],
    )
  ).rows;
  for (const t of triggers) await to.query(`ALTER TABLE ${t.tab} DISABLE TRIGGER ${ident(t.name)}`);
  await to.query(`TRUNCATE ${names.join(', ')}`);

  const out = { tables: [], rows: 0 };
  for (const there of mine) {
    const here = source.get(there.key);
    const columns = there.columns.filter((c) => !c.generated && here.columns.some((x) => x.name === c.name));
    const label = there.schema === 'public' ? there.name : there.key;
    const size = (await from.query(`SELECT count(*)::float8 AS n, COALESCE(avg(pg_column_size(t.*)), 0)::float8 AS bytes FROM ${full(there)} t`)).rows[0];
    const total = Number(size.n);
    if (total && columns.length) {
      // pg_column_size counts large values as stored (compressed), so allow for them being bigger as text
      const per = Math.max(1, Math.min(BATCH_ROWS, Math.floor(BATCH_BYTES / Math.max(1, Number(size.bytes) * 4))));
      await from.query(`DECLARE network_copy NO SCROLL CURSOR FOR SELECT ${columns.map((c) => `${ident(c.name)}::text`).join(', ')} FROM ${full(there)}`);
      const insert = `INSERT INTO ${full(there)} (${columns.map((c) => ident(c.name)).join(', ')}) OVERRIDING SYSTEM VALUE
        SELECT ${columns.map((c, i) => `(r->>${i})::${c.type}`).join(', ')} FROM jsonb_array_elements($1::text::jsonb) r`;
      try {
        for (;;) {
          const { rows } = await from.query({ text: `FETCH ${per} FROM network_copy`, rowMode: 'array' });
          if (!rows.length) break;
          await to.query(insert, [JSON.stringify(rows)]);
          if (rows.length < per) break;
        }
      } catch (err) {
        throw new Error(`Couldn't copy ${label}: ${message(err)}`);
      }
      await from.query('CLOSE network_copy');
    }
    const copied = Number((await to.query(`SELECT count(*)::float8 AS n FROM ${full(there)}`)).rows[0].n);
    if (copied !== total) throw new Error(`${label} has ${total} rows but ${copied} were copied; nothing was kept.`);
    out.tables.push({ name: label, rows: copied });
    out.rows += copied;
  }

  // counters carry on where they were
  const sequences = `SELECT schemaname AS schema, sequencename AS name FROM pg_sequences WHERE schemaname NOT LIKE 'pg\\_%'`;
  const has = new Set((await to.query(sequences)).rows.map((s) => `${s.schema}.${s.name}`));
  for (const s of (await from.query(sequences)).rows) {
    if (!has.has(`${s.schema}.${s.name}`)) continue;
    const at = (await from.query(`SELECT last_value::text AS v, is_called AS c FROM ${full(s)}`)).rows[0];
    await to.query('SELECT setval($1::regclass, $2::bigint, $3)', [full(s), at.v, at.c]);
  }
  for (const t of triggers) await to.query(`ALTER TABLE ${t.tab} ENABLE TRIGGER ${ident(t.name)}`);
  for (const f of foreign) {
    try {
      await to.query(`ALTER TABLE ${f.tab} ADD CONSTRAINT ${ident(f.name)} ${f.def}`);
    } catch (err) {
      throw new Error(`${f.tab} has rows that point at something missing (${f.name}): ${message(err)}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the settings, the choice and the moves

export function createNetworkDb(hooks) {
  const table = ident(hooks.stateTable);
  let choice = null;
  let moving = false;

  const connectTo = async (a) => {
    const c = new pg.Client({ connectionString: a.url, ssl: a.ssl, connectionTimeoutMillis: 8000 });
    // a connection that drops outside a query must not stop the app
    c.on('error', () => {});
    await c.connect();
    return c;
  };
  const networkAddress = (s) => {
    // pg reads sslmode in the address as "check the certificate"; the network's server makes its own
    const url = s.url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
    return { url, ssl: s.ssl === 'require' ? { rejectUnauthorized: false } : undefined };
  };

  // ---- the small table in the app's own database
  const withOwn = async (work) => {
    const own = hooks.own();
    if (!own) throw new Error(`${hooks.app}'s own database isn't set.`);
    const c = await connectTo(own);
    try {
      return await work(c);
    } finally {
      await c.end().catch(() => {});
    }
  };
  const readKey = async (c, key) => {
    try {
      return (await c.query(`SELECT value FROM public.${table} WHERE key = $1`, [key])).rows[0]?.value ?? null;
    } catch (err) {
      if (err.code === '42P01') return null; // no table yet: nothing kept
      throw err;
    }
  };
  const writeKey = async (c, key, value) => {
    await c.query(`CREATE TABLE IF NOT EXISTS public.${table} (key text PRIMARY KEY, value text NOT NULL)`);
    await c.query(`INSERT INTO public.${table} (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);
  };
  const parse = (text) => {
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
  const readChoice = async (c) => {
    const kept = parse(await readKey(c, 'choice'));
    if (kept?.use !== 'network') return { use: 'own', url: null, ssl: 'off', since: kept?.since ?? null, by: kept?.by ?? null };
    // never quietly fall back to the old data: an address that can't be read is an error
    if (!kept.url) throw new Error(`${hooks.app} runs on the network database, but its address isn't kept.`);
    return { ...kept, url: hooks.open(kept.url) };
  };
  const writeChoice = (c, x) => writeKey(c, 'choice', JSON.stringify({ ...x, url: x.url ? hooks.seal(x.url) : null }));
  const readAccess = async (c) => {
    const sealed = await readKey(c, 'access');
    return sealed ? JSON.parse(hooks.open(sealed)) : null;
  };
  const readSettings = async (c) => {
    const sealed = await readKey(c, 'settings');
    if (!sealed) return null;
    try {
      return JSON.parse(hooks.open(sealed));
    } catch {
      return null; // sealed with another key: fetched again
    }
  };

  const restart = (why) => {
    if (hooks.restart) return hooks.restart(why);
    console.info(`[network database] ${why}: restarting`);
    // not 0: systemd's Restart=on-failure (the Proxmox installs) only starts it again after a failure
    setTimeout(() => process.exit(75), RESTART_MS);
  };

  /** Asks the bank for this app's database (it makes one the first time) and keeps the answer. */
  async function fetchSettings() {
    const access = (await hooks.access()) ?? (await withOwn(readAccess).catch(() => null));
    if (!access) throw new Error(`Add ${hooks.app}'s Tavvi.app app key first.`);
    let res;
    try {
      res = await fetch(`${access.url}/v1/database`, {
        headers: { authorization: `Bearer ${access.key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new Error(`Couldn't reach ${access.url}: ${message(err.cause ?? err)}`);
    }
    const d = await res.json().catch(() => null);
    if (!res.ok) throw new Error(d?.error || `Tavvi.app answered HTTP ${res.status} for the network database.`);
    if (!d || typeof d.url !== 'string' || typeof d.password !== 'string' || typeof d.database !== 'string')
      throw new Error("Tavvi.app answered, but not with a database's settings.");
    const s = {
      url: d.url,
      host: String(d.host ?? ''),
      port: Number(d.port) || 5432,
      database: d.database,
      user: String(d.user ?? ''),
      password: d.password,
      ssl: d.ssl === 'require' ? 'require' : 'off',
      fetchedAt: new Date().toISOString(),
    };
    await withOwn(async (c) => {
      await writeKey(c, 'settings', hooks.seal(JSON.stringify(s)));
      // kept beside them, so a changed password can be fetched before the app can read its own settings
      await writeKey(c, 'access', hooks.seal(JSON.stringify(access)));
      const now = await readChoice(c);
      if (now.use === 'network' && (now.url !== s.url || now.ssl !== s.ssl) && !moving) {
        await writeChoice(c, { ...now, url: s.url, ssl: s.ssl });
        if (choice?.use === 'network') restart("the network database's address or password changed");
      }
    });
    return s;
  }

  const refused = (err) => ['28P01', '28000', '3D000'].includes(String(err.code));

  /** A connection to the network database, with the settings fetched again when the server refuses them. */
  async function connect() {
    let s = (await withOwn(readSettings)) ?? (await fetchSettings());
    try {
      return { client: await connectTo(networkAddress(s)), settings: s };
    } catch (err) {
      if (!refused(err)) throw err;
      s = await fetchSettings();
      return { client: await connectTo(networkAddress(s)), settings: s };
    }
  }

  /** Read once at start-up, before the app connects to anything. Throws when the app's own database can't be read. */
  async function loadChoice() {
    if (choice) return choice;
    if (!hooks.own()) return (choice = { use: 'own', url: null, ssl: 'off', since: null, by: null });
    let c = await withOwn(readChoice);
    if (c.use === 'network') {
      try {
        await (await connectTo(networkAddress({ url: c.url, ssl: c.ssl }))).end();
      } catch (err) {
        // the password was changed at the bank while the app was stopped
        if (refused(err)) {
          await fetchSettings().catch((e) => console.error(`[network database] ${message(e)}`));
          c = await withOwn(readChoice);
        }
      }
    }
    return (choice = c);
  }

  /** The database to run on, once loadChoice() has answered. */
  function address() {
    if (!choice) throw new Error(`${hooks.app}'s database can't be reached yet.`);
    if (choice.use === 'network') return networkAddress({ url: choice.url, ssl: choice.ssl });
    const own = hooks.own();
    if (!own) throw new Error(`${hooks.app}'s own database isn't set.`);
    return own;
  }
  const onNetwork = () => choice?.use === 'network';

  function inUse() {
    const until = onNetwork() && choice?.since ? new Date(Date.parse(choice.since) + WAY_BACK_DAYS * 86_400_000).toISOString() : null;
    return {
      use: onNetwork() ? 'network' : 'own',
      since: choice?.since ?? null,
      by: choice?.by ?? null,
      wayBackUntil: until,
      wayBackOpen: !!until && Date.parse(until) > Date.now(),
    };
  }

  async function status() {
    const lastCopy = await withOwn(async (c) => parse(await readKey(c, 'last_copy'))).catch(() => null);
    const out = { configured: false, ok: false, database: null, host: null, fetchedAt: null, version: null, ms: null, error: null, lastCopy, inUse: inUse() };
    const show = (s) => Object.assign(out, { configured: true, database: s.database, host: `${s.host}:${s.port}`, fetchedAt: s.fetchedAt });
    let c = null;
    try {
      const got = await connect();
      c = got.client;
      show(got.settings);
      const started = Date.now();
      out.version = String((await c.query('SHOW server_version')).rows[0].server_version).split(' ')[0];
      out.ms = Date.now() - started;
      out.ok = true;
    } catch (err) {
      const s = await withOwn(readSettings).catch(() => null);
      if (s) show(s);
      out.error = message(err);
    } finally {
      await c?.end().catch(() => {});
    }
    return out;
  }

  /** One copy, or one move: everything in one transaction on the database being filled, or nothing at all. */
  async function run(by, m, backup, kind) {
    if (moving) throw new Error('A copy is already running.');
    moving = true;
    const started = Date.now();
    const r = { ok: false, at: new Date().toISOString(), ms: 0, by, backup: null, tables: [], rows: 0, error: null };
    let from = null;
    let to = null;
    try {
      if (backup) r.backup = (await hooks.backup?.(by)) ?? null;
      await m.prepare();
      from = await connectTo(m.from());
      to = await connectTo(m.to());
      const names = [...(await tablesOf(from, new Set([hooks.stateTable]))).values()].map(full);
      // one unchanging view of the database for the whole copy, taken at the first read after the lock
      await from.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      if (m.hold && names.length) {
        await from.query("SET LOCAL lock_timeout = '60s'");
        await from.query(`LOCK TABLE ${names.join(', ')} IN SHARE MODE`);
      }
      await to.query('BEGIN');
      const copied = await copyRows(from, to, [hooks.stateTable]);
      await m.done(to, { tables: copied.tables.length, rows: copied.rows });
      await to.query('COMMIT');
      await m.after?.();
      Object.assign(r, copied, { ok: true });
    } catch (err) {
      await to?.query('ROLLBACK').catch(() => {});
      r.error = message(err);
    }
    await to?.end().catch(() => {});
    // after a move the lock stays until the app has stopped: a change waiting on it must not land in the database it leaves
    if (!(r.ok && m.hold)) await from?.end().catch(() => {});
    r.ms = Date.now() - started;
    if (kind === 'copy') await withOwn((c) => writeKey(c, 'last_copy', JSON.stringify(r))).catch(() => {});
    if (r.ok && m.hold) {
      restart(kind === 'network' ? 'moved onto the network database' : 'moved back onto its own database');
      return r;
    }
    moving = false;
    await hooks
      .report?.(
        r.ok ? 'data.copied' : 'data.copy_failed',
        { ...(kind === 'copy' ? {} : { switch: kind }), tables: r.tables.length, rows: r.rows, ms: r.ms, error: r.error },
        by,
      )
      .catch((err) => console.error(`[network database] ${message(err)}`));
    return r;
  }

  async function toNetwork(by, hold) {
    if (onNetwork()) throw new Error(`${hooks.app} runs on the network database already.`);
    let s = null;
    return run(
      by,
      {
        hold,
        from: () => hooks.own(),
        to: () => networkAddress(s),
        prepare: async () => {
          // empty it (an earlier copy), then the app's own tables, made the way the app makes them
          const got = await connect();
          s = got.settings;
          try {
            await got.client.query('DROP OWNED BY CURRENT_USER');
          } finally {
            await got.client.end().catch(() => {});
          }
          await hooks.migrate(networkAddress(s));
        },
        done: async (to, copied) => {
          if (hold) await hooks.moved?.(to, 'netdb.switched', copied, by);
        },
        after: async () => {
          if (hold) await withOwn((c) => writeChoice(c, { use: 'network', url: s.url, ssl: s.ssl, since: new Date().toISOString(), by }));
        },
      },
      true,
      hold ? 'network' : 'copy',
    );
  }

  /** Copies the app's data to the network database. The app stays on its own; an earlier copy is replaced. */
  const copy = (by) => toNetwork(by, false);
  /** Moves the app onto the network database: it restarts on it a moment after this answers. */
  const useNetwork = (by) => toNetwork(by, true);
  /** Moves the app back onto its own database, with everything done since the move copied back first. */
  async function useOwn(by) {
    if (!onNetwork()) throw new Error(`${hooks.app} runs on its own database already.`);
    if (!inUse().wayBackOpen) throw new Error(`The way back was offered for ${WAY_BACK_DAYS} days after the move, and that's over.`);
    const network = address();
    return run(
      by,
      {
        hold: true,
        from: () => network,
        to: () => hooks.own(),
        // updates since the move may have changed the tables
        prepare: () => hooks.migrate(hooks.own()),
        done: async (to, copied) => {
          await hooks.moved?.(to, 'netdb.switched_back', copied, by);
          await writeChoice(to, { use: 'own', url: null, ssl: 'off', since: new Date().toISOString(), by });
        },
      },
      false,
      'own',
    );
  }

  /** Asks the Network Manager for a backup of the network database and waits until it's stored. Gives the copy's name. */
  async function bankBackup(reason) {
    const access = (await hooks.access()) ?? (await withOwn(readAccess).catch(() => null));
    if (!access) throw new Error(`Add ${hooks.app}'s Tavvi.app app key first.`);
    const res = await fetch(`${access.url}/v1/database/backup`, {
      method: 'POST',
      headers: { authorization: `Bearer ${access.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reason }),
      signal: AbortSignal.timeout(10 * 60_000),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d?.file) throw new Error(d?.error || d?.message || `The Network Manager answered HTTP ${res.status} for a backup.`);
    return { file: d.file, size: typeof d.size === 'number' ? d.size : null };
  }

  /** Keeps the settings fresh: fetched every hour, and at once when the server starts refusing the password. */
  function watch() {
    const hourly = setInterval(() => {
      void (async () => {
        if (await hooks.access()) await fetchSettings();
      })().catch((err) => console.warn(`[network database] ${message(err)}`));
    }, 3_600_000);
    const often = setInterval(() => {
      if (!onNetwork() || moving) return;
      void connectTo(address())
        .then((c) => c.end())
        .catch((err) => (refused(err) ? fetchSettings() : undefined))
        .catch((err) => console.warn(`[network database] ${message(err)}`));
    }, 120_000);
    hourly.unref?.();
    often.unref?.();
  }

  /**
   * loadChoice() with patience, for start-up: waits up to `ms` for the app's own database, then lets the app start and
   * keeps trying. Until it answers, address() throws rather than guess which database holds the data.
   */
  async function ready(ms = 20_000) {
    const until = Date.now() + ms;
    for (;;) {
      try {
        await loadChoice();
        return;
      } catch (err) {
        if (Date.now() > until) {
          console.error(`[network database] ${hooks.app}'s own database can't be read, still trying: ${message(err)}`);
          const again = setInterval(
            () =>
              void loadChoice()
                .then(() => clearInterval(again))
                .catch(() => {}),
            3000,
          );
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  return { fetchSettings, connect, loadChoice, ready, address, onNetwork, inUse, status, copy, useNetwork, useOwn, bankBackup, watch };
}
