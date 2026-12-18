import type { StopHub } from '../graph/stopMerger';

// Common variations in Hong Kong place names. Bus stops also supply their own simplified names.
const variants: Record<string, string> = {
  环:'環', 湾:'灣', 龙:'龍', 东:'東', 门:'門', 车:'車', 铁:'鐵', 线:'線', 綫:'線', 华:'華', 观:'觀',
  蓝:'藍', 围:'圍', 罗:'羅', 马:'馬', 场:'場', 长:'長', 乡:'鄉', 头:'頭', 园:'園',
  广:'廣', 云:'雲', 经:'經', 风:'風', 黄:'黃', 学:'學', 医:'醫', 体:'體', 鱼:'魚', 茘:'荔',
  岭:'嶺', 机:'機', 台:'臺', 后:'後', 厦:'廈', 贡:'貢', 发:'發', 爱:'愛', 乐:'樂',
  达:'達', 将:'將', 滩:'灘', 码:'碼', 汇:'匯', 厉:'厲', 钟:'鐘', 钻:'鑽', 营:'營', 铜:'銅',
  丰:'豐', 恒:'恆', 岛:'島', 圣:'聖', 济:'濟', 艺:'藝', 装:'裝', 宝:'寶', 鸭:'鴨', 侧:'側',
};
const aliases: Record<string, string> = {
  polyu: '香港理工大學', 理大: '香港理工大學', hku: '香港大學', 港大: '香港大學',
  cuhk: '香港中文大學', 中大: '香港中文大學', hkust: '香港科技大學', 科大: '香港科技大學',
  cityu: '香港城市大學', 城大: '香港城市大學', hkbu: '香港浸會大學', 浸大: '香港浸會大學',
  tst: '尖沙咀', mk: '旺角', cwb: '銅鑼灣', tsteast: '尖東',
};

export function normalizeSearch(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9一-鿿]/g, '')
    .replace(/[一-鿿]/g, c => variants[c] || c);
}

const nameCache = new WeakMap<StopHub, string[]>();

export function placeTerms(hub: StopHub): string[] {
  const cached = nameCache.get(hub);
  if (cached) return cached;
  const terms = [...new Set([hub.name_tc, hub.name_sc, hub.name_en].map(normalizeSearch).filter(Boolean))];
  nameCache.set(hub, terms);
  return terms;
}

export function searchPlaces<T extends StopHub>(places: T[], value: string, limit = 8): T[] {
  const input = normalizeSearch(value);
  const query = aliases[input] || input;
  if (!query) return [];
  const stationName = query.replace(/^(港鐵|mtr)/, '').replace(/(站|station)$/, '');
  const hits: { place: T; score: number; length: number }[] = [];
  for (const place of places) {
    if (!place.lat || !place.lng) continue;
    const railway = place.members.some(m => m.provider === 'MTR');
    let score = Infinity;
    let length = Infinity;
    for (const term of placeTerms(place)) {
      const rank = railway && term === stationName ? 0
        : term === query ? 1
        : term.startsWith(query) ? 2
        : term.includes(query) ? 3 : Infinity;
      if (rank < score || (rank === score && term.length < length)) {
        score = rank;
        length = term.length;
      }
    }
    if (Number.isFinite(score)) hits.push({ place, score, length });
  }
  return hits.sort((a,b) => a.score - b.score || a.length - b.length ||
    a.place.members.length - b.place.members.length).slice(0,limit).map(hit => hit.place);
}
