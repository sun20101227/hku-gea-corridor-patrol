import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLiquidGlassSheen, useModalFocusTrap, useReducedMotion } from '../../motion';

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
  const sheen = useLiquidGlassSheen<HTMLDivElement>();

  const setDialogNode = useCallback(
    (node: HTMLDivElement | null) => {
      dialogRef.current = node;
      sheen.ref.current = node;
    },
    [sheen.ref]
  );

  const [mounted, setMounted] = useState(open);
  const [exiting, setExiting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const lastShakeKeyRef = useRef(shakeKey);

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

  useEffect(() => {
    if (shakeKey === lastShakeKeyRef.current) return;
    lastShakeKeyRef.current = shakeKey;
    if (shakeKey <= 0 || reducedMotion) return;
    setShaking(true);
    const timer = window.setTimeout(() => setShaking(false), 360);
    return () => window.clearTimeout(timer);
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
      {/* Zero-blur tinted scrim (keeps Pi 5 strictly <= 1 blur/pixel) */}
      <div
        aria-hidden="true"
        onClick={closeOnBackdrop ? onClose : undefined}
        className={`absolute inset-0 bg-[var(--surface-scrim)] ${
          exiting ? 'modal-backdrop-exit' : 'modal-backdrop-enter'
        }`}
      />

      {/* Liquid Glass Continuous Squircle Dialog with 440ms elastic Apple Sheet bloom & pointer-reactive crystal rim */}
      <div
        ref={setDialogNode}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabelledBy ? undefined : ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={-1}
        onPointerMove={sheen.onPointerMove}
        onPointerLeave={sheen.onPointerLeave}
        className={[
          'glass-elevated liquid-glass-interactive squircle-modal relative z-10 flex max-h-[min(92dvh,760px)] w-full flex-col overflow-hidden text-[var(--text-primary)] outline-none',
          maxWidthClass,
          exiting ? 'modal-panel-exit' : 'modal-panel-enter',
          shaking ? 'animate-shake' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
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
    </div>,
    document.body
  );
}

export default ModalShell;
