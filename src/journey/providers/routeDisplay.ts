import type { ProviderId } from './types';

const lineNames: Record<string, [string, string]> = {
  AEL: ['Airport Express', '機場快綫'], DRL: ['Disneyland Resort Line', '迪士尼綫'],
  EAL: ['East Rail Line', '東鐵綫'], ISL: ['Island Line', '港島綫'],
  KTL: ['Kwun Tong Line', '觀塘綫'], TML: ['Tuen Ma Line', '屯馬綫'],
  TCL: ['Tung Chung Line', '東涌綫'], TKL: ['Tseung Kwan O Line', '將軍澳綫'],
  TWL: ['Tsuen Wan Line', '荃灣綫'], SIL: ['South Island Line', '南港島綫'],
};

export function railLineName(route: string, english: boolean): string {
  return lineNames[route]?.[english ? 0 : 1] || route;
}

/** Hide provider-internal variation/direction suffixes from passenger-facing copy. */
export function formatPublicRouteCode(provider: ProviderId | string, route: string): string {
  const value = String(route || '').trim();
  if (provider === 'MTR') return value.split('~')[0];
  if (provider !== 'GMB') return value;
  const withoutInternalId = value.split('~')[0];
  return withoutInternalId.replace(/-(?:O|I)$/i, '');
}
