// Optional offline calibration from HK Bus ETA's experimental stop intervals.
// Source, attribution and snapshot format in docs/DATA_REFRESH.md.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildJourneyIndex, loadProjectTopologies } = require('./build-journey-index.cjs');

const periods = [
  ['1-08', '3-08'],
  ['2-11', '3-12', '4-14'],
  ['4-18', '5-17'],
  ['6-09', '6-10', '6-11'],
  ['6-14', '0-11', '0-15'],
  ['3-22', '5-21', '0-21'],
];
const out = path.join(__dirname, '../src/data/bus_intervals.json');
const cache = process.argv[2];
const base = 'https://timeinterval.hkbuseta.com/';
const limit = (value, min, max) => Math.min(max, Math.max(min, value));
function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid] + values[mid - 1]) / 2;
}
async function snapshot(key) {
  const url = key === 'averages' ? 'times/all.json' : 'times_hourly/' + key.replace('-', '/') + '/all.json';
  if (cache) return JSON.parse(fs.readFileSync(path.join(cache, key + '.json')));
  const response = await fetch(base + url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error('Could not load ' + url);
  return response.json();
}
async function main() {
  const average = await snapshot('averages');
  const samples = [];
  for (const group of periods) {
    const rows = [];
    for (const key of group) rows.push(await snapshot(key));
    samples.push(rows);
  }
  const index = buildJourneyIndex(loadProjectTopologies());
  const hubs = new Map(index.hubs.map((h) => [h.id, h]));
  const intervals = {};
  for (const [key, route] of Object.entries(index.routes)) {
    if (!['KMB', 'CTB', 'GMB'].includes(route.provider)) continue;
    const stops = route.hubs.map(
      (hub, i) =>
        route.stopOverrides?.[i] || hubs.get(hub).members.find((m) => m.provider === route.provider).stopId,
    );
    const fingerprint = createHash('sha256').update(stops.join(',')).digest('hex').slice(0, 16);
    const factors = samples.map(() => []);
    const times = [];
    for (let i = 1; i < stops.length; i++) {
      const read = (data) => data[stops[i - 1]]?.[stops[i]];
      const typical = read(average);
      if (!(typical >= 10 && typical <= 3600) || stops[i - 1] === stops[i]) {
        times.push(0);
        continue;
      }
      times.push(Math.round(typical));
      samples.forEach((group, n) => {
        const values = group.map(read).filter((v) => v >= 10 && v <= 3600);
        if (values.length >= 2) factors[n].push([median(values), typical]);
      });
    }
    if (times.filter(Boolean).length < times.length * 0.6) continue;
    // Weight by duration so a 15 minute stretch matters more than a
    // 30 second stop. Ignore sparse periods and bound noisy observations.
    const percent = factors.map((pairs) => {
      if (pairs.length < Math.ceil(times.length * 0.5)) return 100;
      const observed = pairs.reduce((sum, [value, base]) => sum + limit(value, base * 0.6, base * 1.6), 0);
      const typical = pairs.reduce((sum, [, base]) => sum + base, 0);
      return Math.round(100 * limit(observed / typical, 0.8, 1.25));
    });
    intervals[key] = [fingerprint, times, percent];
  }
  if (Object.keys(intervals).length < 2500) throw Error('Incomplete stop interval data');
  fs.writeFileSync(out, JSON.stringify(intervals) + '\n');
  console.log(Object.keys(intervals).length, 'matched services');
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
