import { useEffect, useRef } from 'react';
import { useReducedMotion } from '../../motion';

export type AnimatedNumberVariant = 'display' | 'mono';

export interface AnimatedNumberProps {
  value: number;
  format?: (value: number) => string;
  durationMs?: number;
  variant?: AnimatedNumberVariant;
  className?: string;
}

function defaultFormat(v: number): string {
  return v.toFixed(1);
}

/**
 * Analytical smooth damped spring normalized cleanly onto [0, 1].
 * Subtle ~2% elastic settle with zero ringing tail at t = 1.
 */
const SPRING_END_OFFSET = Math.exp(-6.5) * Math.cos(3.4);
function dampedSpringProgress(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const raw = 1 - Math.exp(-6.5 * t) * Math.cos(3.4 * t);
  return raw / (1 - SPRING_END_OFFSET);
}

/**
 * Zero-VDOM-churn numeric spring tween: mutates `spanRef.current.textContent` directly
 * inside rAF (0 React re-renders per animation frame on Pi 5 ARM).
 * Fires a subtle one-shot WAAPI micro-breath (`scale(1 -> 1.055 -> 1)`) when
 * `variant === 'display'` climbs upward (`delta > 0.05`).
 */
export function AnimatedNumber({
  value,
  format = defaultFormat,
  durationMs = 360,
  variant = 'display',
  className = '',
}: AnimatedNumberProps) {
  const reducedMotion = useReducedMotion();
  const safeTarget = Number.isFinite(value) ? value : 0;

  const spanRef = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef<number>(safeTarget);
  const breathAnimRef = useRef<Animation | null>(null);
  const formatRef = useRef<(v: number) => string>(format);
  formatRef.current = format;

  // Keep displayed text synchronized if formatter changes while idle (e.g. locale switch)
  useEffect(() => {
    const node = spanRef.current;
    if (node) {
      node.textContent = formatRef.current(currentRef.current);
    }
  }, [format]);

  useEffect(() => {
    const node = spanRef.current;
    if (!node) {
      currentRef.current = safeTarget;
      return;
    }

    if (reducedMotion || durationMs <= 0) {
      currentRef.current = safeTarget;
      node.textContent = formatRef.current(safeTarget);
      return;
    }

    const from = currentRef.current;
    const delta = safeTarget - from;
    if (Math.abs(delta) < 1e-6) {
      currentRef.current = safeTarget;
      node.textContent = formatRef.current(safeTarget);
      return;
    }

    // One-shot upward climb micro-breath on hero display numbers
    if (variant === 'display' && delta > 0.05 && typeof node.animate === 'function') {
      if (breathAnimRef.current) {
        breathAnimRef.current.cancel();
      }
      try {
        breathAnimRef.current = node.animate(
          [
            { transform: 'scale(1)' },
            { transform: 'scale(1.055)', offset: 0.38 },
            { transform: 'scale(1)' },
          ],
          {
            duration: 320,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        );
      } catch {
        // Ignore WAAPI errors in restricted environments
      }
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = dampedSpringProgress(progress);
      const next = progress >= 1 ? safeTarget : from + delta * eased;
      currentRef.current = next;
      if (spanRef.current) {
        spanRef.current.textContent = formatRef.current(next);
      }
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [safeTarget, durationMs, variant, reducedMotion]);

  const variantClass = variant === 'mono' ? 'num-mono' : 'num-display inline-block';

  return (
    <span ref={spanRef} className={[variantClass, className].filter(Boolean).join(' ')}>
      {format(currentRef.current)}
    </span>
  );
}

export default AnimatedNumber;
