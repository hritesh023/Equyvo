import * as React from "react";
import { readIsMobileViewport } from "./use-mobile";

const TABLET_MIN = 768;
const TABLET_MAX = 1024;

export function readIsTabletViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (readIsMobileViewport()) return false;
  const width = window.innerWidth;
  return width >= TABLET_MIN && width < TABLET_MAX;
}

export function useIsTablet() {
  const [isTablet, setIsTablet] = React.useState<boolean>(() => readIsTabletViewport());

  React.useEffect(() => {
    const onChange = () => setIsTablet(readIsTabletViewport());
    const mql = window.matchMedia(`(min-width: ${TABLET_MIN}px) and (max-width: ${TABLET_MAX - 1}px)`);
    mql.addEventListener("change", onChange);
    window.addEventListener("resize", onChange);
    window.addEventListener("orientationchange", onChange);
    onChange();
    return () => {
      mql.removeEventListener("change", onChange);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("orientationchange", onChange);
    };
  }, []);

  return isTablet;
}
