// The network database (knowledge-bank NETWORK_DATABASE.md): Mileage Tracker's own PostgreSQL database on the Tavvi.app
// network's server. networkdbcore.js does the work and is the same in every app; this file says where Mileage Tracker
// keeps things. Until an admin presses "Use the network database", nothing here changes which database is used.
import { migrate, useDatabase } from './db.js';
import { decrypt, encrypt } from './settings.js';
import { appKey, apiUrl } from './tavviapi.js';
import { queueEvent } from './outbox.js';
import { audit } from './audit.js';
import { createNetworkDb } from './networkdbcore.js';

const own = () => (process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : null);

export const netdb = createNetworkDb({
  app: 'Mileage Tracker',
  stateTable: 'network_database',
  own,
  access: () => (appKey() ? { url: apiUrl(), key: appKey() } : null),
  seal: encrypt,
  open: decrypt,
  migrate: (to) => migrate(to),
  async backup(by) {
    const { runBackup } = await import('./backup.js');
    const results = await runBackup({ createdBy: `${by} (before a copy)`, prune: false });
    const good = results.find((r) => r.status === 'ok');
    if (!good) throw new Error(`The backup before the copy failed, so nothing was copied: ${results.map((r) => r.error).join('; ')}`);
    return good.filename;
  },
  async report(type, data, by) {
    await queueEvent(type, data);
    const action = data.switch ? 'netdb.switch_failed' : type === 'data.copied' ? 'netdb.copied' : 'netdb.copy_failed';
    await audit({ username: by }, action, { detail: data });
  },
  async moved(to, action, data, by) {
    await to.query('INSERT INTO audit_log (actor, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5)', [by, action, '', JSON.stringify(data), '']);
    await to.query("INSERT INTO hub_outbox (type, data) VALUES ('data.copied', $1)", [JSON.stringify({ ...data, switch: action === 'netdb.switched' ? 'network' : 'own' })]);
    // Back on its own database, versions from before the network database can read it again.
    if (action === 'netdb.switched_back') await to.query("UPDATE meta SET value='1' WHERE key='database_format'");
  },
});

/** Finds out which database is in use and points the app at it. Throws while the app's own database can't be read. */
export async function chooseDatabase() {
  await netdb.loadChoice();
  useDatabase(netdb.address(), { network: netdb.onNetwork() });
}
