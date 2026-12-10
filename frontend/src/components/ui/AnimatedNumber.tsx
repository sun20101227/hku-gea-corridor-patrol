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

const SPRING_STIFFNESS = 220;
const SPRING_DAMPING = 22;
const MAX_DT_SEC = 0.032;
const POSITION_EPSILON = 0.001;
const VELOCITY_EPSILON = 0.01;

interface SpringState {
  value: number;
  velocity: number;
}

/**
 * Velocity-continuous under-damped spring numeric display (0 React re-renders per frame).
 * Integrates `stiffness = 220, damping = 22` (`dt <= 32ms`, 2 symplectic substeps/frame)
 * directly into `spanRef.current.textContent` so rapid mid-flight score changes inherit
 * momentum seamlessly instead of resetting.
 * Fires a crisp WAAPI vertical spring impulse (`translate3d(0,-2px,0) scale(1.065) -> 0`)
 * when `variant === 'display'` climbs upward (`delta > 0.05`).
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
  const springRef = useRef<SpringState>({ value: safeTarget, velocity: 0 });
  const targetRef = useRef<number>(safeTarget);
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);
  const breathAnimRef = useRef<Animation | null>(null);
  const formatRef = useRef<(v: number) => string>(format);
  formatRef.current = format;

  // Cancel any in-flight rAF / WAAPI animation strictly on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      breathAnimRef.current?.cancel();
    };
  }, []);

  // Keep displayed text synchronized if formatter changes while idle (e.g. locale switch)
  useEffect(() => {
    const node = spanRef.current;
    if (node) {
      node.textContent = formatRef.current(springRef.current.value);
    }
  }, [format]);

  useEffect(() => {
    targetRef.current = safeTarget;
    const node = spanRef.current;
    if (!node) {
      springRef.current.value = safeTarget;
      springRef.current.velocity = 0;
      return;
    }

    if (reducedMotion || durationMs <= 0) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTimeRef.current = null;
      breathAnimRef.current?.cancel();
      springRef.current.value = safeTarget;
      springRef.current.velocity = 0;
      node.textContent = formatRef.current(safeTarget);
      return;
    }

    const delta = safeTarget - springRef.current.value;

    // Crisp upward vertical spring impulse on hero display scores
    if (variant === 'display' && delta > 0.05 && typeof node.animate === 'function') {
      if (breathAnimRef.current) {
        breathAnimRef.current.cancel();
      }
      try {
        breathAnimRef.current = node.animate(
          [
            { transform: 'translate3d(0, 0, 0) scale(1)' },
            { transform: 'translate3d(0, -2px, 0) scale(1.065)', offset: 0.34 },
            { transform: 'translate3d(0, 0.35px, 0) scale(0.992)', offset: 0.72 },
            { transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          {
            duration: 340,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        );
      } catch {
        // Ignore WAAPI errors in restricted environments
      }
    }

    if (
      Math.abs(delta) < POSITION_EPSILON &&
      Math.abs(springRef.current.velocity) < VELOCITY_EPSILON
    ) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTimeRef.current = null;
      springRef.current.value = safeTarget;
      springRef.current.velocity = 0;
      node.textContent = formatRef.current(safeTarget);
      return;
    }

    // Inherit momentum: if the spring rAF loop is already ticking, targetRef.current
    // smoothly redirects its existing velocity without cancelling or dropping frames.
    if (rafRef.current !== null) {
      return;
    }

    lastTimeRef.current = null;

    const tick = (now: number) => {
      const prevTime = lastTimeRef.current ?? now - 16.667;
      lastTimeRef.current = now;
      const dt = Math.min(MAX_DT_SEC, Math.max(0.001, (now - prevTime) / 1000));

      const state = springRef.current;
      const goal = targetRef.current;
      const subDt = dt * 0.5;

      // Two symplectic Euler substeps keep stiffness=220 unconditionally smooth up to 32ms dt
      for (let step = 0; step < 2; step += 1) {
        const displacement = state.value - goal;
        const accel = -SPRING_STIFFNESS * displacement - SPRING_DAMPING * state.velocity;
        state.velocity += accel * subDt;
        state.value += state.velocity * subDt;
      }

      const remaining = Math.abs(goal - state.value);
      const speed = Math.abs(state.velocity);

      if (remaining < POSITION_EPSILON && speed < VELOCITY_EPSILON) {
        state.value = goal;
        state.velocity = 0;
        rafRef.current = null;
        lastTimeRef.current = null;
        if (spanRef.current) {
          spanRef.current.textContent = formatRef.current(goal);
        }
        return;
      }

      if (spanRef.current) {
        spanRef.current.textContent = formatRef.current(state.value);
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [safeTarget, durationMs, variant, reducedMotion]);

  const variantClass = variant === 'mono' ? 'num-mono' : 'num-display inline-block';

  return (
    <span ref={spanRef} className={[variantClass, className].filter(Boolean).join(' ')}>
      {format(springRef.current.value)}
    </span>
  );
}

export default AnimatedNumber;
