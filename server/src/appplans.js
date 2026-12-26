/**
 * Paid plans in an app: the app's side of HUB_INTEGRATION.md, "Paid plans".
 *
 * One file with no dependencies, the same in every app: copy it from clients/app-plans.ts in the knowledge-bank repository and don't
 * change it there (a JavaScript app copies what `npx tsc` makes of it). The app gives it somewhere to keep things and what it can
 * limit; it answers the Network Manager and says whether someone can add one more. Prices, Stripe and cancelling are the
 * Network Manager's: an app never sees them.
 *
 * Until the owner switches plans on in the Network Manager, nobody has a limit.
 */
const text = (v, max) => (typeof v === "string" ? v : "").slice(0, max);
const isoTime = (v) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : new Date(t).toISOString(); };
const most = (a, b) => (a === null || b === null ? null : Math.max(a, b));
export class AppPlans {
    limits;
    store;
    constructor(limits, store) { this.limits = limits; this.store = store; }
    async catalogue() {
        const saved = await this.store.read();
        if (!saved)
            return null;
        try {
            return JSON.parse(saved);
        }
        catch {
            return null;
        }
    }
    /** The hub's Plans group. `path` is what comes after /api/hub, e.g. "/plans/people/abc". Null: not one of its addresses. */
    async hub(method, path, body) {
        const bad = (error) => ({ status: 400, body: { error } });
        const done = { status: 200, body: { ok: true } };
        const parts = path.split("/").filter(Boolean);
        if (parts[0] !== "plans")
            return null;
        const b = (body && typeof body === "object" ? body : {});
        if (parts.length === 1 && method === "GET")
            return { status: 200, body: { state: (await this.catalogue())?.state ?? "off", limits: this.limits } };
        if (method !== "PUT")
            return null;
        const at = isoTime(b.at);
        if (parts.length === 1) {
            if (b.state !== "off" && b.state !== "testing" && b.state !== "on")
                return bad("state is off, testing or on.");
            if (!at)
                return bad("at is a time.");
            const was = await this.catalogue();
            if (was && was.at > at)
                return done; // an older message that came late
            const url = text(b.url, 500);
            const plans = (Array.isArray(b.plans) ? b.plans : []).slice(0, 50).map((p) => ({
                key: text(p?.key, 60), name: text(p?.name, 80), free: p?.free === true,
                limits: Object.fromEntries(Object.entries((p?.limits && typeof p.limits === "object" ? p.limits : {}))
                    .filter(([, n]) => typeof n === "number" && Number.isFinite(n) && n >= 0)),
            })).filter((p) => p.key && p.name);
            if (b.state === "on" && !plans.some((p) => p.free))
                return bad("Plans need a free one before they're switched on.");
            const next = { state: b.state, url: url.startsWith("https://") ? url : "", at, testers: (Array.isArray(b.testers) ? b.testers : []).map(String).slice(0, 500), plans };
            await this.store.write(JSON.stringify(next));
            return done;
        }
        if (parts.length === 3 && parts[1] === "people") {
            let sub = "";
            try {
                sub = decodeURIComponent(parts[2]);
            }
            catch { /* not an address of ours */ }
            if (!sub || sub.length > 200)
                return bad("Whose plan?");
            if (!at)
                return bad("at is a time.");
            if (b.until != null && !isoTime(b.until))
                return bad("until is a time, or null.");
            const was = await this.store.person(sub);
            if (was && was.at > at)
                return done;
            await this.store.savePerson(sub, { plan: text(b.plan, 60) || null, until: isoTime(b.until), at });
            return done;
        }
        return null;
    }
    /** The plan someone is on, or null when nothing is limited for them. */
    async planOf(c, who) {
        if (c.state === "off")
            return null;
        if (c.state === "testing" && !(who.sub && c.testers.includes(who.sub)))
            return null;
        if (c.state === "on" && who.admin)
            return null;
        const free = c.plans.find((p) => p.free) ?? null;
        const has = who.sub ? await this.store.person(who.sub) : null;
        if (!has?.plan || (has.until && Date.parse(has.until) <= Date.now()))
            return free;
        return c.plans.find((p) => p.key === has.plan) ?? free;
    }
    /**
     * What someone's plan includes, or null when nothing is limited for them (plans are off). For something shared, give everyone
     * whose plan counts (a family's owners): the best of theirs is used.
     */
    async standing(who) {
        const c = await this.catalogue();
        if (!c || c.state === "off")
            return null;
        const people = Array.isArray(who) ? who : [who];
        if (!people.length)
            return null;
        const plans = [];
        for (const p of people) {
            const plan = await this.planOf(c, p);
            if (!plan)
                return null; // one of them has no limits, so what they share has none
            plans.push(plan);
        }
        const limits = this.limits.map((l) => ({ ...l, max: plans.map((p) => p.limits[l.key] ?? null).reduce(most) }));
        const best = plans.find((p) => !p.free) ?? plans[0];
        return { plan: best.name, paid: !best.free, url: c.url, testing: c.state === "testing", limits };
    }
    /** For the person's own page: their plan, with how much of each limit they use. Null: show nothing, plans are off for them. */
    async show(who, count) {
        const s = await this.standing(who);
        if (!s)
            return null;
        const limits = [];
        for (const l of s.limits)
            limits.push({ ...l, used: Number(await count(l.key)) });
        return { ...s, limits };
    }
    /**
     * Whether `adding` more of `key` can be added. Null: yes. `count` is only asked for when there's a limit, so an app with plans off
     * does no extra work. What's already there is never touched.
     */
    async refuse(who, key, count, adding = 1) {
        const s = await this.standing(who);
        const l = s?.limits.find((x) => x.key === key);
        if (!s || !l || l.max === null || adding <= 0)
            return null;
        const has = Number(await count());
        if (has + adding <= l.max)
            return null;
        const what = l.name.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase()); // "Bills" is "bills"; "AI names" stays
        return {
            error: `Your plan (${s.plan}) includes ${l.max.toLocaleString("en-GB")} ${what}, and you have ${has.toLocaleString("en-GB")}. To add more, change your plan.`,
            upgrade_url: s.url, limit: key,
        };
    }
}
