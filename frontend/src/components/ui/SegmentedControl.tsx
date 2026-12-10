import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useReducedMotion } from '../../motion';
import { GlassLens } from './KitGlass';
import { useGlassReady } from './glassReady';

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

interface PillGeometry {
  left: number;
  width: number;
  visible: boolean;
  animate: boolean;
}

/**
 * Apple iOS 26 SegmentedControl backed by WebGL2 `<GlassLens dispersion={0} />`.
 * - Active option carries `<span data-glass-highlight />` painted with opaque `--lg-thumb-solid`
 *   (automatically hidden via `[data-glass-moving] [data-glass-highlight]` while WebGL2 slides).
 * - On Raspberry Pi 5 ARM, reduced-transparency, or before idle WebGL2 hydration, falls back to
 *   a zero-width-thrash `translate3d`-only CSS glide (`200ms cubic-bezier(0.2, 0, 0, 1)`).
 * - Consistent `font-medium` weight prevents `1-2px` horizontal jitter on selection change.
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
  const glassReady = useGlassReady();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());

  const valueRef = useRef<T>(value);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const prevValueRef = useRef<T>(value);
  valueRef.current = value;
  reducedMotionRef.current = reducedMotion;

  const [pill, setPill] = useState<PillGeometry>({
    left: 3,
    width: 0,
    visible: false,
    animate: false,
  });

  // Stable measure callback for CSS fallback glide (when WebGL2 is inactive / Pi 5 ARM)
  const measure = useCallback((allowAnimate: boolean) => {
    const track = trackRef.current;
    const activeBtn = buttonRefs.current.get(valueRef.current);
    if (!track || !activeBtn) {
      setPill((prev) => (prev.visible ? { ...prev, visible: false, animate: false } : prev));
      return;
    }

    const btnLeft = activeBtn.offsetLeft;
    const btnWidth = activeBtn.offsetWidth;
    if (track.clientWidth <= 0 || btnWidth <= 0) {
      return;
    }

    const nextLeft = Math.max(3, btnLeft);

    setPill((prev) => {
      if (prev.visible && prev.left === nextLeft && prev.width === btnWidth) {
        return prev;
      }
      return {
        left: nextLeft,
        width: btnWidth,
        visible: true,
        animate: allowAnimate && prev.visible && !reducedMotionRef.current,
      };
    });
  }, []);

  useLayoutEffect(() => {
    const valueChanged = prevValueRef.current !== value;
    prevValueRef.current = value;
    if (!glassReady && !reducedMotionRef.current) {
      measure(valueChanged);
    }
  }, [value, glassReady, measure]);

  // Mount ResizeObserver ONCE per option count while CSS fallback slider is active
  const optionCount = options.length;
  useLayoutEffect(() => {
    if (glassReady || reducedMotion) return;
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    measure(false);
    const ro = new ResizeObserver(() => {
      measure(false);
    });
    ro.observe(track);
    buttonRefs.current.forEach((btn) => ro.observe(btn));
    return () => ro.disconnect();
  }, [measure, optionCount, glassReady, reducedMotion]);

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

  // Compositor-only translate3d glide when WebGL2 GlassLens is inactive (0 width animation thrash)
  const useFallbackSlider = !glassReady && !reducedMotion && pill.visible;
  const fallbackStyle: CSSProperties = {
    width: `${pill.width}px`,
    transform: `translate3d(${pill.left}px, 0, 0)`,
    transition: pill.animate ? 'transform 200ms cubic-bezier(0.2, 0, 0, 1)' : 'none',
  };

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      title={title}
      data-glass-host=""
      className={[
        'apple-segmented relative isolate inline-flex items-center select-none',
        fullWidth ? 'w-full' : 'shrink-0',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Progressive WebGL2 Liquid Glass sliding lens (zero rainbow dispersion) */}
      <GlassLens value={value} dispersion={0} />

      {/* Pi 5 / non-WebGL2 fallback: compositor-only translate3d pill (0 width transition) */}
      {useFallbackSlider && (
        <span
          aria-hidden="true"
          className="apple-segmented-thumb pointer-events-none absolute top-[3px] bottom-[3px] left-0 z-[1] rounded-full bg-[var(--lg-thumb-solid)]"
          style={fallbackStyle}
        />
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
            onClick={() => {
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={[
              'relative z-10 inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full font-medium transition-[color,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45',
              fullWidth ? 'flex-1' : '',
              sizeClasses,
              active
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)]',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {active && (
              <span
                aria-hidden="true"
                data-glass-highlight=""
                className={[
                  'apple-segmented-thumb pointer-events-none absolute inset-0 rounded-[inherit] bg-[var(--lg-thumb-solid)]',
                  useFallbackSlider ? 'opacity-0' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              />
            )}
            <span className="relative z-20 inline-flex items-center gap-[inherit]">
              {opt.icon && <span className="inline-flex shrink-0 items-center">{opt.icon}</span>}
              <span>{opt.label}</span>
              {opt.badge && <span className="inline-flex shrink-0 items-center">{opt.badge}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export default SegmentedControl;
