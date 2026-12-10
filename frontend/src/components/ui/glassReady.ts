import { useEffect, useState } from 'react';

export type GlassKitModule = typeof import('../glass-kit');

const REDUCED_TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)';
const HIGH_CONTRAST_QUERY = '(prefers-contrast: more)';

let cachedKit: GlassKitModule | null = null;
let loadPromise: Promise<GlassKitModule | null> | null = null;
let loadScheduled = false;

const kitListeners = new Set<() => void>();
const hydrationQueue: Array<() => void> = [];
let hydrationRafId: number | null = null;

function isWebGLGlassEligible(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }

  // Skip WebGL2 on Raspberry Pi 5 / low-core Linux ARM hosts so YOLO + OpenCV + MJPEG keep full headroom
  const isPiArm =
    /Linux.*(aarch64|arm)/i.test(navigator.userAgent) &&
    (navigator.hardwareConcurrency ?? 4) <= 4;
  if (isPiArm) return false;

  // Escape hatch / A-B test: localStorage 'sentinel-glass' = 'off' keeps the CSS glass only.
  try {
    if (window.localStorage.getItem('sentinel-glass') === 'off') return false;
  } catch {
    // storage blocked: keep the default
  }

  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia(REDUCED_TRANSPARENCY_QUERY).matches) return false;
    if (window.matchMedia(HIGH_CONTRAST_QUERY).matches) return false;
  }

  return true;
}

function drainHydrationQueue(): void {
  hydrationRafId = null;
  // Stagger at most 2 WebGL2 glass hosts per animation frame to prevent mount spikes
  for (let i = 0; i < 2 && hydrationQueue.length > 0; i += 1) {
    const next = hydrationQueue.shift();
    next?.();
  }
  if (hydrationQueue.length > 0) {
    hydrationRafId = window.requestAnimationFrame(drainHydrationQueue);
  }
}

function enqueueHydration(cb: () => void): () => void {
  hydrationQueue.push(cb);
  if (hydrationRafId === null) {
    hydrationRafId = window.requestAnimationFrame(drainHydrationQueue);
  }
  return () => {
    const idx = hydrationQueue.indexOf(cb);
    if (idx !== -1) {
      hydrationQueue.splice(idx, 1);
    }
  };
}

function notifyKitLoaded(): void {
  kitListeners.forEach((listener) => listener());
}

function startKitImport(): void {
  if (cachedKit || loadPromise) return;
  loadPromise = import('../glass-kit')
    .then(async (mod) => {
      try {
        // Await parallel/worker shader warm-up BEFORE instantiating the WebGL2 engine
        // so Windows ANGLE/D3D never blocks the main thread on sync shader linking.
        await mod.prepareGlassEngine();
        if (!mod.getGlassEngine()) {
          return null;
        }
      } catch {
        return null;
      }
      cachedKit = mod;
      notifyKitLoaded();
      return mod;
    })
    .catch(() => null);
}

function scheduleKitLoad(): void {
  if (cachedKit || loadScheduled || typeof window === 'undefined') return;
  loadScheduled = true;

  const scheduleIdle = () => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(
        () => {
          startKitImport();
        },
        { timeout: 600 }
      );
    } else {
      window.setTimeout(startKitImport, 120);
    }
  };

  if (document.readyState === 'complete') {
    scheduleIdle();
  } else {
    window.addEventListener('load', scheduleIdle, { once: true });
  }
}

function useGlassEligibility(): boolean {
  const [eligible, setEligible] = useState<boolean>(() => isWebGLGlassEligible());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const rtMq = window.matchMedia(REDUCED_TRANSPARENCY_QUERY);
    const hcMq = window.matchMedia(HIGH_CONTRAST_QUERY);
    const update = () => setEligible(isWebGLGlassEligible());
    update();

    if (typeof rtMq.addEventListener === 'function') {
      rtMq.addEventListener('change', update);
      hcMq.addEventListener('change', update);
      return () => {
        rtMq.removeEventListener('change', update);
        hcMq.removeEventListener('change', update);
      };
    }
    rtMq.addListener(update);
    hcMq.addListener(update);
    return () => {
      rtMq.removeListener(update);
      hcMq.removeListener(update);
    };
  }, []);

  return eligible;
}

/**
 * Lazily loads `glass-kit` after `window.load` + `requestIdleCallback` so WebGL2 shaders
 * never block first paint. Returns `null` on Raspberry Pi 5 ARM, `prefers-reduced-transparency`,
 * `prefers-contrast: more`, or before the async chunk finishes loading.
 */
export function useGlassKit(): GlassKitModule | null {
  const eligible = useGlassEligibility();
  const [kit, setKit] = useState<GlassKitModule | null>(() => (eligible ? cachedKit : null));

  useEffect(() => {
    if (!eligible) {
      setKit(null);
      return;
    }

    if (cachedKit) {
      setKit(cachedKit);
      return;
    }

    const onLoaded = () => setKit(cachedKit);
    kitListeners.add(onLoaded);
    scheduleKitLoad();

    return () => {
      kitListeners.delete(onLoaded);
    };
  }, [eligible]);

  return eligible ? kit : null;
}

/**
 * Staggered WebGL2 glass host gate (max 2 hosts activated per animation frame once the
 * kit has loaded). Returns `false` while waiting or whenever CSS fallback should remain active.
 */
export function useGlassReady(): boolean {
  const kit = useGlassKit();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!kit) {
      setReady(false);
      return;
    }

    let cancelled = false;
    const cancelQueue = enqueueHydration(() => {
      if (!cancelled) {
        setReady(true);
      }
    });

    return () => {
      cancelled = true;
      cancelQueue();
    };
  }, [kit]);

  return kit !== null && ready;
}
