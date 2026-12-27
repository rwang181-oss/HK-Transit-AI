import { formatMinutesLeft, formatDistance } from '../formatters';

describe('formatMinutesLeft', () => {
  it('returns minutes difference from now', () => {
    const future = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    // Allow ±1 minute due to test execution timing
    const minutes = formatMinutesLeft(future);
    expect(minutes).toBeGreaterThanOrEqual(4);
    expect(minutes).toBeLessThanOrEqual(5);
  });

  it('does not show expired or invalid timestamps as arriving', () => {
    const past = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(formatMinutesLeft(past)).toBeNull();
    expect(formatMinutesLeft('')).toBeNull();
    expect(formatMinutesLeft('invalid')).toBeNull();
  });

  it('returns 0 for timestamps within 60 seconds', () => {
    const soon = new Date(Date.now() + 30 * 1000).toISOString();
    expect(formatMinutesLeft(soon)).toBe(0);
  });
});

describe('formatDistance', () => {
  it('formats meters under 1000', () => {
    expect(formatDistance(120)).toBe('120 m');
  });

  it('formats kilometers with one decimal', () => {
    expect(formatDistance(1200)).toBe('1.2 km');
  });

  it('formats exactly 1000m as km', () => {
    expect(formatDistance(1000)).toBe('1.0 km');
  });

  it('handles 0 distance', () => {
    expect(formatDistance(0)).toBe('0 m');
  });
});
