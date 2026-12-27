import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockRouter = { push: jest.fn() };
const mockState = {
  favoriteRoutes: [{
    provider: 'KMB',
    route: '1A',
    bound: 'O',
    routeVariant: 'serviceType=2',
    stopId: 'KMB-42',
    dest_en: 'Wan Chai',
    dest_tc: '灣仔',
    stopNameEn: 'Central',
    stopNameTc: '中環',
    serviceType: 2,
  }],
  favoriteStops: [
    { stopId: 'first', name_en: 'Old stop', name_tc: '舊站' },
    { provider: 'GMB', route:'1~2006408-I', bound:'I', stopId:'b', stopSeq:6, name_en:'Second', name_tc:'乙' },
  ],
};

jest.mock('react-native', () => {
  const ReactModule = jest.requireActual('react');
  const host = (name: string) => ReactModule.forwardRef((props: any, ref: any) =>
    ReactModule.createElement(name, { ...props, ref }, props.children));
  return {
    Pressable: host('Pressable'), ScrollView: host('ScrollView'), Text: host('Text'), View: host('View'),
    Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
    StyleSheet: { create: (styles: any) => styles },
  };
});

jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
jest.mock('@/src/stores/favoriteStore', () => ({ useFavoriteStore: (selector: (state: typeof mockState) => unknown) => selector(mockState) }));
const mockServices = jest.fn((_props: unknown) => null);
jest.mock('@/src/components/StopServices', () => ({
  ArrivalTimes: () => null,
  StopServices: (props: unknown) => mockServices(props),
}));
jest.mock('@/src/journey/index/loader', () => ({
  loadTransitNetwork: async () => ({
    hubs: [{ id:'a', members:[{provider:'KMB',stopId:'first'}], services:[{routeKey:'KMB:42:O',seq:0}] }],
    routes: { 'KMB:42:O': { provider:'KMB', route:'42', bound:'O', hubs:['a','b'] } },
    hubById: new Map([['b',{name_en:'Destination',name_tc:'終點'}]]),
  }),
}));

import { Pressable } from 'react-native';
import FavoritesScreen from '../../app/(tabs)/favorites';

describe('FavoritesScreen', () => {
  let view: TestRenderer.ReactTestRenderer;
  beforeEach(() => {
    jest.clearAllMocks();
    act(() => { view = TestRenderer.create(<FavoritesScreen />); });
  });
  afterEach(() => act(() => view.unmount()));
  it('preserves a migrated KMB service type when opening shared route detail', () => {
    act(() => { view.root.findAllByType(Pressable)[0].props.onPress(); });
    expect(mockRouter.push).toHaveBeenCalledWith(
      '/route-detail?provider=KMB&route=1A&bound=O&stopId=KMB-42&variant=serviceType%3D2'
    );
  });
  it('opens the saved minibus visit, not a fixed KMB route', () => {
    act(() => { view.root.findAllByType(Pressable)[4].props.onPress(); });
    expect(mockRouter.push).toHaveBeenCalledWith(
      '/route-detail?provider=GMB&route=1%7E2006408-I&bound=I&stopId=b&stopSeq=6'
    );
  });
  it('lists the actual services of legacy favorites without assuming route 1A', async () => {
    await act(async () => { view.root.findAllByType(Pressable)[2].props.onPress(); });
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockServices).toHaveBeenCalledWith({ services: [expect.objectContaining({
      provider:'KMB', route:'42', stopId:'first', stopSeq:1,
    })] });
  });
});
