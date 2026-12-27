import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Pressable, Text } from 'react-native';
import Nearby from '../../app/(tabs)/nearby';

const mockState = {
  locateIfGranted: jest.fn(async () => null),
  locateOnce: jest.fn(async () => null),
  latestSample: { position: { lat: 22.219, lng: 114.213 }, accuracyMeters: 10, timestampMs: Date.now() },
  requestError: null as string | null,
  loading: false,
};
const mockLoad = jest.fn().mockResolvedValue({ hubs: [] });
let mockFocus: () => () => void;
const mockUnsubscribe = jest.fn();
let mockOnChange: () => void;
const mockAppState = { currentState: 'active' };

jest.mock('react-native', () => ({
  Text: 'Text', View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', ActivityIndicator: 'ActivityIndicator',
  StyleSheet: { create: (v: unknown) => v },
  Platform: { OS: 'ios', select: (choices: any) => choices.ios ?? choices.default },
  AppState: {
    get currentState() { return mockAppState.currentState; },
    addEventListener: (_: string, fn: () => void) => { mockOnChange = fn; return { remove: mockUnsubscribe }; },
  },
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => () => void) => { mockFocus = fn; },
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('@/src/stores/locationStore', () => ({
  useLocationStore: () => mockState,
  isUsableLocationSample: jest.requireActual('@/src/journey/realtime/locationQuality').isUsableLocationSample,
}));
jest.mock('@/src/journey/index/loader', () => ({ loadTransitNetwork: () => mockLoad() }));
jest.mock('@/src/components/NearbyStopCard', () => ({ NearbyStopCard: () => null }));

describe('Nearby', () => {
  it('does not tie automatic refresh to a permission prompt, background time or an inactive tab', async () => {
    jest.useFakeTimers();
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      mockLoad.mockRejectedValueOnce(new Error('offline'));
      await act(async () => { renderer = TestRenderer.create(<Nearby />); });
      const texts = () => renderer.root.findAllByType(Text).map(t => t.props.children);
      expect(texts()).toContain('Could not load nearby stops.');
      await act(async () => { renderer.root.findAllByType(Pressable)[1].props.onPress(); });
      expect(texts()).toContain('nearby.noStops');
      let blur!: () => void;
      act(() => { blur = mockFocus(); });
      expect(mockState.locateIfGranted).toHaveBeenCalledTimes(1);
      act(() => { jest.advanceTimersByTime(30_000); });
      expect(mockState.locateIfGranted).toHaveBeenCalledTimes(2);
      mockAppState.currentState = 'background';
      act(() => { mockOnChange(); jest.advanceTimersByTime(90_000); });
      expect(mockState.locateIfGranted).toHaveBeenCalledTimes(2);
      mockAppState.currentState = 'active';
      act(() => mockOnChange());
      expect(mockState.locateIfGranted).toHaveBeenCalledTimes(3);
      expect(texts()).toContain('location.errors.inaccurate');
      expect(mockState.locateOnce).not.toHaveBeenCalled();
      act(() => { renderer.root.findByType(Pressable).props.onPress(); });
      expect(mockState.locateOnce).toHaveBeenCalledTimes(1);
      act(() => { blur(); jest.advanceTimersByTime(60_000); });
      expect(mockState.locateIfGranted).toHaveBeenCalledTimes(3);
      expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      act(() => renderer?.unmount());
      jest.useRealTimers();
    }
  });
});
