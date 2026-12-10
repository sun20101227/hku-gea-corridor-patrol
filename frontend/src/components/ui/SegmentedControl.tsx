import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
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

interface ThumbRect {
  left: number;
  width: number;
  visible: boolean;
}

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
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const hasMeasuredRef = useRef(false);

  const [thumb, setThumb] = useState<ThumbRect>({ left: 0, width: 0, visible: false });
  const [animateThumb, setAnimateThumb] = useState(false);

  const measure = useCallback(() => {
    const activeBtn = buttonRefs.current.get(value);
    if (!activeBtn) {
      setThumb((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    setThumb((prev) => {
      if (prev.visible && prev.left === left && prev.width === width) {
        return prev;
      }
      return { left, width, visible: width > 0 };
    });
    if (!hasMeasuredRef.current && width > 0) {
      hasMeasuredRef.current = true;
      window.requestAnimationFrame(() => setAnimateThumb(true));
    }
  }, [value]);

  useLayoutEffect(() => {
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(track);
    buttonRefs.current.forEach((btn) => ro.observe(btn));
    return () => ro.disconnect();
  }, [measure, options]);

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
      {/* Spring-sliding active indicator thumb (compositor translate3d) */}
      {thumb.visible && (
        <span
          aria-hidden="true"
          className="apple-segmented-thumb pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-full"
          style={{
            width: `${thumb.width}px`,
            transform: `translate3d(${thumb.left}px, 0, 0)`,
            transition:
              animateThumb && !reducedMotion
                ? 'transform 260ms var(--spring-snappy), width 260ms var(--spring-snappy)'
                : 'none',
          }}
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
              'motion-press relative z-10 inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-full font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--sem-brand-solid)] disabled:cursor-not-allowed disabled:opacity-45',
              fullWidth ? 'flex-1' : '',
              sizeClasses,
              active
                ? 'font-semibold text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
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
