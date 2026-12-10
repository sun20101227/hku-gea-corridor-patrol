import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const FLIP_SETTLE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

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

function captureFlipPositions(
  container: HTMLElement
): { positions: Map<string, ScrollRelativePos>; elements: Map<string, HTMLElement> } {
  const scrollTop = container.scrollTop;
  const scrollLeft = container.scrollLeft;
  const containerRect = container.getBoundingClientRect();

  const nodes = container.querySelectorAll<HTMLElement>('[data-flip-key]');
  const positions = new Map<string, ScrollRelativePos>();
  const elements = new Map<string, HTMLElement>();

  nodes.forEach((el) => {
    const key = el.dataset.flipKey;
    if (!key) return;
    const rect = el.getBoundingClientRect();
    positions.set(key, {
      left: rect.left - containerRect.left + scrollLeft,
      top: rect.top - containerRect.top + scrollTop,
    });
    elements.set(key, el);
  });

  return { positions, elements };
}

/**
 * Zero-idle-cost, scroll-safe compositor-threaded WAAPI FLIP animation for reordered lists.
 * Cancels active animations BEFORE measuring layout coordinates, refreshes steady-state
 * snapshots via `ResizeObserver` when collapsible items change height without reordering,
 * and slides rows cleanly via critically-damped `translate3d` (`320ms cubic-bezier(0.22, 1, 0.36, 1)`).
 */
export function useFlipList(
  keys: readonly string[],
  containerRef: RefObject<HTMLElement | null>,
  durationMs = 320
): void {
  const reducedMotion = useReducedMotion();
  const prevPosRef = useRef<Map<string, ScrollRelativePos>>(new Map());
  const prevSigRef = useRef<string | null>(null);
  const runningAnimsRef = useRef<Set<Animation>>(new Set());

  const keysSig = keys.join('\u001f');

  // Refresh steady-state snapshot positions whenever child heights change (e.g. Collapsible toggle)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(() => {
      if (runningAnimsRef.current.size > 0) return;
      const current = containerRef.current;
      if (!current) return;
      const { positions } = captureFlipPositions(current);
      if (positions.size > 0) {
        prevPosRef.current = positions;
      }
    });

    ro.observe(container);
    container.querySelectorAll<HTMLElement>('[data-flip-key]').forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [keysSig, containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Cancel any in-flight WAAPI transforms BEFORE measuring true final layout rects
    runningAnimsRef.current.forEach((anim) => anim.cancel());
    runningAnimsRef.current.clear();

    const { positions: nextPos, elements: elementsByKey } = captureFlipPositions(container);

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

        const keyframes: Keyframe[] = [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ];

        try {
          const anim = el.animate(keyframes, {
            duration: durationMs,
            easing: FLIP_SETTLE_EASING,
          });
          runningAnimsRef.current.add(anim);
          const cleanup = () => {
            runningAnimsRef.current.delete(anim);
          };
          anim.onfinish = cleanup;
          anim.oncancel = cleanup;
        } catch {
          // Gracefully ignore WAAPI errors in restricted environments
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
