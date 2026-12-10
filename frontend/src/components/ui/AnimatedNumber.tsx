import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from '../../motion';

export interface AnimatedNumberProps {
  value: number;
  format?: (value: number) => string;
  durationMs?: number;
  className?: string;
}

function defaultFormat(v: number): string {
  return v.toFixed(1);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Lightweight 240ms eased numeric tween triggered ONLY on value delta.
 * Bypasses animation immediately under `prefers-reduced-motion: reduce`.
 */
export function AnimatedNumber({
  value,
  format = defaultFormat,
  durationMs = 240,
  className = '',
}: AnimatedNumberProps) {
  const reducedMotion = useReducedMotion();
  const safeTarget = Number.isFinite(value) ? value : 0;

  const [display, setDisplay] = useState<number>(safeTarget);
  const currentRef = useRef<number>(safeTarget);

  useEffect(() => {
    if (reducedMotion || durationMs <= 0) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    const from = currentRef.current;
    const delta = safeTarget - from;
    if (Math.abs(delta) < 1e-6) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = easeOutCubic(progress);
      const next = progress >= 1 ? safeTarget : from + delta * eased;
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [safeTarget, durationMs, reducedMotion]);

  return (
    <span className={['telemetry-num', className].filter(Boolean).join(' ')}>
      {format(display)}
    </span>
  );
}

export default AnimatedNumber;
