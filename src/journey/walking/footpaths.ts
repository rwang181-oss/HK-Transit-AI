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
function snap(graphs: Graph[], p: Point, allowed: (e: Link) => boolean): Snap | undefined {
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
  from: Coordinate,
  to: Coordinate,
  atMs: number,
): WalkingRoute | null {
  const date = new Date(atMs + 8 * 3600000);
  const day = (date.getUTCDay() + 6) % 7,
    clock = date.getUTCHours() * 60 + date.getUTCMinutes();
  const allowed = (link: Link) => open(link.hours, day, clock);
  const s = snap(graphs, xy(from), allowed),
    t = snap(graphs, xy(to), allowed);
  if (!s || !t) return null;
  const result = (metres: number, seconds: number, step?: Step): WalkingRoute => {
    const path: Coordinate[] = [];
    for (let ptr = step; ptr; ptr = ptr.prev) path.push(geo(ptr.at));
    const gap = s.gap + t.gap;
    return {
      meters: Math.round(metres + gap),
      minutes: (seconds + gap / 1.2) / 60,
      geometry: [from, geo(s.point), ...path.reverse(), geo(t.point), to],
      source: Math.max(s.gap, t.gap) > 45 ? 'estimated' : 'routed',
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

// Keep a small LRU of decoded neighbourhoods and share concurrent requests.
const cache = new Map<string, Promise<Graph>>();
function tile(key: string) {
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const pending = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const response = await fetch('/HK-Transit-AI/data/footpaths/' + key + '.bin?v=20260916', {
        signal: controller.signal,
      });
      if (!response.ok || !response.body) throw new Error('Footpath tile unavailable');
      const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
      const data = (await new Response(stream).json()) as { edges: Edge[] };
      return makeGraph(data.edges);
    } finally {
      clearTimeout(timer);
    }
  })();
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
  return findFootpath(
    tiles.filter((t): t is Graph => !!t),
    a,
    b,
    atMs,
  );
}
