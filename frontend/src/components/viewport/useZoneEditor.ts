import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { localizeBackendError, type Locale } from '../../i18n';
import { clamp, DEFAULT_ZONE, MIN_ZONE_SPAN, round3, type ZoneTuple } from '../../lib';
import { isAnyModalOpen } from '../../motion';
import type { ActionResult } from '../../types/sentinel';

export type DragHandle = 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e' | 'move';

const MIN_BOUND = 0.02;
const MAX_BOUND = 0.98;

interface DragSession {
  handle: DragHandle;
  startClientX: number;
  startClientY: number;
  startZone: ZoneTuple;
  width: number;
  height: number;
}

export interface UseZoneEditorParams {
  apertureRef: RefObject<HTMLDivElement | null>;
  activeSpotId: string;
  savedZone: ZoneTuple;
  patrolRunning: boolean;
  isWriteLocked: boolean;
  locale: Locale;
  openSignIn: (reason?: string, onSuccessRetry?: () => void) => void;
  onTogglePatrol?: (running: boolean) => Promise<ActionResult | void> | ActionResult | void;
  onUpdateZone?: (
    spotId: string,
    zone: ZoneTuple
  ) => Promise<ActionResult | void> | ActionResult | void;
  onEditingZoneChange?: (editing: boolean) => void;
}

export interface UseZoneEditorResult {
  isEditing: boolean;
  draftZone: ZoneTuple | null;
  isDragging: boolean;
  saving: boolean;
  savedFeedback: boolean;
  errorMessage: string | null;
  areaPct: number;
  startEdit: () => void;
  cancelEdit: () => void;
  resetDraft: () => void;
  saveZone: () => Promise<void>;
  handlePointerDown: (handle: DragHandle) => (event: PointerEvent<HTMLElement>) => void;
  handlePointerMove: (event: PointerEvent<HTMLElement>) => void;
  handlePointerUp: (event: PointerEvent<HTMLElement>) => void;
  handleKeyDown: (handle: DragHandle) => (event: KeyboardEvent<HTMLElement>) => void;
}

function normalizeZone(zone: ZoneTuple): ZoneTuple {
  return [round3(zone[0]), round3(zone[1]), round3(zone[2]), round3(zone[3])];
}

function applyDeltaToZone(start: ZoneTuple, handle: DragHandle, dx: number, dy: number): ZoneTuple {
  let [x1, y1, x2, y2] = start;

  if (handle === 'move') {
    const spanX = x2 - x1;
    const spanY = y2 - y1;
    const nextX1 = clamp(x1 + dx, MIN_BOUND, Math.max(MIN_BOUND, MAX_BOUND - spanX));
    const nextY1 = clamp(y1 + dy, MIN_BOUND, Math.max(MIN_BOUND, MAX_BOUND - spanY));
    return [nextX1, nextY1, nextX1 + spanX, nextY1 + spanY];
  }

  if (handle === 'nw' || handle === 'sw' || handle === 'w') {
    x1 = clamp(x1 + dx, MIN_BOUND, x2 - MIN_ZONE_SPAN);
  }
  if (handle === 'ne' || handle === 'se' || handle === 'e') {
    x2 = clamp(x2 + dx, x1 + MIN_ZONE_SPAN, MAX_BOUND);
  }
  if (handle === 'nw' || handle === 'ne' || handle === 'n') {
    y1 = clamp(y1 + dy, MIN_BOUND, y2 - MIN_ZONE_SPAN);
  }
  if (handle === 'sw' || handle === 'se' || handle === 's') {
    y2 = clamp(y2 + dy, y1 + MIN_ZONE_SPAN, MAX_BOUND);
  }

  return [x1, y1, x2, y2];
}

export function useZoneEditor({
  apertureRef,
  activeSpotId,
  savedZone,
  patrolRunning,
  isWriteLocked,
  locale,
  openSignIn,
  onTogglePatrol,
  onUpdateZone,
  onEditingZoneChange,
}: UseZoneEditorParams): UseZoneEditorResult {
  const [isEditing, setIsEditing] = useState(false);
  const [draftZone, setDraftZone] = useState<ZoneTuple | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const dragSessionRef = useRef<DragSession | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  // Notify parent cleanly so App.tsx can suppress global hotkeys during ROI editing
  useEffect(() => {
    onEditingZoneChange?.(isEditing);
  }, [isEditing, onEditingZoneChange]);

  useEffect(() => {
    return () => {
      onEditingZoneChange?.(false);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, [onEditingZoneChange]);

  // Reset edit session if active spot switches underneath
  useEffect(() => {
    setIsEditing(false);
    setDraftZone(null);
    setIsDragging(false);
    setErrorMessage(null);
    dragSessionRef.current = null;
  }, [activeSpotId]);

  const enterEditMode = useCallback(() => {
    if (patrolRunning && onTogglePatrol) {
      void onTogglePatrol(false);
    }
    setErrorMessage(null);
    setDraftZone([...savedZone] as ZoneTuple);
    setIsEditing(true);
  }, [onTogglePatrol, patrolRunning, savedZone]);

  const startEdit = useCallback(() => {
    if (isWriteLocked) {
      openSignIn(
        locale === 'zh'
          ? '请先登录管理员账号以调整安全区'
          : 'Sign in as admin to edit the safety zone',
        enterEditMode
      );
      return;
    }
    enterEditMode();
  }, [enterEditMode, isWriteLocked, locale, openSignIn]);

  const cancelEdit = useCallback(() => {
    setIsEditing(false);
    setDraftZone(null);
    setIsDragging(false);
    setErrorMessage(null);
    dragSessionRef.current = null;
  }, []);

  const resetDraft = useCallback(() => {
    setErrorMessage(null);
    setDraftZone([...DEFAULT_ZONE] as ZoneTuple);
  }, []);

  const saveZone = useCallback(async () => {
    if (!draftZone || saving) return;

    if (isWriteLocked) {
      openSignIn(
        locale === 'zh'
          ? '请先登录管理员账号以保存安全区'
          : 'Sign in as admin to save the safety zone'
      );
      return;
    }

    const normalized = normalizeZone(draftZone);
    if (!onUpdateZone) {
      setIsEditing(false);
      setDraftZone(null);
      return;
    }

    setSaving(true);
    setErrorMessage(null);
    try {
      const res = await onUpdateZone(activeSpotId, normalized);
      if (res && !res.ok) {
        // Preserve draftZone so operator never loses their work on error
        if (res.error?.status !== 401) {
          setErrorMessage(localizeBackendError(res.error, locale));
        }
        return;
      }

      setIsEditing(false);
      setDraftZone(null);
      setSavedFeedback(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        setSavedFeedback(false);
        savedTimerRef.current = null;
      }, 1800);
    } catch (err) {
      setErrorMessage(
        localizeBackendError(err instanceof Error ? err.message : null, locale)
      );
    } finally {
      setSaving(false);
    }
  }, [activeSpotId, draftZone, isWriteLocked, locale, onUpdateZone, openSignIn, saving]);

  // Capture-phase Escape/Enter handling: prevents Escape from also exiting Stage Mode!
  useEffect(() => {
    if (!isEditing) return;

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isAnyModalOpen()) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        cancelEdit();
        return;
      }

      if (event.key === 'Enter') {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'BUTTON' ||
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA')
        ) {
          // Let focused handle buttons save on Enter, but let control bar buttons trigger themselves
          if (!apertureRef.current?.contains(target)) {
            return;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        void saveZone();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [apertureRef, cancelEdit, isEditing, saveZone]);

  const handlePointerDown = useCallback(
    (handle: DragHandle) => (event: PointerEvent<HTMLElement>) => {
      if (!draftZone || !apertureRef.current) return;
      event.preventDefault();
      event.stopPropagation();

      const rect = apertureRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      setErrorMessage(null);
      dragSessionRef.current = {
        handle,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startZone: [...draftZone] as ZoneTuple,
        width: rect.width,
        height: rect.height,
      };
      setIsDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [apertureRef, draftZone]
  );

  const handlePointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    const session = dragSessionRef.current;
    if (!session) return;
    event.preventDefault();

    const dx = (event.clientX - session.startClientX) / session.width;
    const dy = (event.clientY - session.startClientY) / session.height;
    setDraftZone(applyDeltaToZone(session.startZone, session.handle, dx, dy));
  }, []);

  const handlePointerUp = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!dragSessionRef.current) return;
    dragSessionRef.current = null;
    setIsDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleKeyDown = useCallback(
    (handle: DragHandle) => (event: KeyboardEvent<HTMLElement>) => {
      if (!draftZone) return;
      const step = event.shiftKey ? 0.0025 : 0.01;
      let dx = 0;
      let dy = 0;

      if (event.key === 'ArrowLeft') dx = -step;
      else if (event.key === 'ArrowRight') dx = step;
      else if (event.key === 'ArrowUp') dy = -step;
      else if (event.key === 'ArrowDown') dy = step;
      else return;

      event.preventDefault();
      event.stopPropagation();
      setErrorMessage(null);
      setDraftZone((prev) => (prev ? applyDeltaToZone(prev, handle, dx, dy) : prev));
    },
    [draftZone]
  );

  const areaPct = useMemo(() => {
    const z = draftZone ?? savedZone;
    return Math.max(0, (z[2] - z[0]) * (z[3] - z[1]) * 100);
  }, [draftZone, savedZone]);

  return {
    isEditing,
    draftZone,
    isDragging,
    saving,
    savedFeedback,
    errorMessage,
    areaPct,
    startEdit,
    cancelEdit,
    resetDraft,
    saveZone,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleKeyDown,
  };
}
