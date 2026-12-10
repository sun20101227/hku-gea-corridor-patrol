import type { ReactNode } from 'react';

export interface CollapsibleProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  innerClassName?: string;
  id?: string;
  ariaLabel?: string;
}

/**
 * Pure CSS grid-template-rows (0fr -> 1fr) accordion with `contain: layout style`
 * and smooth `--spring-gentle` timing. Sets `inert` when closed so keyboard Tab
 * skips hidden controls.
 */
export function Collapsible({
  open,
  children,
  className = '',
  innerClassName = '',
  id,
  ariaLabel,
}: CollapsibleProps) {
  return (
    <div
      id={id}
      aria-label={ariaLabel}
      aria-hidden={!open}
      inert={!open ? true : undefined}
      data-open={open ? 'true' : 'false'}
      className={['collapsible-grid', className].filter(Boolean).join(' ')}
    >
      <div className={['collapsible-inner', innerClassName].filter(Boolean).join(' ')}>
        {children}
      </div>
    </div>
  );
}

export default Collapsible;
