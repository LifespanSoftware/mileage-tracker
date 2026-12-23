// The Network Manager, for tests: signed calls to the app's /api/hub, which is where admins do the shared admin work
// (errors, activity, approvals, messages, announcements, updates, the checklist and switches).
import crypto from 'node:crypto';

export function networkManager(base, key) {
  /** A signed call, as the owner. */
  const hub = async (method, path, payload) => {
    const body = payload === undefined || method === 'GET' ? '' : JSON.stringify(payload);
    const at = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', key).update(`${at}.${method}./api/hub${path}.${body}`).digest('hex');
    const r = await fetch(`${base}/api/hub${path}`, {
      method, body: body || undefined,
      headers: { 'x-hub-version': '1', 'x-hub-actor': '{"sub":"owner","name":"Owner"}', 'x-tavvi-signature': `t=${at},v1=${v1}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    });
    return { s: r.status, j: await r.json() };
  };
  return {
    hub,
    activity: async () => (await hub('GET', '/audit?limit=100')).j.items,
    errors: async (status = 'open') => (await hub('GET', `/errors?status=${status}`)).j.items,
    checklist: async () => (await hub('GET', '/checklist')).j.items,
    mark: (id, result, note) => hub('POST', `/checklist/${id}/mark`, { result, note }),
    messages: async () => (await hub('GET', '/messages')).j.items,
    approve: (id) => hub('POST', `/approvals/${id}/approve`, {}),
    refuse: (id) => hub('POST', `/approvals/${id}/refuse`, {}),
  };
}
