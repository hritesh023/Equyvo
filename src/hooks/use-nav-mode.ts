import { useEffect } from 'react';

type AndroidNavBridge = {
  getTopInset?: () => number;
  getBottomInset?: () => number;
};

const readBridgeInset = (
  bridge: AndroidNavBridge | undefined,
  method: 'getTopInset' | 'getBottomInset',
): number => {
  try {
    const fn = bridge?.[method];
    if (typeof fn !== 'function') return 0;
    const value = Number(fn.call(bridge));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
};

/**
 * Auto-detects the device's system bar style and publishes the real insets as
 * CSS variables so the web layer can keep the app's bottom navigation above
 * Android's system navigation bar (3-button 48dp bar or gesture pill), on
 * cold start and after any WebView page reload.
 *
 * MutationObserver is intentionally NOT used: observing `documentElement`
 * attributes (which many hooks update) re-triggered apply() in a loop and hung
 * the WebView on some devices.
 */
export function useNavMode() {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;

    const readInset = (): number => {
      try {
        const bridge = (window as any)?.AndroidNav as AndroidNavBridge | undefined;
        const isNative =
          root.classList.contains('cap-native') ||
          !!(window as any)?.Capacitor?.isNativePlatform?.() ||
          typeof bridge?.getBottomInset === 'function';

        const cssNativeTop =
          parseFloat(getComputedStyle(root).getPropertyValue('--native-safe-top')) || 0;
        const cssNativeBottom =
          parseFloat(getComputedStyle(root).getPropertyValue('--native-safe-bottom')) || 0;

        // Live value straight from MainActivity's insets bridge. This works
        // even after a reload where the one-shot native JS injection was lost.
        const bridgeTop = readBridgeInset(bridge, 'getTopInset');
        const bridgeBottom = readBridgeInset(bridge, 'getBottomInset');
        const nativeTop = Math.max(cssNativeTop, bridgeTop);
        const nativeBottom = Math.max(cssNativeBottom, bridgeBottom);

        if (isNative && (nativeTop > 0 || nativeBottom > 0)) {
          root.classList.add('cap-native');
          // Keep the vars in sync for every screen that reads them directly
          // (search overlay, fullscreen controls, story header...).
          root.style.setProperty('--native-safe-top', `${Math.round(nativeTop)}px`);
          root.style.setProperty('--native-safe-bottom', `${Math.round(nativeBottom)}px`);
        }

        if (nativeBottom > 0) return nativeBottom;

        let probe: HTMLDivElement | null = document.createElement('div');
        probe.style.cssText =
          'position:fixed;bottom:0;left:0;visibility:hidden;pointer-events:none;' +
          'padding-bottom:env(safe-area-inset-bottom,0px);';
        document.body.appendChild(probe);
        const cs = getComputedStyle(probe);
        const n = parseFloat(cs.paddingBottom) || 0;
        document.body.removeChild(probe);
        probe = null;
        return n;
      } catch {
        return 0;
      }
    };

    const apply = () => {
      try {
        const inset = readInset();
        const isButtons = inset >= 40;
        const newMode = isButtons ? 'buttons' : 'gesture';
        const newFloor = '12px';
        // Keep the 12px floor on browsers (no system inset) and clear the real
        // system bar with a compact 4px gap inside the native app, so the
        // bottom navigation never eats more vertical space than needed.
        const newSafe = `${Math.max(12, inset > 0 ? inset + 4 : 12)}px`;

        const currentMode = root.getAttribute('data-nav-mode');
        const currentSafe = root.style.getPropertyValue('--equyvo-safe-bottom').trim();
        if (currentMode === newMode && currentSafe === newSafe) return;

        root.style.setProperty('--equyvo-safe-bottom-floor', newFloor);
        root.style.setProperty('--equyvo-safe-bottom', newSafe);
        root.classList.remove('nav-mode-buttons', 'nav-mode-gesture');
        root.classList.add(isButtons ? 'nav-mode-buttons' : 'nav-mode-gesture');
        root.setAttribute('data-nav-mode', newMode);

        try {
          window.dispatchEvent(new CustomEvent('equyvo:navmode', { detail: { mode: newMode, inset } }));
        } catch {
          // ignore
        }
      } catch {
        // ignore
      }
    };

    apply();

    const onAny = () => apply();
    window.addEventListener('resize', onAny);
    window.addEventListener('orientationchange', onAny);
    window.addEventListener('pageshow', onAny);
    window.addEventListener('focus', onAny);
    document.addEventListener('visibilitychange', onAny);
    window.visualViewport?.addEventListener('resize', onAny);

    const timers = [50, 200, 600, 1200, 2500, 5000].map((ms) =>
      window.setTimeout(() => apply(), ms),
    );

    return () => {
      window.removeEventListener('resize', onAny);
      window.removeEventListener('orientationchange', onAny);
      window.removeEventListener('pageshow', onAny);
      window.removeEventListener('focus', onAny);
      document.removeEventListener('visibilitychange', onAny);
      window.visualViewport?.removeEventListener('resize', onAny);
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);
}
