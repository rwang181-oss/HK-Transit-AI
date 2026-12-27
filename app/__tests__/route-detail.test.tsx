import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockScroll = jest.fn();
const mockLoad = jest.fn();
const mockFetch = jest.fn();
const mockSaveRoute = jest.fn();
const mockSaveStop = jest.fn();
const mockParams = { provider: 'CTB', route: '8P', bound: 'I', stopId: 'loop', stopSeq: '3' };

jest.mock('react-native', () => {
  const ReactModule = jest.requireActual('react');
  const host = (name: string) => ReactModule.forwardRef((props: any, ref: any) =>
    ReactModule.createElement(name, { ...props, ref }, props.children));
  const ScrollView = ReactModule.forwardRef((props: any, ref: any) => {
    ReactModule.useImperativeHandle(ref, () => ({ scrollTo: mockScroll }));
    return ReactModule.createElement('ScrollView', props, props.children);
  });
  return {
    Pressable: host('Pressable'), ScrollView, Text: host('Text'), View: host('View'),
    AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
    StyleSheet: { create: (styles: any) => styles },
  };
});
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
jest.mock('@/src/journey/providers', () => ({ getProvider: jest.fn() }));
jest.mock('@/src/journey/index/loader', () => ({ loadTransitNetwork: () => mockLoad() }));
jest.mock('@/src/journey/realtime/stopArrivals', () => ({
  supportsArrivals: () => true,
  fetchStopArrivals: (query: unknown) => mockFetch(query),
}));
jest.mock('@/src/stores/favoriteStore', () => ({
  useFavoriteStore: () => ({
    addRoute: mockSaveRoute, addStop: mockSaveStop, isRouteFavorited: () => false, isStopFavorited: () => false,
  }),
}));

import { Pressable, View, AppState } from 'react-native';
import { NearbyStopCard } from '@/src/components/NearbyStopCard';
import RouteDetailScreen from '../route-detail';

function renderedText(node: TestRenderer.ReactTestRendererJSON | TestRenderer.ReactTestRendererJSON[] | string | null): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(renderedText).join('');
  return node ? (node.children ?? []).map(renderedText).join('') : '';
}

describe('shared route detail', () => {
  let view: TestRenderer.ReactTestRenderer;
  const buttons = () => view.root.findAllByType(Pressable);
  const stops = () => buttons().filter(node => node.props.accessibilityState?.expanded != null);
  const text = () => renderedText(view.toJSON());
  const links = () => view.root.findAllByType(View).filter(node => node.props.accessibilityRole === 'link');
  const expectWalkingLink = (destination: string) => {
    expect(links()).toHaveLength(1);
    const url = new URL(links()[0].props.href);
    expect(url.hostname).toBe('www.google.com');
    expect(url.searchParams.get('destination')).toBe(destination);
    expect(url.searchParams.get('travelmode')).toBe('walking');
    expect(url.searchParams.has('origin')).toBe(false);
  };
  const open = async () => {
    await act(async () => { view = TestRenderer.create(<RouteDetailScreen />); });
  };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockParams.stopId = 'loop';
    mockParams.stopSeq = '3';
    const hubs = ['loop','second','terminus','other'].map((id, i) => ({
      id, name_en: id, name_tc: id, members: [{ provider: 'CTB', stopId: id }], services: [],
      lat: [22.31, 22.32, 22.33, 22.34][i], lng: 114.18,
    }));
    mockLoad.mockResolvedValue({
      hubById: new Map(hubs.map(h => [h.id,h])),
      routes: {
        'CTB:8P:I': { provider:'CTB', route:'8P', bound:'I', routeKey:'CTB:8P:I', hubs:['loop','second','loop','terminus'] },
        'CTB:8P:O': { provider:'CTB', route:'8P', bound:'O', routeKey:'CTB:8P:O', hubs:['terminus','other','second','loop'] },
      },
    });
    mockFetch.mockReset().mockImplementation(async () => [{ eta: new Date(Date.now()+120_000).toISOString() }]);
  });
  afterEach(() => {
    act(() => view?.unmount());
    jest.useRealTimers();
  });
  it('expands and scrolls to the saved visit, saves that route and stop with full context', async () => {
    await open();
    expect(mockFetch).toHaveBeenCalledWith(expect.objectContaining({ stopId: 'loop', stopSeq: 3, bound: 'I' }));
    expect(stops().map(s => s.props.accessibilityState.expanded)).toEqual([false,false,true,false]);
    expect(text()).toContain('eta.nextBus');
    const cards = view.root.findAllByType(View).filter(node => node.props.onLayout);
    act(() => cards[2].props.onLayout({ nativeEvent: { layout: { y: 180 } } }));
    expect(mockScroll).toHaveBeenCalledWith({ y: 180, animated: true });
    const saves = buttons().filter(node => node.props.accessibilityState?.selected != null);
    act(() => { saves[0].props.onPress(); saves[1].props.onPress(); });
    for (const save of [mockSaveRoute, mockSaveStop]) {
      expect(save).toHaveBeenCalledWith(expect.objectContaining({
        provider:'CTB', route:'8P', bound:'I', stopId:'loop', stopSeq:3,
      }));
    }
  });
  it('links to the expanded stop in Google Maps, including the terminus, until collapsed', async () => {
    await open();
    expectWalkingLink('22.31,114.18');
    await act(async () => { stops()[1].props.onPress(); });
    expectWalkingLink('22.32,114.18');
    act(() => stops()[3].props.onPress());
    expectWalkingLink('22.33,114.18');
    act(() => stops()[3].props.onPress());
    expect(links()).toHaveLength(0);
  });
  it('links to the nearby stop even if no departures are available', async () => {
    const index = await mockLoad();
    const hub = index.hubById.get('other');
    act(() => { view = TestRenderer.create(<NearbyStopCard index={index} hub={hub} distance={120} />); });
    expectWalkingLink('22.34,114.18');
    expect(text()).toContain('120 m');
  });
  it('polls only the newly expanded stop and cancels on collapse or reverse even for equal-length directions', async () => {
    await open();
    await act(async () => { stops()[1].props.onPress(); });
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(mockFetch.mock.calls.map(([q]) => q.stopId)).toEqual(['loop','second','second']);
    act(() => stops()[1].props.onPress());
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    await act(async () => { stops()[1].props.onPress(); });
    await act(async () => { buttons()[0].props.onPress(); });
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(mockFetch).toHaveBeenCalledTimes(4);
    await act(async () => { stops()[1].props.onPress(); });
    expect(mockFetch).toHaveBeenLastCalledWith(expect.objectContaining({ stopId:'other', bound:'O', stopSeq:2 }));
  });
  it('manual refresh uses the currently selected visit', async () => {
    await open();
    await act(async () => { stops()[1].props.onPress(); });
    const refresh = buttons().find(b=>b.props.accessibilityLabel==='Refresh departures');
    await act(async () => { await refresh!.props.onPress(); });
    expect(mockFetch.mock.calls.map(([q]) => q.stopId)).toEqual(['loop','second','second']);
    expect(text()).toContain('Checked');
  });
  it('clears old departures on error and retries successfully', async () => {
    await open();
    mockFetch.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(text()).toContain('eta.loadError');
    expect(text()).not.toContain('eta.nextBus');
    const retry = buttons().find(button => button.props.accessibilityLabel === 'common.retry');
    expect(retry).toBeDefined();
    await act(async () => { await retry!.props.onPress(); });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(text()).toContain('eta.nextBus');
    expect(text()).not.toContain('eta.loadError');
  });
  it('removes a departed vehicle before the next network refresh', async () => {
    mockFetch.mockResolvedValueOnce([{eta:new Date(Date.now() + 5000).toISOString()}]);
    await open();
    expect(text()).toContain('eta.arriving');
    await act(async () => { jest.advanceTimersByTime(6000); });
    expect(text()).not.toContain('eta.arriving');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
  it('does not silently substitute the first stop for an invalid saved stop', async () => {
    mockParams.stopId = 'removed';
    await open();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(text()).toContain('Choose a stop');
  });
  it('pauses on background and refreshes immediately on resume', async () => {
    await open();
    const state = AppState as any;
    const change = (next: string) => {
      state.currentState = next;
      state.addEventListener.mock.calls.forEach(([, fn]: [string, () => void]) => fn());
    };
    await act(async () => { change('background'); jest.advanceTimersByTime(90_000); });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await act(async () => { change('active'); });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
