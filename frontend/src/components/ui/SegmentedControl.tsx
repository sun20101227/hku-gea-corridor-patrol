import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useReducedMotion } from '../../motion';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  title?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  role?: 'radiogroup' | 'tablist';
  fullWidth?: boolean;
  className?: string;
  title?: string;
}

interface LensInsets {
  left: number;
  right: number;
  centerX: number;
  visible: boolean;
  animate: boolean;
}

/**
 * Apple iOS 26 Liquid Glass SegmentedControl with compositor-only horizontal `clip-path`
 * Lens, pointer-down anticipation squish, and directional liquid surface-tension bounce.
 * - `measure` is stable (`[]`) so `ResizeObserver` mounts once and NEVER cancels an active
 *   spring transition when `value` changes.
 * - Lens wrapper sits at `inset-y-[3px] inset-x-0` with adaptive `drop-shadow` while the
 *   inner `.apple-segmented-thumb` clips horizontally only (`inset(0px R 0px L round 9999px)`),
 *   preserving top/bottom specular meniscus rims, top-crescent refractive sheen, and depth.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'md',
  role = 'radiogroup',
  fullWidth = false,
  className = '',
  title,
}: SegmentedControlProps<T>) {
  const reducedMotion = useReducedMotion();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lensWrapRef = useRef<HTMLSpanElement | null>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const dropletAnimRef = useRef<Animation | null>(null);

  const valueRef = useRef<T>(value);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const prevValueRef = useRef<T>(value);
  const prevCenterXRef = useRef<number | null>(null);
  valueRef.current = value;
  reducedMotionRef.current = reducedMotion;

  const [pressed, setPressed] = useState(false);
  const [lens, setLens] = useState<LensInsets>({
    left: 3,
    right: 3,
    centerX: 24,
    visible: false,
    animate: false,
  });

  useEffect(() => {
    return () => {
      dropletAnimRef.current?.cancel();
    };
  }, []);

  // Stable measure callback: reads latest value/reducedMotion via refs so ResizeObserver
  // never tears down or overwrites `animate: true` when geometry is unchanged.
  const measure = useCallback((allowAnimate: boolean) => {
    const track = trackRef.current;
    const activeBtn = buttonRefs.current.get(valueRef.current);
    if (!track || !activeBtn) {
      setLens((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }

    const trackWidth = track.clientWidth;
    const btnLeft = activeBtn.offsetLeft;
    const btnWidth = activeBtn.offsetWidth;
    if (trackWidth <= 0 || btnWidth <= 0) {
      return;
    }

    const nextLeft = Math.max(3, btnLeft);
    const nextRight = Math.max(3, trackWidth - (btnLeft + btnWidth));
    const nextCenterX = btnLeft + btnWidth * 0.5;
    prevCenterXRef.current = nextCenterX;

    setLens((prev) => {
      if (
        prev.visible &&
        prev.left === nextLeft &&
        prev.right === nextRight &&
        prev.centerX === nextCenterX
      ) {
        return prev;
      }
      return {
        left: nextLeft,
        right: nextRight,
        centerX: nextCenterX,
        visible: true,
        animate: allowAnimate && prev.visible && !reducedMotionRef.current,
      };
    });
  }, []);

  // Value-change effect: slides glass lens & triggers directional liquid stretch-bounce
  useLayoutEffect(() => {
    const valueChanged = prevValueRef.current !== value;
    const prevCenterX = prevCenterXRef.current;
    prevValueRef.current = value;
    measure(valueChanged);

    if (valueChanged && !reducedMotionRef.current) {
      setPressed(false);
      const wrap = lensWrapRef.current;
      const activeBtn = buttonRefs.current.get(value);
      const nextCenterX = activeBtn
        ? activeBtn.offsetLeft + activeBtn.offsetWidth * 0.5
        : prevCenterXRef.current;

      if (wrap && typeof wrap.animate === 'function') {
        if (nextCenterX !== null) {
          wrap.style.transformOrigin = `${nextCenterX.toFixed(1)}px 50%`;
        }
        const deltaX =
          prevCenterX !== null && nextCenterX !== null ? nextCenterX - prevCenterX : 0;
        const dir = deltaX === 0 ? 0 : Math.sign(deltaX);
        const leadPx = Math.min(2.2, Math.abs(deltaX) * 0.025);
        const reboundPx = leadPx * 0.32;

        if (dropletAnimRef.current) {
          dropletAnimRef.current.cancel();
        }
        try {
          dropletAnimRef.current = wrap.animate(
            [
              { transform: 'translate3d(0, 0, 0) scale(1, 1)' },
              {
                transform: `translate3d(${(dir * leadPx).toFixed(2)}px, 0, 0) scale(1.06, 0.955)`,
                offset: 0.36,
              },
              {
                transform: `translate3d(${(-dir * reboundPx).toFixed(2)}px, 0, 0) scale(0.992, 1.02)`,
                offset: 0.72,
              },
              { transform: 'translate3d(0, 0, 0) scale(1, 1)' },
            ],
            {
              duration: 320,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            }
          );
        } catch {
          // Ignore WAAPI fallback errors
        }
      }
    }
  }, [value, measure]);

  // Mount ResizeObserver ONCE per option count (0ms snap on resize/locale width shift
  // or delayed reveal inside Collapsible; never tears down or fires on value clicks)
  const optionCount = options.length;
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measure(false);
    });
    ro.observe(track);
    buttonRefs.current.forEach((btn) => ro.observe(btn));
    return () => ro.disconnect();
  }, [measure, optionCount]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      if (options.length <= 1) return;

      let step = 0;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        step = 1;
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        step = -1;
      } else if (event.key === 'Home') {
        event.preventDefault();
        const firstEnabled = options.find((opt) => !opt.disabled);
        if (firstEnabled) {
          onChange(firstEnabled.value);
          buttonRefs.current.get(firstEnabled.value)?.focus();
        }
        return;
      } else if (event.key === 'End') {
        event.preventDefault();
        const lastEnabled = [...options].reverse().find((opt) => !opt.disabled);
        if (lastEnabled) {
          onChange(lastEnabled.value);
          buttonRefs.current.get(lastEnabled.value)?.focus();
        }
        return;
      } else {
        return;
      }

      event.preventDefault();
      for (let offset = 1; offset <= options.length; offset += 1) {
        const nextIdx = (currentIndex + step * offset + options.length) % options.length;
        const candidate = options[nextIdx];
        if (!candidate.disabled) {
          onChange(candidate.value);
          buttonRefs.current.get(candidate.value)?.focus();
          return;
        }
      }
    },
    [onChange, options]
  );

  const isTabList = role === 'tablist';
  const sizeClasses =
    size === 'sm' ? 'h-7 px-2.5 text-[11px] gap-1' : 'h-8 px-3 text-[12px] gap-1.5';

  const clipValue = `inset(0px ${lens.right}px 0px ${lens.left}px round 9999px)`;
  const lensStyle: CSSProperties & { '--seg-l'?: string; '--seg-r'?: string } = {
    '--seg-l': `${lens.left}px`,
    '--seg-r': `${lens.right}px`,
    clipPath: clipValue,
    WebkitClipPath: clipValue,
    transition: lens.animate ? 'clip-path 320ms var(--spring-bouncy)' : 'none',
  };

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      title={title}
      className={[
        'apple-segmented relative inline-flex items-center select-none',
        fullWidth ? 'w-full' : 'shrink-0',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Floating Liquid Glass Droplet Wrapper (preserves outer drop-shadow & top/bottom rims) */}
      {lens.visible && (
        <span
          ref={lensWrapRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-[3px] inset-x-0"
          style={{
            filter: 'var(--lens-drop-shadow)',
            transformOrigin: `${lens.centerX.toFixed(1)}px 50%`,
            transform: pressed && !reducedMotion ? 'scale(0.988, 0.94)' : undefined,
            transition: reducedMotion
              ? 'none'
              : pressed
                ? 'transform 90ms var(--ease-exit)'
                : 'transform 320ms var(--spring-bouncy)',
          }}
        >
          <span
            className="apple-segmented-thumb pointer-events-none absolute inset-0 rounded-full"
            style={lensStyle}
          />
        </span>
      )}

      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              if (node) {
                buttonRefs.current.set(opt.value, node);
              } else {
                buttonRefs.current.delete(opt.value);
              }
            }}
            type="button"
            role={isTabList ? 'tab' : 'radio'}
            aria-selected={isTabList ? active : undefined}
            aria-checked={!isTabList ? active : undefined}
            aria-label={opt.ariaLabel}
            tabIndex={active ? 0 : -1}
            disabled={opt.disabled}
            title={opt.title}
            onPointerDown={() => {
              if (!opt.disabled && !reducedMotionRef.current) {
                setPressed(true);
              }
            }}
            onPointerUp={() => setPressed(false)}
            onPointerLeave={() => setPressed(false)}
            onPointerCancel={() => setPressed(false)}
            onBlur={() => setPressed(false)}
            onClick={() => {
              setPressed(false);
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={[
              'apple-press relative z-10 inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45',
              fullWidth ? 'flex-1' : '',
              sizeClasses,
              active
                ? 'font-semibold text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)]',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {opt.icon && <span className="inline-flex shrink-0 items-center">{opt.icon}</span>}
            <span>{opt.label}</span>
            {opt.badge && <span className="inline-flex shrink-0 items-center">{opt.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

export default SegmentedControl;
