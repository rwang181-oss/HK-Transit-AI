import type { IndexedJourneyOption } from './types';

// Offer a small number of distinct boarding choices before the long list.
// These are fully refined journeys. The fastest/direct filters and each
// option's displayed duration are independent of this presentation order.
export function minibusSuggestions(options: IndexedJourneyOption[]) {
  const groups = new Map<string, IndexedJourneyOption[]>();
  const fastest = Math.min(...options.map((o) => o.totalMinutes));
  const direct = options.filter((o) => o.itinerary.isDirect);
  for (const option of options) {
    if (
      option.boardProvider !== 'GMB' ||
      !option.itinerary.transfers ||
      option.totalMinutes > fastest + 30 ||
      !option.catchable
    )
      continue;
    const rides = option.itinerary.legs.filter((l) => l.kind === 'ride');
    const [a, b] = rides;
    if (!b || option.walkingMinutes > 30) continue;
    if (
      direct.some(
        (o) =>
          o.boardRoute === a.route &&
          o.boardProvider === 'GMB' &&
          o.totalMinutes <= option.totalMinutes &&
          o.walkingMeters <= option.walkingMeters + 100,
      )
    )
      continue;
    const train = b.provider === 'MTR';
    if (!train && rides.length > 2) continue;
    const key = (train ? 'rail:' : b.provider === 'GMB' ? 'mini:' : 'bus:') + b.fromHubId;
    const list = groups.get(key) || [];
    if (list.length < 3) list.push(option);
    groups.set(key, list);
  }

  const rail = [],
    bus = [],
    minibus = [];
  for (const group of groups.values()) {
    const rides = group[0].itinerary.legs.filter((l) => l.kind === 'ride');
    group.sort((a, b) => a.totalMinutes - b.totalMinutes);
    const hub = rides[1].fromHubId;
    const summary = { hub, options: group };
    if (rides[1].provider === 'MTR') rail.push(summary);
    else if (rides[1].provider === 'GMB') minibus.push(summary);
    else bus.push(summary);
  }
  // Keep both the closest pick-up and the quickest connection. At a
  // shared roadside stop, show the other buses in the same group.
  const quickest = rail.slice().sort((a, b) => a.options[0].totalMinutes - b.options[0].totalMinutes)[0];
  const nearest = rail
    .slice()
    .sort(
      (a, b) =>
        a.options[0].walkToStationMeters - b.options[0].walkToStationMeters ||
        a.options[0].totalMinutes - b.options[0].totalMinutes,
    )[0];
  const shared = bus.sort(
    (a, b) => b.options.length - a.options.length || a.options[0].totalMinutes - b.options[0].totalMinutes,
  )[0];
  const green = minibus.sort((a, b) => a.options[0].totalMinutes - b.options[0].totalMinutes)[0];
  return Array.from(new Set([quickest, nearest, shared, green].filter(Boolean)));
}
