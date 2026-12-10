import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RefreshCw, VideoOff } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { localizeBackendError, useLocale } from '../i18n';
import { DEFAULT_ZONE, type ZoneTuple } from '../lib';
import { useReducedMotion } from '../motion';
import type {
  ActionResult,
  OverlayMode,
  SentinelState,
  SimScenario,
} from '../types/sentinel';
import { RoiEditorOverlay } from './viewport/RoiEditorOverlay';
import { ScenarioDock } from './viewport/ScenarioDock';
import {
  formatSpotMatchChip,
  getActiveTopItem,
  getToneTokens,
  resolveStatusPresentation,
} from './viewport/statusPresentation';
import { useZoneEditor } from './viewport/useZoneEditor';
import { ViewportControlBar } from './viewport/ViewportControlBar';
import { ViewportHeaderRail } from './viewport/ViewportHeaderRail';
import { ViewportTelemetryRail } from './viewport/ViewportTelemetryRail';

const LazyCorridorCanvas = lazy(() => import('./CorridorCanvas'));

export interface VisionViewportProps {
  data: SentinelState;
  streamUrl: string | null;
  overlay: OverlayMode;
  onOverlayChange: (m: OverlayMode) => void;
  projectorMode: boolean;
  onCaptureRef: () => Promise<ActionResult | void> | ActionResult | void;
  onSelectScenario: (s: SimScenario) => Promise<ActionResult | void> | ActionResult | void;
  onUpdateZone?: (
    spotId: string,
    zone: [number, number, number, number]
  ) => Promise<ActionResult | void> | ActionResult | void;
  onGotoPreset?: (id: string) => Promise<ActionResult | void> | ActionResult | void;
  onTogglePatrol?: (running: boolean) => Promise<ActionResult | void> | ActionResult | void;
  onAdvanceRound?: () => Promise<ActionResult | void> | ActionResult | void;
  onEditingZoneChange?: (editing: boolean) => void;
}

function buildEffectiveStreamUrl(
  baseUrl: string | null,
  forceRawOverlay: boolean,
  retryNonce: number
): string | null {
  if (!baseUrl) return null;

  let next = baseUrl;
  if (forceRawOverlay) {
    if (/[?&]overlay=[^&]*/.test(next)) {
      next = next.replace(/([?&]overlay=)[^&]*/, '$1raw');
    } else {
      next = `${next}${next.includes('?') ? '&' : '?'}overlay=raw`;
    }
  }

  if (retryNonce > 0) {
    next = `${next}${next.includes('?') ? '&' : '?'}_r=${retryNonce}`;
  }
  return next;
}

export const VisionViewport = memo(function VisionViewport({
  data,
  streamUrl,
  overlay,
  onOverlayChange,
  projectorMode,
  onCaptureRef,
  onSelectScenario,
  onUpdateZone,
  onGotoPreset,
  onTogglePatrol,
  onAdvanceRound,
  onEditingZoneChange,
}: VisionViewportProps) {
  const { locale, t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const reducedMotion = useReducedMotion();

  const apertureRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const shutterTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);

  const [captureFlash, setCaptureFlash] = useState(0);
  const [capturingRef, setCapturingRef] = useState(false);
  const [capturedFeedback, setCapturedFeedback] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [shutterVisible, setShutterVisible] = useState(false);

  const [advancingRound, setAdvancingRound] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [streamRetryNonce, setStreamRetryNonce] = useState(0);

  const activeSpot = useMemo(
    () => data.presets.find((p) => p.id === data.active_spot_id) ?? data.presets[0] ?? null,
    [data.presets, data.active_spot_id]
  );

  const nextSpot = useMemo(() => {
    if (!data.next_spot_id) return null;
    return data.presets.find((p) => p.id === data.next_spot_id) ?? null;
  }, [data.next_spot_id, data.presets]);

  const activeTopItem = useMemo(() => getActiveTopItem(data), [data]);
  const activeSpotZone: ZoneTuple = activeSpot?.zone ?? DEFAULT_ZONE;
  const patrolRound = Math.max(1, data.patrol_round ?? 1);

  const zoneEditor = useZoneEditor({
    apertureRef,
    activeSpotId: data.active_spot_id,
    savedZone: activeSpotZone,
    patrolRunning: data.patrol_running,
    isWriteLocked,
    locale,
    openSignIn,
    onTogglePatrol,
    onUpdateZone,
    onEditingZoneChange,
  });

  const statusUI = useMemo(
    () => resolveStatusPresentation(data, activeTopItem, locale),
    [data, activeTopItem, locale]
  );

  const spotMatchChip = useMemo(
    () => formatSpotMatchChip(data.spot_match, data.v3_state, activeSpot?.aruco_id, locale),
    [data.spot_match, data.v3_state, activeSpot?.aruco_id, locale]
  );

  const toneTokens = getToneTokens(statusUI.tone);

  // Auto-switch MJPEG to `overlay=raw` while ROI editor is open (eliminates double ROI boxes)
  const effectiveStreamSrc = useMemo(
    () => buildEffectiveStreamUrl(streamUrl, zoneEditor.isEditing, streamRetryNonce),
    [streamUrl, zoneEditor.isEditing, streamRetryNonce]
  );

  // Reset MJPEG error cleanly whenever URL or overlay changes
  useEffect(() => {
    setStreamError(false);
  }, [streamUrl, overlay, zoneEditor.isEditing, streamRetryNonce]);

  // Preserve 2.5s MJPEG auto-reconnect until live frames resume
  useEffect(() => {
    if (!streamError || !effectiveStreamSrc) return;
    const timerId = window.setInterval(() => {
      setStreamError(false);
      setStreamRetryNonce((n) => n + 1);
    }, 2500);
    return () => window.clearInterval(timerId);
  }, [streamError, effectiveStreamSrc]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      if (shutterTimerRef.current !== null) window.clearTimeout(shutterTimerRef.current);
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  const triggerShutterSuccess = useCallback(() => {
    setCapturedFeedback(true);
    if (!reducedMotion) {
      setCaptureFlash((n) => n + 1);
      setShutterVisible(true);
      if (shutterTimerRef.current !== null) window.clearTimeout(shutterTimerRef.current);
      shutterTimerRef.current = window.setTimeout(() => {
        setShutterVisible(false);
        shutterTimerRef.current = null;
      }, 220);
    }

    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      setCapturedFeedback(false);
      feedbackTimerRef.current = null;
    }, 1800);
  }, [reducedMotion]);

  const showCaptureError = useCallback((message: string) => {
    setCaptureError(message);
    if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      setCaptureError(null);
      errorTimerRef.current = null;
    }, 4500);
  }, []);

  const executeCaptureRef = useCallback(async () => {
    if (capturingRef) return;
    setCapturingRef(true);
    setCaptureError(null);
    try {
      const res = await onCaptureRef();
      if (res && !res.ok) {
        if (res.error?.status !== 401) {
          showCaptureError(localizeBackendError(res.error, locale));
        }
        return;
      }
      triggerShutterSuccess();
    } catch (err) {
      showCaptureError(localizeBackendError(err instanceof Error ? err.message : null, locale));
    } finally {
      setCapturingRef(false);
    }
  }, [capturingRef, locale, onCaptureRef, showCaptureError, triggerShutterSuccess]);

  const handleCaptureClick = useCallback(() => {
    if (isWriteLocked) {
      openSignIn(
        locale === 'zh'
          ? '请先登录管理员账号以采集基准图'
          : 'Sign in as admin to capture a baseline reference',
        () => void executeCaptureRef()
      );
      return;
    }
    void executeCaptureRef();
  }, [executeCaptureRef, isWriteLocked, locale, openSignIn]);

  const executeAdvanceRound = useCallback(async () => {
    if (!onAdvanceRound || advancingRound) return;
    setAdvancingRound(true);
    try {
      await onAdvanceRound();
    } finally {
      setAdvancingRound(false);
    }
  }, [advancingRound, onAdvanceRound]);

  const handleAdvanceRoundClick = useCallback(() => {
    if (!onAdvanceRound) return;
    if (isWriteLocked) {
      openSignIn(
        locale === 'zh'
          ? '请先登录管理员账号以推进巡查轮次'
          : 'Sign in as admin to advance the patrol round',
        () => void executeAdvanceRound()
      );
      return;
    }
    void executeAdvanceRound();
  }, [executeAdvanceRound, isWriteLocked, locale, onAdvanceRound, openSignIn]);

  const handleRetryStream = useCallback(() => {
    setStreamError(false);
    setStreamRetryNonce((n) => n + 1);
  }, []);

  const handleGotoPreset = useCallback(
    (spotId: string) => {
      if (onGotoPreset) {
        void onGotoPreset(spotId);
      }
    },
    [onGotoPreset]
  );

  const handleSelectScenario = useCallback(
    (scenario: SimScenario) => {
      void onSelectScenario(scenario);
    },
    [onSelectScenario]
  );

  const isLiveStreamActive = Boolean(effectiveStreamSrc && !streamError);
  const isHardwareStreamOffline = Boolean(
    effectiveStreamSrc && streamError && data.connection === 'live_hardware'
  );
  const showScenarioDock =
    data.connection === 'standalone_demo' || data.connection === 'backend_sim';

  const apertureWidthStyle = projectorMode
    ? 'min(100%, calc(clamp(340px, 64vh, 640px) * 4 / 3))'
    : 'min(100%, calc(clamp(260px, 48vh, 480px) * 4 / 3))';

  return (
    <div className="glass-panel relative overflow-hidden rounded-[var(--radius-lg)]">
      {/* Crisp 2px semantic status edge along the top rim */}
      <div
        aria-hidden="true"
        className="h-[2px] w-full transition-colors duration-300"
        style={{ backgroundColor: toneTokens.solid }}
      />

      {/* 1) 48px Top Instrument Header Rail (ABOVE 4:3 aperture — >=7:1 AAA contrast, zero overlap) */}
      <ViewportHeaderRail
        data={data}
        activeSpot={activeSpot}
        nextSpot={nextSpot}
        activeTopItem={activeTopItem}
        statusUI={statusUI}
        spotMatchChip={spotMatchChip}
        projectorMode={projectorMode}
        isEditingZone={zoneEditor.isEditing}
        draftZone={zoneEditor.draftZone}
        zoneAreaPct={zoneEditor.areaPct}
        streamOffline={Boolean(effectiveStreamSrc && streamError)}
        onRetryStream={handleRetryStream}
        onGotoPreset={onGotoPreset ? handleGotoPreset : undefined}
      />

      {/* 2) True Uncropped 4:3 Optical Aperture inside Matte #09090B Optical Housing */}
      <div className="flex w-full items-center justify-center bg-[#09090B]">
        <div
          ref={apertureRef}
          style={{ width: apertureWidthStyle }}
          className="relative aspect-[4/3] shrink-0 overflow-hidden bg-[#09090B] ring-1 ring-inset ring-white/10"
        >
          {/* Subtle 8px optical registration corner ticks (center 80% completely unobstructed) */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-2 z-10">
            <span className="absolute left-0 top-0 h-2 w-2 border-l border-t border-white/15" />
            <span className="absolute right-0 top-0 h-2 w-2 border-r border-t border-white/15" />
            <span className="absolute bottom-0 left-0 h-2 w-2 border-b border-l border-white/15" />
            <span className="absolute bottom-0 right-0 h-2 w-2 border-b border-r border-white/15" />
          </div>

          {/* Live 640×480 MJPEG | Honest Hardware Offline Plate | Lazy CorridorCanvas */}
          {isLiveStreamActive && effectiveStreamSrc ? (
            <img
              src={effectiveStreamSrc}
              alt={t(
                `楼道易燃物巡检实时画面（${data.active_spot_id}）`,
                `Corridor flammable patrol live feed (${data.active_spot_id})`
              )}
              className="h-full w-full select-none bg-[#09090B] object-contain"
              onError={() => setStreamError(true)}
            />
          ) : isHardwareStreamOffline ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#09090B] px-6 text-center text-[#F5F5F7]">
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/12 bg-white/5 text-[#FFB340]">
                <VideoOff className="h-5 w-5" strokeWidth={1.8} />
              </span>
              <div>
                <p className="text-[14px] font-semibold tracking-[-0.01em] text-white">
                  {t('实时视频流已断开', 'Live Camera Stream Offline')}
                </p>
                <p className="mt-1 text-[12px] text-[#AEAEB2]">
                  {t(
                    '正在每 2.5 秒自动重连 USB 摄像头视频流…',
                    'Auto-reconnecting USB camera stream every 2.5 s…'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetryStream}
                className="motion-press inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-white/18 bg-white/10 px-4 text-[12px] font-semibold text-white hover:bg-white/16 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t('立即重试', 'Retry Now')}</span>
              </button>
            </div>
          ) : (
            <Suspense fallback={<div className="h-full w-full bg-[#09090B]" />}>
              <LazyCorridorCanvas
                data={data}
                overlay={overlay}
                captureFlash={captureFlash}
                zoneOverride={zoneEditor.isEditing ? zoneEditor.draftZone : null}
                editingZone={zoneEditor.isEditing}
              />
            </Suspense>
          )}

          {/* Brief white optical shutter flash (live MJPEG only; disabled under reduced-motion) */}
          <div
            aria-hidden="true"
            className={`motion-safe-opacity pointer-events-none absolute inset-0 z-10 bg-white ${
              shutterVisible && isLiveStreamActive && !reducedMotion
                ? 'opacity-30'
                : 'opacity-0'
            }`}
          />

          {/* Precision Optical ROI Editor aligned 1:1 to exact 4:3 aperture */}
          {zoneEditor.isEditing && zoneEditor.draftZone && (
            <RoiEditorOverlay
              draftZone={zoneEditor.draftZone}
              savedZone={activeSpotZone}
              isDragging={zoneEditor.isDragging}
              onPointerDown={zoneEditor.handlePointerDown}
              onPointerMove={zoneEditor.handlePointerMove}
              onPointerUp={zoneEditor.handlePointerUp}
              onKeyDown={zoneEditor.handleKeyDown}
            />
          )}
        </div>
      </div>

      {/* 3) 32px Bottom Optical Telemetry Rail (BELOW 4:3 aperture — zero floor obstruction) */}
      <ViewportTelemetryRail data={data} />

      {/* 4) Slim 1-Row Primary Control Bar (also hosts ROI Reset/Cancel/Save during edit) */}
      <ViewportControlBar
        overlay={overlay}
        onOverlayChange={onOverlayChange}
        patrolRound={patrolRound}
        isWriteLocked={isWriteLocked}
        canAdvanceRound={Boolean(onAdvanceRound)}
        advancingRound={advancingRound}
        onAdvanceRoundClick={handleAdvanceRoundClick}
        isEditingZone={zoneEditor.isEditing}
        savingZone={zoneEditor.saving}
        zoneSavedFeedback={zoneEditor.savedFeedback}
        zoneError={zoneEditor.errorMessage}
        onStartEditZone={zoneEditor.startEdit}
        onResetZone={zoneEditor.resetDraft}
        onCancelEditZone={zoneEditor.cancelEdit}
        onSaveZone={() => void zoneEditor.saveZone()}
        capturingRef={capturingRef}
        capturedFeedback={capturedFeedback}
        captureError={captureError}
        onCaptureRefClick={handleCaptureClick}
      />

      {/* 5) Canonical 1–8 Integration Sim Scenario Dock (demo / backend_sim only) */}
      {showScenarioDock && (
        <ScenarioDock
          activeScenario={data.sim_scenario}
          onSelectScenario={handleSelectScenario}
        />
      )}
    </div>
  );
});

export default VisionViewport;
