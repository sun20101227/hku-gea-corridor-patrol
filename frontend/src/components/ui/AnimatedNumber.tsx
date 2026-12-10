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
 * Critically-damped numeric tween honoring exact `durationMs` via cubic ease-out
 * (`1 - (1 - t)^3`, 0% overshoot, zero velocity momentum bounce, 0 React re-renders/frame).
 * Deduplicates formatted output in `lastTextRef` so inline `format` lambdas cause zero
 * redundant DOM writes at 10 Hz while still updating immediately on locale changes.
 */
export function AnimatedNumber({
  value,
  format = defaultFormat,
  durationMs = 240,
  variant = 'display',
  className = '',
}: AnimatedNumberProps) {
  const reducedMotion = useReducedMotion();
  const safeTarget = Number.isFinite(value) ? value : 0;

  const spanRef = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef<number>(safeTarget);
  const rafRef = useRef<number | null>(null);
  const formatRef = useRef<(v: number) => string>(format);
  formatRef.current = format;
  const lastTextRef = useRef<string>(format(safeTarget));

  const writeFormatted = (node: HTMLSpanElement | null, numericVal: number) => {
    if (!node) return;
    const text = formatRef.current(numericVal);
    if (text !== lastTextRef.current) {
      lastTextRef.current = text;
      node.textContent = text;
    }
  };

  // Cancel any in-flight rAF loop strictly on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  // Sync displayed string if formatter output changed while idle (e.g. locale switch)
  // without touching the DOM when an inline lambda returns the exact same string.
  useEffect(() => {
    if (rafRef.current !== null) return;
    writeFormatted(spanRef.current, currentRef.current);
  }, [format]);

  useEffect(() => {
    const node = spanRef.current;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (!node) {
      currentRef.current = safeTarget;
      lastTextRef.current = formatRef.current(safeTarget);
      return;
    }

    const from = currentRef.current;
    const delta = safeTarget - from;

    if (reducedMotion || durationMs <= 0 || Math.abs(delta) < 1e-6) {
      currentRef.current = safeTarget;
      writeFormatted(node, safeTarget);
      return;
    }

    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = Math.max(0, now - startTime);
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - (1 - t) * (1 - t) * (1 - t);
      const next = t >= 1 ? safeTarget : from + delta * eased;
      currentRef.current = next;
      writeFormatted(spanRef.current, next);

      if (t >= 1) {
        rafRef.current = null;
        return;
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [safeTarget, durationMs, reducedMotion]);

  const variantClass = variant === 'mono' ? 'num-mono' : 'num-display inline-block';

  return (
    <span ref={spanRef} className={[variantClass, className].filter(Boolean).join(' ')}>
      {format(currentRef.current)}
    </span>
  );
}

export default AnimatedNumber;
