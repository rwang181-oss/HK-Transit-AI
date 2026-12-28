import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockStopNavigation = jest.fn();
const mockStartNavigation = jest.fn();
let mockPhase = 'tracking';
const mockPlan = jest.fn();
const mockRefresh = jest.fn().mockResolvedValue(undefined);
const mockPending = new Promise<never>(() => undefined);

jest.mock('react-native', () => {
  const ReactModule = jest.requireActual('react');
  const host = (name: string) =>
    ReactModule.forwardRef((props: any, ref: any) =>
      ReactModule.createElement(name, { ...props, ref }, props.children)
    );
  return {
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    ActivityIndicator: host('ActivityIndicator'),
    Pressable: host('Pressable'),
    SafeAreaView: host('SafeAreaView'),
    ScrollView: host('ScrollView'),
    TextInput: host('TextInput'),
    Text: host('Text'),
    View: host('View'),
    Platform: { OS: 'web', select: (values: Record<string, unknown>) => values.web ?? values.default },
    StyleSheet: { create: (styles: any) => styles, hairlineWidth: 1 },
  };
});
jest.mock('@/src/hooks/useForegroundTimer', () => ({ useForegroundTimer: jest.fn() }));
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  useLocalSearchParams: () => ({
    fromLat: '22.28',
    fromLng: '114.15',
    fromName: 'Start',
    toLat: '22.30',
    toLng: '114.17',
    toName: 'End',
  }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('@/src/stores/navigationStore', () => ({
  useNavigationStore: (selector: (state: any) => unknown) =>
    selector({
      start: mockStartNavigation,
      stop: mockStopNavigation,
      phase: mockPhase,
      error: null,
      option: mockPhase === 'idle' ? null : { id: 'r0' },
    }),
}));
jest.mock('@/src/journey/index/progressivePlanner', () => ({
  createProgressiveJourneySession: (...args: unknown[]) =>
    mockPlan(...args) ?? { initial: mockPending, refined: mockPending },
  refreshJourneyTimes: (...args: unknown[]) => mockRefresh(...args),
  nextHongKongDeparture: () => 1234567890,
}));
jest.mock('@/src/journey/planner/routePolicies', () => ({ applyJourneyPolicy: (rows: unknown[]) => rows }));
jest.mock('@/src/journey/index/betterResults', () => ({ hasMeaningfullyBetterResults: () => false }));
jest.mock('@/src/components/TransitMap', () => ({ TransitMap: () => null }));
jest.mock('@/src/components/JourneyModeChips', () => ({ JourneyModeChips: () => null }));
jest.mock('@/src/components/JourneyOptionCard', () => ({ JourneyOptionCard: () => null }));
jest.mock('@/src/components/NavigationModal', () => ({ NavigationModal: () => null }));

import JourneyResultScreen from '../journey/result';
import { JourneyOptionCard } from '@/src/components/JourneyOptionCard';
import { JourneyModeChips } from '@/src/components/JourneyModeChips';
import { NavigationModal } from '@/src/components/NavigationModal';
import { useForegroundTimer } from '@/src/hooks/useForegroundTimer';

function choices() {
  return Array.from({ length: 7 }, (_, i) => ({
    id: 'r' + i,
    geometry: [],
    boardHub: { id: 'start' },
    alightHub: { id: 'end' },
    totalMinutes: 10 + i,
    walkingMeters: 700 - i * 20,
    itinerary: { transfers: 0, isDirect: true, legs: [] },
  }));
}

describe('JourneyResultScreen navigation ownership', () => {
  it('stops foreground navigation when its owning result page unmounts', () => {
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<JourneyResultScreen />);
    });
    expect(mockStopNavigation).not.toHaveBeenCalled();

    act(() => renderer!.unmount());

    expect(mockStopNavigation).toHaveBeenCalledTimes(1);
  });
});
describe('Journey results and live updates', () => {
  let screen: TestRenderer.ReactTestRenderer;
  beforeEach(() => {
    mockPhase = 'idle';
    jest.clearAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => {
    act(() => screen.unmount());
    jest.useRealTimers();
  });
  const mount = async () => {
    await act(async () => {
      screen = TestRenderer.create(<JourneyResultScreen />);
    });
  };
  const cards = () => screen.root.findAllByType(JourneyOptionCard);
  const tap = async (text: string) => {
    const button = screen.root.findAll(
      (n) =>
        String(n.type) === 'Pressable' &&
        JSON.stringify(
          n
            .findAll((c) => String(c.type) === 'Text')
            .map((c) => c.children.filter((t) => typeof t === 'string'))
        ).includes(text)
    )[0];
    expect(button).toBeDefined();
    await act(async () => button.props.onPress());
  };
  it('keeps both result inputs large enough to avoid focus zoom on phones', async () => {
    const rows = choices();
    mockPlan.mockReturnValue({ initial: Promise.resolve(rows), refined: Promise.resolve(rows) });
    await mount();
    await tap('Filters');
    await tap('Leave now');
    for (const accessibilityLabel of ['Departure time', 'Route numbers']) {
      const input = screen.root.findByProps({ accessibilityLabel });
      expect(Object.assign({}, ...[input.props.style].flat()).fontSize).toBeGreaterThanOrEqual(16);
    }
  });
  it('shows five initially, expands on request and preserves sort through a departure edit', async () => {
    const rows = choices();
    mockPlan.mockReturnValue({ initial: Promise.resolve(rows), refined: Promise.resolve(rows) });
    await mount();
    expect(cards()).toHaveLength(5);
    await tap('More options');
    expect(cards()).toHaveLength(7);
    await act(async () => screen.root.findByType(JourneyModeChips).props.onChange('lessWalking'));
    await tap('Leave now');
    await tap('Apply');
    expect(cards()[0].props).toMatchObject({ scheduled: true, policy: 'lessWalking' });
    expect(mockPlan.mock.calls.at(-1)[3].departureMs).toBe(1234567890);
    expect((useForegroundTimer as jest.Mock).mock.calls.at(-1)[2]).toBe(false);
  });
  it('keeps a slow preview stable, then discards its late live response after switching', async () => {
    const rows = choices();
    let finish!: (rows: unknown[]) => void;
    mockPlan.mockReturnValue({ initial: Promise.resolve(rows), refined: new Promise((r) => (finish = r)) });
    await mount();
    expect(cards()).toHaveLength(0);
    act(() => jest.advanceTimersByTime(1500));
    expect(cards()[0].props.option.id).toBe('r0');
    await act(async () => finish(rows.slice().reverse()));
    expect(cards()[0].props.option.id).toBe('r0');
    const stale = mockRefresh.mock.calls[0][3];
    await tap('Show updated choices');
    expect(cards()[0].props.option.id).toBe('r6');
    await act(async () => stale('r6', { ...rows[6], walkingMeters: 1 }));
    expect(cards()[0].props.option.walkingMeters).toBe(rows[6].walkingMeters);
  });
  it('reopens an active trip without resetting it and resumes card updates when minimized', async () => {
    const rows = choices();
    mockPhase = 'riding';
    mockPlan.mockReturnValue({ initial: Promise.resolve(rows), refined: Promise.resolve(rows) });
    await mount();
    expect(cards()[0].props.navigating).toBe(true);
    await act(async () => cards()[0].props.onStart());
    expect(mockStartNavigation).not.toHaveBeenCalled();
    expect(screen.root.findByType(NavigationModal).props.visible).toBe(true);
    await act(async () => screen.root.findByType(NavigationModal).props.onClose());
    expect((useForegroundTimer as jest.Mock).mock.calls.at(-1)[2]).toBe(true);
    mockPhase = 'arrived';
    await act(async () => screen.update(<JourneyResultScreen />));
    expect(mockStopNavigation).toHaveBeenCalledTimes(1);
  });
});
