import type { Coordinate } from '../model/types';
import type { WalkingRoute } from './walkingRouter';

// Lands Department 3D Pedestrian Network, HKSAR Government, CSDI Portal.
// Tile coordinates are relative to (114,22) in units of 0.00001 degrees.
// Node identity comes from the original XYZ endpoints, never the visual XY.
type Hours = [number, [number, number, number][]] | 0;
type Edge = [number, number, number, number, number, number, number, Hours, ...number[]];
type Point = { x: number; y: number };
type Vertex = Point & { id: number };
interface Link {
  a: Vertex;
  b: Vertex;
  direction: number;
  hours: Hours;
  metres: number;
  forward: number;
  back: number;
  snap: boolean;
}
interface Graph {
  adjacent: Map<number, Link[]>;
  cells: Map<number, Link[]>;
}
const xy = (p: Coordinate) => ({ x: (p.lng - 114) * 1e5, y: (p.lat - 22) * 1e5 });
const geo = (p: Point) => ({ lng: 114 + p.x / 1e5, lat: 22 + p.y / 1e5 });
const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * 1.03, (a.y - b.y) * 1.11);
function add(map: Map<number, Link[]>, key: number, edge: Link) {
  const list = map.get(key);
  if (list) list.push(edge);
  else map.set(key, [edge]);
}

function open(hours: Hours, day: number, clock: number) {
  if (!hours) return true;
  const active = hours[1].some(([mask, start, end]) => {
    if (start <= end) return !!(mask & (1 << day)) && clock >= start && clock <= end;
    return (clock >= start && !!(mask & (1 << day))) || (clock <= end && !!(mask & (1 << (day + 6) % 7)));
  });
  return active === !!hours[0];
}

export function makeGraph(edges: Edge[]): Graph {
  const adjacent = new Map<number, Link[]>(),
    cells = new Map<number, Link[]>();
  for (const [id, start, end, kind, direction, decimetres, rise, access, ...points] of edges) {
    const vertices: Vertex[] = [];
    let length = 0;
    for (let i = 0; i < points.length; i += 2) {
      // Negative IDs are private bend points within a single polyline.
      const node = {
        id: i === 0 ? start : i === points.length - 2 ? end : -(id * 100000 + i),
        x: points[i],
        y: points[i + 1],
      };
      if (i) length += distance(vertices[vertices.length - 1], node);
      vertices.push(node);
    }
    const lift = kind === 10 || kind === 18,
      stair = kind === 12 || kind === 20;
    const metres = Math.hypot(decimetres / 10, rise / 10);
    const seconds = (climb: number) => {
      if (lift) return 24 + Math.abs(climb) / 1.4;
      // Base 4.75 km/h. Costs apply once per original feature, not per vertex.
      const flat = metres / (stair ? 0.85 : 1.32);
      const crossing = kind === 30 ? 14 : kind === 31 ? 3 : kind === 32 ? 2 : 0;
      return flat + crossing + Math.max(0, climb) * (stair ? 1.6 : 2.3);
    };
    for (let i = 1; i < vertices.length; i++) {
      const a = vertices[i - 1],
        b = vertices[i];
      const share = length ? distance(a, b) / length : 1 / (vertices.length - 1);
      const link = {
        a,
        b,
        direction,
        hours: access,
        metres: metres * share,
        forward: seconds(rise / 10) * share,
        back: seconds(-rise / 10) * share,
        snap: !lift && kind < 30 && kind !== 8 && kind !== 16,
      };
      if (direction >= 0) add(adjacent, a.id, link);
      if (direction <= 0) add(adjacent, b.id, link);
      if (link.snap) {
        for (let x = Math.floor(Math.min(a.x, b.x) / 100); x <= Math.floor(Math.max(a.x, b.x) / 100); x++)
          for (let y = Math.floor(Math.min(a.y, b.y) / 100); y <= Math.floor(Math.max(a.y, b.y) / 100); y++)
            add(cells, x * 10000 + y, link);
      }
    }
  }
  return { adjacent, cells };
}

interface Snap {
  point: Point;
  link: Link;
  fraction: number;
  gap: number;
}
function snap(graphs: Graph[], p: Point, allowed: (e: Link) => boolean, nearby?: Snap[]): Snap | undefined {
  let best: Snap | undefined;
  const cx = Math.floor(p.x / 100),
    cy = Math.floor(p.y / 100);
  for (const g of graphs)
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let j = cy - 1; j <= cy + 1; j++)
        for (const link of g.cells.get(i * 10000 + j) || []) {
          if (!allowed(link)) continue;
          const { a, b } = link,
            dx = b.x - a.x,
            dy = b.y - a.y;
          const t = Math.min(
            1,
            Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
          );
          const point = { x: a.x + dx * t, y: a.y + dy * t },
            gap = distance(p, point);
          if (nearby && gap <= 12) nearby.push({ point, link, fraction: t, gap });
          if (gap <= 85 && (!best || gap < best.gap)) best = { point, link, fraction: t, gap };
        }
  return best;
}

type Step = { at: Vertex; time: number; metres: number; rank: number; prev?: Step };
function push(heap: Step[], next: Step) {
  let i = heap.length;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent].rank <= next.rank) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = next;
}
function pop(heap: Step[]) {
  const head = heap[0],
    tail = heap.pop()!;
  if (heap.length) {
    let i = 0;
    while (i * 2 + 1 < heap.length) {
      let j = i * 2 + 1;
      if (j + 1 < heap.length && heap[j + 1].rank < heap[j].rank) j++;
      if (heap[j].rank >= tail.rank) break;
      heap[i] = heap[j];
      i = j;
    }
    heap[i] = tail;
  }
  return head;
}

export function findFootpath(
  graphs: Graph[],
  from: Coordinate & { stationEntrance?: boolean },
  to: Coordinate & { stationEntrance?: boolean },
  atMs: number,
): WalkingRoute | null {
  const date = new Date(atMs + 8 * 3600000);
  const day = (date.getUTCDay() + 6) % 7,
    clock = date.getUTCHours() * 60 + date.getUTCMinutes();
  const allowed = (link: Link) => open(link.hours, day, clock);
  const startOptions: Snap[] = [],
    endOptions: Snap[] = [];
  const s = snap(graphs, xy(from), allowed, from.stationEntrance ? startOptions : undefined),
    t = snap(graphs, xy(to), allowed, to.stationEntrance ? endOptions : undefined);
  if (!s || !t) return null;
  const route = (a: Snap, b: Snap) => between(graphs, from, to, allowed, a, b);
  let walk = route(s, t);
  if (walk && walk.meters <= distance(xy(from), xy(to)) * 1.7 + 50) return walk;
  // A station entrance pin can be equidistant from several landings.
  // Compare only within coordinate rounding tolerance. Never splice the
  // graphs across levels or move a roadside pole onto the opposite pavement.
  for (const [options, nearest] of [
    [startOptions, s],
    [endOptions, t],
  ] as const) {
    const chosen = [nearest.point];
    for (const option of options.sort((a, b) => a.gap - b.gap)) {
      if (option.gap > nearest.gap + 1.5 || chosen.length >= 4) break;
      if (chosen.some((p) => distance(p, option.point) < 2)) continue;
      chosen.push(option.point);
      const path = nearest === s ? route(option, t) : route(s, option);
      if (path && (!walk || path.minutes < walk.minutes)) walk = path;
    }
  }
  return walk;
}

function between(
  graphs: Graph[],
  from: Coordinate,
  to: Coordinate,
  allowed: (e: Link) => boolean,
  s: Snap,
  t: Snap,
): WalkingRoute | null {
  const result = (metres: number, seconds: number, step?: Step): WalkingRoute => {
    const path: Coordinate[] = [];
    for (let ptr = step; ptr; ptr = ptr.prev) path.push(geo(ptr.at));
    // Preserve the verified street leg even if the pin is well inside
    // a block. A long connection to the street is not a mapped footway.
    const startGapMeters = s.gap > 45 ? Math.ceil(s.gap) : 0;
    const endGapMeters = t.gap > 45 ? Math.ceil(t.gap) : 0;
    const gap = s.gap + t.gap;
    return {
      meters: Math.round(metres + gap),
      minutes: (seconds + gap / 1.2) / 60,
      geometry: [from, geo(s.point), ...path.reverse(), geo(t.point), to],
      source: startGapMeters || endGapMeters ? 'estimated' : 'routed',
      ...(startGapMeters && { startGapMeters }),
      ...(endGapMeters && { endGapMeters }),
    };
  };
  const delta = t.fraction - s.fraction;
  if (s.link === t.link && delta * s.link.direction >= 0)
    return result(
      s.link.metres * Math.abs(delta),
      Math.abs(delta) * (delta < 0 ? s.link.back : s.link.forward),
    );
  const heap: Step[] = [],
    seen = new Map<number, number>();
  const visit = (at: Vertex, time: number, metres: number, prev?: Step) => {
    if (time > 3600 || (seen.get(at.id) ?? Infinity) <= time) return;
    seen.set(at.id, time);
    push(heap, { at, time, metres, prev, rank: time + distance(at, t.point) * 0.6 });
  };
  if (s.link.direction <= 0 || s.fraction === 0)
    visit(s.link.a, s.link.back * s.fraction, s.link.metres * s.fraction);
  if (s.link.direction >= 0 || s.fraction === 1)
    visit(s.link.b, s.link.forward * (1 - s.fraction), s.link.metres * (1 - s.fraction));
  let best: WalkingRoute | null = null,
    limit = Infinity;
  while (heap.length && seen.size < 18000) {
    const step = pop(heap),
      id = step.at.id;
    if (step.rank >= limit) break;
    if (step.time !== seen.get(id)) continue;
    const finish = (fraction: number, cost: number) => {
      const time = step.time + fraction * cost;
      if (time < limit) {
        limit = time;
        best = result(step.metres + t.link.metres * fraction, time, step);
      }
    };
    if (id === t.link.a.id && (t.link.direction >= 0 || !t.fraction)) finish(t.fraction, t.link.forward);
    if (id === t.link.b.id && (t.link.direction <= 0 || t.fraction === 1))
      finish(1 - t.fraction, t.link.back);
    for (const g of graphs)
      for (const link of g.adjacent.get(id) || []) {
        if (!allowed(link)) continue;
        const fwd = link.a.id === id;
        visit(
          fwd ? link.b : link.a,
          step.time + (fwd ? link.forward : link.back),
          step.metres + link.metres,
          step,
        );
      }
  }
  return best;
}

// Tiles are versioned public assets. Reuse the browser's cached copy when
// offline, and retry a transient transport/server error once within the same
// deadline. Do not retry missing tiles or send coordinates to a demo service.
async function dataset<T>(url: string, timeout: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const request = () => fetch(url, { signal: controller.signal, cache: 'force-cache' });
    let response = await request().catch(() => null);
    if (!controller.signal.aborted && (!response || response.status >= 500)) response = await request();
    if (!response?.ok || !response.body) throw new Error('Walking data unavailable');
    // Some static servers set Content-Encoding: gzip, in which case fetch
    // already decompressed the payload. Most serve the original gzip bytes.
    const bytes = await response.arrayBuffer();
    const prefix = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
    if (prefix[0] !== 0x1f || prefix[1] !== 0x8b) return new Response(bytes).json();
    const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).json();
  } finally {
    clearTimeout(timer);
  }
}

// Keep a small LRU of decoded neighbourhoods and share concurrent requests.
const cache = new Map<string, Promise<Graph>>();
function tile(key: string) {
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const pending = dataset<{ edges: Edge[] }>('/HK-Transit-AI/data/footpaths/' + key + '.bin?v=20260916', 5500)
    .then(data => makeGraph(data.edges));
  cache.set(key, pending);
  void pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  if (cache.size > 10) cache.delete(cache.keys().next().value!);
  return pending;
}

export async function localFootpath(a: Coordinate, b: Coordinate, atMs: number) {
  if (typeof DecompressionStream === 'undefined') return null;
  const p = xy(a),
    q = xy(b);
  if (distance(p, q) > 2500 || p.x < -23000 || p.x > 46000 || p.y < 13000 || p.y > 57000) return null;
  const padding = Math.min(650, 200 + distance(p, q) * 0.42);
  const requests: Promise<Graph>[] = [];
  for (
    let i = Math.floor((Math.min(p.x, q.x) - padding) / 2500);
    i <= Math.floor((Math.max(p.x, q.x) + padding) / 2500);
    i++
  )
    for (
      let j = Math.floor((Math.min(p.y, q.y) - padding) / 2500);
      j <= Math.floor((Math.max(p.y, q.y) + padding) / 2500);
      j++
    )
      requests.push(tile(i + '_' + j));
  const tiles = await Promise.all(requests.map((request) => request.catch(() => null)));
  const graphs = tiles.filter((t): t is Graph => !!t);
  const walk = findFootpath(graphs, a, b, atMs);
  if (!graphs.length || walk?.source === 'routed') return walk;

  // For a building pin, compare real outdoor walks to doors of the
  // containing building. Never use a nearby door on a different property.
  const buildings = await loadEntrances();
  if (!buildings.length) return walk;
  const starts = !walk || walk.startGapMeters ? entrancesFor(buildings, p, q) : [];
  const ends = !walk || walk.endGapMeters ? entrancesFor(buildings, q, p) : [];
  if (!starts.length && !ends.length) return walk;
  let best: WalkingRoute | undefined;
  for (const start of starts.length ? starts : [p]) {
    for (const end of ends.length ? ends : [q]) {
      const street = findFootpath(graphs, geo(start), geo(end), atMs);
      if (!street || street.source !== 'routed') continue;
      // Avoid substituting an entire indoor estimate for a street journey.
      const inside = distance(p, start) + distance(q, end);
      if (inside > distance(p, q) * 0.9 || !street.meters) continue;
      const buildingMeters = Math.ceil(inside * 1.2);
      const minutes = street.minutes + buildingMeters / 65;
      if ((best && minutes >= best.minutes) || (walk && minutes > walk.minutes * 1.6 + 2)) continue;
      best = {
        ...street,
        buildingMeters,
        minutes,
        meters: street.meters + buildingMeters,
        geometry: [...(start === p ? [] : [a]), ...street.geometry, ...(end === q ? [] : [b])],
      };
    }
  }
  return best || walk;
}

// © OpenStreetMap contributors, ODbL. Loaded once on demand for long gaps.
type Building = [[number, number, number, number], [number, number][], number[][], number];
let entrances: Promise<Building[]> | undefined;
function loadEntrances() {
  if (entrances) return entrances;
  entrances = dataset<{ buildings: Building[] }>('/HK-Transit-AI/data/entrances.bin?v=20261217', 2200)
    .then(data => {
      if (!Array.isArray(data?.buildings)) throw Error('Invalid entrance data');
      return data.buildings;
    }).catch(() => {
    entrances = undefined;
    return [];
  });
  return entrances;
}

function contains(ring: number[], p: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (
      ring[i + 1] > p.y !== ring[j + 1] > p.y &&
      p.x < ring[i] + ((ring[j] - ring[i]) * (p.y - ring[i + 1])) / (ring[j + 1] - ring[i + 1])
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function entrancesFor(buildings: Building[], pin: Point, other: Point) {
  const area = ([[left, bottom, right, top]]: Building) => (right - left) * (top - bottom);
  // Prefer the specific building over an enclosing campus, and exclude courtyards.
  const match = buildings
    .filter(
      ([[left, bottom, right, top], , [outline, ...holes]]) =>
        pin.x >= left &&
        pin.x <= right &&
        pin.y >= bottom &&
        pin.y <= top &&
        contains(outline, pin) &&
        !holes.some((ring) => contains(ring, pin)),
    )
    .sort((a, b) => a[3] - b[3] || area(a) - area(b))[0];
  if (!match) return [];
  const cost = (v: Point) => distance(v, pin) * 1.2 + distance(v, other);
  return match[1]
    .map(([x, y]) => ({ x, y }))
    .filter((v) => distance(v, pin) <= 150)
    .sort((a, b) => cost(a) - cost(b))
    .slice(0, 3);
}
