import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap, useReducedMotion } from '../../motion';
import { KitGlass } from './KitGlass';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  zIndex?: 50 | 70;
  title?: ReactNode;
  ariaLabel: string;
  ariaLabelledBy?: string;
  maxWidthClass?: string;
  shakeKey?: number;
  initialFocusRef?: RefObject<HTMLElement | null>;
  closeOnBackdrop?: boolean;
  header?: ReactNode;
  footer?: ReactNode;
  bodyClassName?: string;
  className?: string;
  children: ReactNode;
}

const EXIT_DURATION_MS = 180;

export function ModalShell({
  open,
  onClose,
  zIndex = 50,
  title,
  ariaLabel,
  ariaLabelledBy,
  maxWidthClass = 'max-w-[540px]',
  shakeKey = 0,
  initialFocusRef,
  closeOnBackdrop = true,
  header,
  footer,
  bodyClassName = 'px-5 py-4',
  className = '',
  children,
}: ModalShellProps) {
  const reducedMotion = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const shakeAnimRef = useRef<Animation | null>(null);

  const [mounted, setMounted] = useState(open);
  const [exiting, setExiting] = useState(false);
  const lastShakeKeyRef = useRef(shakeKey);

  useEffect(() => {
    return () => {
      shakeAnimRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setExiting(false);
      return;
    }
    if (!mounted) return;
    if (reducedMotion) {
      setMounted(false);
      setExiting(false);
      return;
    }
    setExiting(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setExiting(false);
    }, EXIT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [open, mounted, reducedMotion]);

  // Run validation shake via WAAPI directly so `.modal-panel-enter` never toggles or replays
  useEffect(() => {
    if (shakeKey === lastShakeKeyRef.current) return;
    lastShakeKeyRef.current = shakeKey;
    if (shakeKey <= 0 || reducedMotion) return;
    const el = dialogRef.current;
    if (!el || typeof el.animate !== 'function') return;
    shakeAnimRef.current?.cancel();
    try {
      shakeAnimRef.current = el.animate(
        [
          { transform: 'translate3d(0, 0, 0)' },
          { transform: 'translate3d(-6px, 0, 0)', offset: 0.18 },
          { transform: 'translate3d(5px, 0, 0)', offset: 0.36 },
          { transform: 'translate3d(-4px, 0, 0)', offset: 0.54 },
          { transform: 'translate3d(3px, 0, 0)', offset: 0.72 },
          { transform: 'translate3d(-1px, 0, 0)', offset: 0.88 },
          { transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 320, easing: 'ease-in-out' }
      );
    } catch {
      // Gracefully ignore WAAPI errors in restricted environments
    }
  }, [shakeKey, reducedMotion]);

  useModalFocusTrap(open, dialogRef, {
    initialFocusRef,
    onEscape: onClose,
  });

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  const zClass = zIndex === 70 ? 'z-[70]' : 'z-50';

  return createPortal(
    <div
      className={`fixed inset-0 ${zClass} flex items-center justify-center p-3 sm:p-4`}
      role="presentation"
    >
      {/* Zero-blur tinted scrim sibling */}
      <div
        aria-hidden="true"
        onClick={closeOnBackdrop ? onClose : undefined}
        className={`modal-scrim absolute inset-0 bg-[var(--surface-scrim)] ${
          exiting ? 'modal-backdrop-exit' : 'modal-backdrop-enter'
        }`}
      />

      {/* Calm Weighted Liquid Glass Dialog Sheet (no overflow-hidden on host so WebGL2 shadow isn't clipped) */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabelledBy ? undefined : ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={-1}
        data-glass="panel"
        data-glass-host=""
        className={[
          'glass-elevated squircle-modal relative z-10 flex max-h-[min(92dvh,760px)] w-full flex-col text-[var(--text-primary)] outline-none',
          maxWidthClass,
          exiting ? 'modal-panel-exit' : 'modal-panel-enter',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <KitGlass kind="panel" />

        <div className="relative z-10 flex min-h-0 max-h-[inherit] flex-1 flex-col overflow-hidden rounded-[inherit] squircle-modal">
          {header ? (
            <div className="shrink-0">{header}</div>
          ) : title ? (
            <div className="shrink-0 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <h2 className="text-[15px] font-semibold tracking-[var(--track-head)] text-[var(--text-primary)]">
                {title}
              </h2>
            </div>
          ) : null}

          <div className={`apple-scroll-clean flex-1 overflow-y-auto ${bodyClassName}`}>
            {children}
          </div>

          {footer && <div className="shrink-0">{footer}</div>}
        </div>
      </div>
    </div>,
    document.body
  );
}

export default ModalShell;
