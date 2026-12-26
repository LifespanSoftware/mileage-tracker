import { useStore } from './store.js';
import { today } from './util.js';

/** Settings: the person's plan and how much of it they use. Nothing shows while paid plans are off for them. */
export function PlanPanel() {
  const { meta, liveTrips, liveVehicles } = useStore();
  const plan = meta.plan;
  if (!plan) return null;
  const month = today().slice(0, 7);
  const used = { journeys_month: liveTrips.filter((t) => t.tripDate.startsWith(month)).length, vehicles: liveVehicles.length };
  const names = { journeys_month: 'Journeys this month' };
  return (
    <section className="panel">
      <h2 className="panel-title">Your plan: {plan.plan}{plan.testing ? ' (testing)' : ''}</h2>
      <ul className="small">
        {plan.limits.map((l) => (
          <li key={l.key}>{names[l.key] || l.name}: {l.max === null ? `${used[l.key] ?? 0}, no limit` : `${used[l.key] ?? 0} of ${l.max}`}</li>
        ))}
      </ul>
      {plan.paid && <p className="muted small">Deleting your account here doesn't cancel this plan: do that at Tavvi.app, under Plans and billing.</p>}
      {plan.url && <a className="btn btn-quiet" href={plan.url} target="_blank" rel="noopener">See or change your plan</a>}
    </section>
  );
}
