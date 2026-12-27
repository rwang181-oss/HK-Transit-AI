import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  Redirect: jest.fn(() => null),
  useLocalSearchParams: () => mockParams,
}));
import { Redirect } from 'expo-router';
import LegacyKmbEta from '../eta/[routeId]';
import LegacyJourneyEta from '../journey/stop-eta';

describe('old ETA links', () => {
  it.each([
    [LegacyKmbEta, { routeId: '1A', bound: 'I', stopId: 'KMB-42', serviceType: '2' },
      '/route-detail?provider=KMB&route=1A&bound=I&stopId=KMB-42&variant=serviceType%3D2'],
    [LegacyJourneyEta, { provider: 'GMB', route: '1~2006408-O', bound: 'O', stopId: '674', stopSeq: '5' },
      '/route-detail?provider=GMB&route=1%7E2006408-O&bound=O&stopId=674&stopSeq=5'],
  ] as const)('redirects to the correct shared route, direction and visit', (Screen, params, expected) => {
    Object.assign(mockParams, params);
    let view!: TestRenderer.ReactTestRenderer;
    act(() => { view = TestRenderer.create(<Screen />); });
    expect(view.root.findByType(Redirect).props.href).toBe(expected);
    act(() => view.unmount());
  });
});
