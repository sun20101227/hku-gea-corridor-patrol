import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const FLIP_SPRING_EASING =
  'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 15.9%, 0.873 20.6%, 0.968 25.4%, 1.014 30.8%, 1.024 35.8%, 1.018 42.1%, 1.004 54.3%, 0.999 69.2%, 1)';
const FLIP_FALLBACK_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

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

/**
 * Zero-idle-cost compositor-threaded WAAPI FLIP animation for reordered lists.
 * Tag direct or descendant items inside `containerRef` with `data-flip-key={key}`.
 * Measurements and animations run ONLY when `keys` order actually changes.
 */
export function useFlipList(
  keys: readonly string[],
  containerRef: RefObject<HTMLElement | null>,
  durationMs = 320
): void {
  const reducedMotion = useReducedMotion();
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const prevSigRef = useRef<string | null>(null);
  const runningAnimsRef = useRef<WeakMap<HTMLElement, Animation>>(new WeakMap());

  const keysSig = keys.join('\u001f');

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const nodes = container.querySelectorAll<HTMLElement>('[data-flip-key]');
    const nextRects = new Map<string, DOMRect>();
    const elementsByKey = new Map<string, HTMLElement>();

    nodes.forEach((el) => {
      const key = el.dataset.flipKey;
      if (!key) return;
      nextRects.set(key, el.getBoundingClientRect());
      elementsByKey.set(key, el);
    });

    const hadPrev = prevSigRef.current !== null;
    const orderChanged = hadPrev && prevSigRef.current !== keysSig;

    if (orderChanged && !reducedMotion && typeof Element !== 'undefined') {
      nextRects.forEach((nextRect, key) => {
        const prevRect = prevRectsRef.current.get(key);
        const el = elementsByKey.get(key);
        if (!prevRect || !el || typeof el.animate !== 'function') return;

        const dx = prevRect.left - nextRect.left;
        const dy = prevRect.top - nextRect.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

        const prevAnim = runningAnimsRef.current.get(el);
        if (prevAnim) {
          prevAnim.cancel();
        }

        const keyframes: Keyframe[] = [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ];

        try {
          const anim = el.animate(keyframes, {
            duration: durationMs,
            easing: FLIP_SPRING_EASING,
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

    prevRectsRef.current = nextRects;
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
