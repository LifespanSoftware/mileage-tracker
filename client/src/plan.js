// The person's paid plan, as the last sync gave it (null while plans are off for them). The server decides; this says so before
// something is typed in and saved on the device for nothing.

/** Why these can't be added, or null when they can. `has` is how many there are, in the month for journeys. */
export function overPlan(plan, key, has, adding = 1) {
  const limit = plan?.limits?.find((l) => l.key === key);
  if (!limit || limit.max === null || adding <= 0 || has + adding <= limit.max) return null;
  const what = limit.name.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase());
  return `Your plan (${plan.plan}) includes ${limit.max.toLocaleString('en-GB')} ${what}, and you have ${has.toLocaleString('en-GB')}. To add more, change your plan (Settings, Your plan).`;
}

/** The same for journeys, by the month each is dated in: the first month without room says why. */
export function journeysOverPlan(plan, liveTrips, dates) {
  const adding = new Map();
  for (const d of dates) adding.set(d.slice(0, 7), (adding.get(d.slice(0, 7)) || 0) + 1);
  for (const [month, n] of adding) {
    const why = overPlan(plan, 'journeys_month', liveTrips.filter((t) => t.tripDate.startsWith(month)).length, n);
    if (why) return why;
  }
  return null;
}
