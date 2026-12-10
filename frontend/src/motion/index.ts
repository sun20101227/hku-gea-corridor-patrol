import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const FLIP_ELASTIC_EASING =
  'linear(0, 0.008, 0.032 2%, 0.132 4.3%, 0.278 6.8%, 0.692 14.2%, 0.875 18.6%, 0.992 23.2%, 1.048 28.4%, 1.058 33.2%, 1.036 40.6%, 1.008 51.4%, 0.995 64.2%, 0.999 79.4%, 1)';
const FLIP_FALLBACK_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

interface ScrollRelativePos {
  left: number;
  top: number;
}

/**
 * Module-level active modal stack so global shortcuts know when any dialog is
 * open and Escape always dismisses ONLY the topmost modal layer.
 */
const activeModalStack: symbol[] = [];

export function isAnyModalOpen(): boolean {
  return activeModalStack.length > 0;
}

export function isTopModalLayer(token: symbol): boolean {
  return activeModalStack.length > 0 && activeModalStack[activeModalStack.length - 1] === token;
}

export function registerModalLayer(token: symbol = Symbol('modal-layer')): () => void {
  if (!activeModalStack.includes(token)) {
    activeModalStack.push(token);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const idx = activeModalStack.lastIndexOf(token);
    if (idx !== -1) {
      activeModalStack.splice(idx, 1);
    }
  };
}

/**
 * Progressive View Transition wrapper for smooth spatial route morphs (`#/` <-> `#/analyze`).
 * Falls back immediately when `startViewTransition` is unavailable or `prefers-reduced-motion` is set.
 */
export function startViewTransitionSafe(cb: () => void): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    cb();
    return;
  }

  const prefersReduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches;
  const doc = document as Document & {
    startViewTransition?: (updateCallback: () => void) => unknown;
  };

  if (prefersReduced || typeof doc.startViewTransition !== 'function') {
    cb();
    return;
  }

  try {
    doc.startViewTransition(() => {
      cb();
    });
  } catch {
    cb();
  }
}

/**
 * Subscribes cleanly to the user's `prefers-reduced-motion: reduce` setting.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia(REDUCED_MOTION_QUERY);
    setReduced(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return reduced;
}

export interface LiquidGlassSheenBindings<T extends HTMLElement = HTMLElement> {
  ref: RefObject<T | null>;
  onPointerMove: (event: PointerEvent<T>) => void;
  onPointerLeave: (event: PointerEvent<T>) => void;
}

/**
 * Pointer-reactive Liquid Glass specular glare & machined crystal rim hook paired with
 * `.liquid-glass-interactive`. Updates `--mx`, `--my`, `--glass-glare-o`, and `--glass-rim-o`
 * via rAF strictly for fine mouse pointers (zero React re-renders; automatic no-op on touch
 * or `prefers-reduced-motion`).
 */
export function useLiquidGlassSheen<
  T extends HTMLElement = HTMLDivElement,
>(): LiquidGlassSheenBindings<T> {
  const reducedMotion = useReducedMotion();
  const ref = useRef<T | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<{ target: HTMLElement; x: number; y: number } | null>(null);

  useEffect(() => {
    if (reducedMotion && ref.current) {
      ref.current.style.setProperty('--glass-glare-o', '0');
      ref.current.style.setProperty('--glass-rim-o', '0');
    }
  }, [reducedMotion]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const onPointerMove = useCallback(
    (event: PointerEvent<T>) => {
      if (reducedMotion || event.pointerType !== 'mouse') return;
      const target = ref.current ?? event.currentTarget;
      if (!target) return;

      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      pendingRef.current = {
        target,
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };

      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          const next = pendingRef.current;
          if (!next) return;
          next.target.style.setProperty('--mx', `${Math.round(next.x)}px`);
          next.target.style.setProperty('--my', `${Math.round(next.y)}px`);
          next.target.style.setProperty('--glass-glare-o', '1');
          next.target.style.setProperty('--glass-rim-o', '1');
        });
      }
    },
    [reducedMotion]
  );

  const onPointerLeave = useCallback((event: PointerEvent<T>) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingRef.current = null;
    const target = ref.current ?? event.currentTarget;
    if (target) {
      target.style.setProperty('--glass-glare-o', '0');
      target.style.setProperty('--glass-rim-o', '0');
    }
  }, []);

  return { ref, onPointerMove, onPointerLeave };
}

/**
 * Zero-idle-cost, scroll-safe compositor-threaded WAAPI FLIP animation for reordered lists.
 * Records container-scroll-compensated coordinates (`rect - containerRect + scrollTop/scrollLeft`)
 * and adds juicy mid-flight elastic elevation (`scale(1.016)` at 34%) so climbing rows visibly
 * float and overtake into Rank #1. Tag items inside `containerRef` with `data-flip-key={key}`.
 */
export function useFlipList(
  keys: readonly string[],
  containerRef: RefObject<HTMLElement | null>,
  durationMs = 480
): void {
  const reducedMotion = useReducedMotion();
  const prevPosRef = useRef<Map<string, ScrollRelativePos>>(new Map());
  const prevSigRef = useRef<string | null>(null);
  const runningAnimsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());

  const keysSig = keys.join('\u001f');

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scrollTop = container.scrollTop;
    const scrollLeft = container.scrollLeft;
    const containerRect = container.getBoundingClientRect();

    const nodes = container.querySelectorAll<HTMLElement>('[data-flip-key]');
    const nextPos = new Map<string, ScrollRelativePos>();
    const elementsByKey = new Map<string, HTMLElement>();

    nodes.forEach((el) => {
      const key = el.dataset.flipKey;
      if (!key) return;
      const rect = el.getBoundingClientRect();
      nextPos.set(key, {
        left: rect.left - containerRect.left + scrollLeft,
        top: rect.top - containerRect.top + scrollTop,
      });
      elementsByKey.set(key, el);
    });

    const hadPrev = prevSigRef.current !== null;
    const orderChanged = hadPrev && prevSigRef.current !== keysSig;

    if (orderChanged && !reducedMotion && typeof Element !== 'undefined') {
      nextPos.forEach((next, key) => {
        const prev = prevPosRef.current.get(key);
        const el = elementsByKey.get(key);
        if (!prev || !el || typeof el.animate !== 'function') return;

        const dx = prev.left - next.left;
        const dy = prev.top - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

        const prevAnim = runningAnimsRef.current.get(el);
        if (prevAnim) {
          prevAnim.cancel();
        }

        const keyframes: Keyframe[] = [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(1)` },
          {
            transform: `translate3d(${(dx * 0.34).toFixed(2)}px, ${(dy * 0.34).toFixed(2)}px, 0) scale(1.016)`,
            offset: 0.34,
          },
          { transform: 'translate3d(0, 0, 0) scale(1)' },
        ];

        try {
          const anim = el.animate(keyframes, {
            duration: durationMs,
            easing: FLIP_ELASTIC_EASING,
          });
          runningAnimsRef.current.set(el, anim);
        } catch {
          try {
            const anim = el.animate(keyframes, {
              duration: durationMs,
              easing: FLIP_FALLBACK_EASING,
            });
            runningAnimsRef.current.set(el, anim);
          } catch {
            // Gracefully ignore WAAPI errors in restricted environments
          }
        }
      });
    }

    prevPosRef.current = nextPos;
    prevSigRef.current = keysSig;
  }, [keysSig, containerRef, durationMs, reducedMotion]);
}

export interface ModalFocusTrapOptions {
  initialFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (el.closest('[inert], [aria-hidden="true"]')) {
      return false;
    }
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

/**
 * Traps Tab/Shift+Tab focus inside an open modal, registers it on the shared
 * modal stack (suppressing global hotkeys), handles topmost-only Escape, and
 * restores focus to the triggering element on close.
 */
export function useModalFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options: ModalFocusTrapOptions = {}
): void {
  const onEscapeRef = useRef(options.onEscape);
  const initialFocusRef = options.initialFocusRef;
  onEscapeRef.current = options.onEscape;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const token = Symbol('modal-trap');
    const releaseLayer = registerModalLayer(token);
    const previousActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const target = initialFocusRef?.current ?? getFocusableElements(container)[0] ?? container;
      if (target && typeof target.focus === 'function') {
        target.focus({ preventScroll: true });
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopModalLayer(token)) return;

      if (event.key === 'Escape') {
        if (onEscapeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown, true);
      releaseLayer();
      if (previousActive && previousActive.isConnected) {
        previousActive.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef, initialFocusRef]);
}
