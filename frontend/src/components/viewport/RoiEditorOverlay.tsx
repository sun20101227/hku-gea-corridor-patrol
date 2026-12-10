import { memo, type KeyboardEvent, type PointerEvent } from 'react';
import { useLocale } from '../../i18n';
import type { ZoneTuple } from '../../lib';
import type { DragHandle } from './useZoneEditor';

export interface RoiEditorOverlayProps {
  draftZone: ZoneTuple;
  savedZone: ZoneTuple;
  isDragging: boolean;
  onPointerDown: (handle: DragHandle) => (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onKeyDown: (handle: DragHandle) => (event: KeyboardEvent<HTMLElement>) => void;
}

interface CornerSpec {
  id: 'nw' | 'ne' | 'sw' | 'se';
  pos: string;
  cursor: string;
  zhLabel: string;
  enLabel: string;
  bracketClass: string;
}

interface EdgeSpec {
  id: 'n' | 's' | 'w' | 'e';
  pos: string;
  cursor: string;
  zhLabel: string;
  enLabel: string;
  barClass: string;
}

const CORNER_HANDLES: ReadonlyArray<CornerSpec> = [
  {
    id: 'nw',
    pos: '-left-[22px] -top-[22px]',
    cursor: 'cursor-nwse-resize',
    zhLabel: '安全区左上角（方向键微调）',
    enLabel: 'Top-left zone corner (arrow keys to nudge)',
    bracketClass: 'border-l-[3px] border-t-[3px] rounded-tl-[5px] translate-x-[5px] translate-y-[5px]',
  },
  {
    id: 'ne',
    pos: '-right-[22px] -top-[22px]',
    cursor: 'cursor-nesw-resize',
    zhLabel: '安全区右上角（方向键微调）',
    enLabel: 'Top-right zone corner (arrow keys to nudge)',
    bracketClass: 'border-r-[3px] border-t-[3px] rounded-tr-[5px] -translate-x-[5px] translate-y-[5px]',
  },
  {
    id: 'sw',
    pos: '-bottom-[22px] -left-[22px]',
    cursor: 'cursor-nesw-resize',
    zhLabel: '安全区左下角（方向键微调）',
    enLabel: 'Bottom-left zone corner (arrow keys to nudge)',
    bracketClass: 'border-b-[3px] border-l-[3px] rounded-bl-[5px] translate-x-[5px] -translate-y-[5px]',
  },
  {
    id: 'se',
    pos: '-bottom-[22px] -right-[22px]',
    cursor: 'cursor-nwse-resize',
    zhLabel: '安全区右下角（方向键微调）',
    enLabel: 'Bottom-right zone corner (arrow keys to nudge)',
    bracketClass: 'border-b-[3px] border-r-[3px] rounded-br-[5px] -translate-x-[5px] -translate-y-[5px]',
  },
];

const EDGE_HANDLES: ReadonlyArray<EdgeSpec> = [
  {
    id: 'n',
    pos: 'left-1/2 -top-[22px] -translate-x-1/2',
    cursor: 'cursor-ns-resize',
    zhLabel: '安全区上边中点（上下方向键微调）',
    enLabel: 'Top zone edge (up/down arrow keys to nudge)',
    barClass: 'h-[4px] w-7 rounded-full',
  },
  {
    id: 's',
    pos: 'left-1/2 -bottom-[22px] -translate-x-1/2',
    cursor: 'cursor-ns-resize',
    zhLabel: '安全区下边中点（上下方向键微调）',
    enLabel: 'Bottom zone edge (up/down arrow keys to nudge)',
    barClass: 'h-[4px] w-7 rounded-full',
  },
  {
    id: 'w',
    pos: '-left-[22px] top-1/2 -translate-y-1/2',
    cursor: 'cursor-ew-resize',
    zhLabel: '安全区左边中点（左右方向键微调）',
    enLabel: 'Left zone edge (left/right arrow keys to nudge)',
    barClass: 'h-7 w-[4px] rounded-full',
  },
  {
    id: 'e',
    pos: '-right-[22px] top-1/2 -translate-y-1/2',
    cursor: 'cursor-ew-resize',
    zhLabel: '安全区右边中点（左右方向键微调）',
    enLabel: 'Right zone edge (left/right arrow keys to nudge)',
    barClass: 'h-7 w-[4px] rounded-full',
  },
];

function zonesDiffer(a: ZoneTuple, b: ZoneTuple): boolean {
  return (
    Math.abs(a[0] - b[0]) > 0.002 ||
    Math.abs(a[1] - b[1]) > 0.002 ||
    Math.abs(a[2] - b[2]) > 0.002 ||
    Math.abs(a[3] - b[3]) > 0.002
  );
}

/**
 * Precision Optical ROI Editor aligned 1:1 to the uncropped 4:3 optical aperture.
 * Save/Reset/Cancel controls live in `ViewportControlBar` so `sw`/`se` handles
 * are never occluded near the bottom edge of the frame.
 */
export const RoiEditorOverlay = memo(function RoiEditorOverlay({
  draftZone,
  savedZone,
  isDragging,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onKeyDown,
}: RoiEditorOverlayProps) {
  const { t } = useLocale();
  const showGhost = zonesDiffer(draftZone, savedZone);

  return (
    <div className="modal-backdrop-enter absolute inset-0 z-20 select-none">
      {/* Soft 4-quadrant exterior scrim framing the editable Safety Zone */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 bg-black/45"
        style={{ height: `${draftZone[1] * 100}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/45"
        style={{ height: `${(1 - draftZone[3]) * 100}%` }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-0 bg-black/45"
        style={{
          top: `${draftZone[1] * 100}%`,
          height: `${(draftZone[3] - draftZone[1]) * 100}%`,
          width: `${draftZone[0] * 100}%`,
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bg-black/45"
        style={{
          top: `${draftZone[1] * 100}%`,
          height: `${(draftZone[3] - draftZone[1]) * 100}%`,
          width: `${(1 - draftZone[2]) * 100}%`,
        }}
      />

      {/* Dashed ghost outline of original saved zone for instant visual diff */}
      {showGhost && (
        <div
          aria-hidden="true"
          style={{
            left: `${savedZone[0] * 100}%`,
            top: `${savedZone[1] * 100}%`,
            width: `${(savedZone[2] - savedZone[0]) * 100}%`,
            height: `${(savedZone[3] - savedZone[1]) * 100}%`,
          }}
          className="pointer-events-none absolute rounded-[10px] border border-dashed border-white/55"
        />
      )}

      {/* Draggable Active Safety Zone Frame */}
      <div
        role="group"
        tabIndex={0}
        aria-label={t(
          '安全区框选区域（拖动移动，方向键微调 1%，按住 Shift 微调 0.25%）',
          'Safety zone frame (drag to move, arrow keys nudge 1%, Shift+arrow 0.25%)'
        )}
        onPointerDown={onPointerDown('move')}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown('move')}
        style={{
          left: `${draftZone[0] * 100}%`,
          top: `${draftZone[1] * 100}%`,
          width: `${(draftZone[2] - draftZone[0]) * 100}%`,
          height: `${(draftZone[3] - draftZone[1]) * 100}%`,
        }}
        className={`absolute touch-none rounded-[10px] border-2 border-[#0A84FF] bg-[#0A84FF]/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        {/* Subtle optical rule-of-thirds gridlines */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[8px]"
        >
          <div className="absolute inset-y-0 left-1/3 w-px bg-white/20" />
          <div className="absolute inset-y-0 left-2/3 w-px bg-white/20" />
          <div className="absolute inset-x-0 top-1/3 h-px bg-white/20" />
          <div className="absolute inset-x-0 top-2/3 h-px bg-white/20" />
        </div>

        {/* 4× 44×44px Hit-Target L-Bracket Corner Handles */}
        {CORNER_HANDLES.map((corner) => (
          <button
            key={corner.id}
            type="button"
            aria-label={t(corner.zhLabel, corner.enLabel)}
            onPointerDown={onPointerDown(corner.id)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown(corner.id)}
            className={`group absolute ${corner.pos} ${corner.cursor} flex h-11 w-11 touch-none items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-white`}
          >
            <span
              className={`h-4 w-4 border-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.65)] transition-transform duration-150 group-hover:scale-110 ${corner.bracketClass}`}
            />
          </button>
        ))}

        {/* 4× 44×44px Hit-Target Edge Midpoint Handles */}
        {EDGE_HANDLES.map((edge) => (
          <button
            key={edge.id}
            type="button"
            aria-label={t(edge.zhLabel, edge.enLabel)}
            onPointerDown={onPointerDown(edge.id)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown(edge.id)}
            className={`group absolute ${edge.pos} ${edge.cursor} flex h-11 w-11 touch-none items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-6px] focus-visible:outline-white`}
          >
            <span
              className={`bg-white shadow-[0_1px_4px_rgba(0,0,0,0.6)] ring-1 ring-[#0A84FF] transition-transform duration-150 group-hover:scale-110 ${edge.barClass}`}
            />
          </button>
        ))}
      </div>
    </div>
  );
});

export default RoiEditorOverlay;
