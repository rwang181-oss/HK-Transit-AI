import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

/** Run immediately on focus/resume, then only while the screen is visible. */
export function useForegroundTimer(callback: () => void, intervalMs: number, enabled = true) {
  const latest = useRef(callback);
  latest.current = callback;
  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer != null) clearInterval(timer);
      timer = undefined;
    };
    const onChange = () => {
      const visible = typeof document !== 'undefined'
        ? !document.hidden
        : !AppState.currentState || AppState.currentState === 'active';
      if (!visible) return stop();
      if (timer != null) return;
      timer = setInterval(() => latest.current(), intervalMs);
      latest.current();
    };
    const subscription = typeof document === 'undefined'
      ? AppState.addEventListener('change', onChange)
      : undefined;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onChange);
    onChange();
    return () => {
      stop();
      subscription?.remove();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onChange);
    };
  }, [enabled, intervalMs]));
}
