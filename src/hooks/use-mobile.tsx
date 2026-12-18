import * as React from "react";

const MOBILE_BREAKPOINT = 768;

/**
 * Resolve the phone layout height-aware on native shells.
 *
 * A native Android/iOS WebView can briefly report a desktop-ish
 * `window.innerWidth` during the first paint (the old "bad header" flash).
 * `window.screen`'s short side is the device's real width class, so it keeps
 * phones in the phone layout in BOTH orientations without forcing tablets
 * into the phone shell - a 768dp+ tablet keeps the tablet/desktop layout its
 * dimensions expect.
 */
export function readIsMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  const width = window.innerWidth;
  try {
    const cap = (window as any)?.Capacitor;
    const isNative = !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
    if (isNative) {
      const screenW = Number(window.screen?.width) || 0;
      const screenH = Number(window.screen?.height) || 0;
      const shortSide = Math.min(screenW || width, screenH || width);
      if (shortSide > 0 && shortSide < MOBILE_BREAKPOINT) return true;
    }
  } catch { /* fall through to width */ }
  return width < MOBILE_BREAKPOINT;
}

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean>(() => readIsMobileViewport());

  React.useEffect(() => {
    const onChange = () => setIsMobile(readIsMobileViewport());
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    mql.addEventListener("change", onChange);
    window.addEventListener("resize", onChange);
    window.addEventListener("orientationchange", onChange);
    // Re-read once after mount: rotation / split-screen may already differ.
    onChange();
    return () => {
      mql.removeEventListener("change", onChange);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("orientationchange", onChange);
    };
  }, []);

  return isMobile;
}
