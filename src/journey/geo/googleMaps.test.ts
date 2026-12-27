import { googleMapsUrl, copiedHongKongPoint } from './googleMaps';
const a = { lat: 22.28215, lng: 114.15768 },
  b = { lat: 22.30448, lng: 114.18008 };
describe('Google Maps handoff', () => {
  it('opens a Hong Kong search with user input as data, never a redirect', () => {
    const query = 'K11 MUSEA & 餐廳?origin=23,115';
    const link = new URL(googleMapsUrl({ action: 'search', query })!);
    expect(link.hostname).toBe('www.google.com');
    expect(link.pathname).toBe('/maps/search/');
    expect(link.searchParams.get('query')).toBe(query + ', Hong Kong');
    expect(link.searchParams.has('origin')).toBe(false);
  });
  it('defers the GPS fix to Maps when walking to a stop', () => {
    const url = new URL(
      googleMapsUrl({ action: 'walk', origin: { ...a, currentLocation: true }, destination: b })!
    );
    expect(url.searchParams.get('destination')).toBe('22.30448,114.18008');
    expect(url.searchParams.get('travelmode')).toBe('walking');
    expect(url.searchParams.get('dir_action')).toBe('navigate');
    expect(url.searchParams.has('origin')).toBe(false);
    expect(url.href).not.toContain('114.15768');
  });
  it('keeps an explicitly selected start for comparison, without claiming a bus or a time', () => {
    const url = new URL(googleMapsUrl({ action: 'transit', origin: a, destination: b })!);
    expect(url.searchParams.get('origin')).toBe('22.28215,114.15768');
    expect(url.searchParams.get('travelmode')).toBe('transit');
    expect(url.searchParams.has('dir_action')).toBe(false);
    expect(new URL(googleMapsUrl({ action: 'transit', destination: b })!).searchParams.has('origin')).toBe(
      false
    );
    expect(googleMapsUrl({ action: 'walk', destination: { ...a, currentLocation: true } })).toBeNull();
    expect(googleMapsUrl({ action: 'walk', destination: { ...b, lng: NaN } })).toBeNull();
  });
  it('can bring a copied coordinate pair back to the local planner', () => {
    expect(copiedHongKongPoint('22.28215， 114.15768')).toEqual(a);
    expect(copiedHongKongPoint('114.15768,22.28215')).toBeNull();
    expect(copiedHongKongPoint('116')).toBeNull();
    expect(copiedHongKongPoint('https://maps.app.goo.gl/abcd')).toBeNull();
  });
});
