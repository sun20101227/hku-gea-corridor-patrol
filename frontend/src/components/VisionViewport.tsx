import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { RefreshCw, VideoOff } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { localizeBackendError, useLocale } from '../i18n';
import { useLiquidGlassSheen, useReducedMotion } from '../motion';
import type {
  ActionResult,
  OverlayMode,
  SentinelState,
  SimScenario,
} from '../types/sentinel';
import { ScenarioDock } from './viewport/ScenarioDock';
import {
  formatSpotMatchChip,
  getActiveTopItem,
  getToneTokens,
  resolveStatusPresentation,
} from './viewport/statusPresentation';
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
  onGotoPreset?: (id: string) => Promise<ActionResult | void> | ActionResult | void;
  onTogglePatrol?: (running: boolean) => Promise<ActionResult | void> | ActionResult | void;
  onAdvanceRound?: () => Promise<ActionResult | void> | ActionResult | void;
  /** Backend link is down and reconnecting: pause the stream until it is back. */
  linkLost?: boolean;
}

function buildEffectiveStreamUrl(baseUrl: string | null, retryNonce: number): string | null {
  if (!baseUrl) return null;
  if (retryNonce <= 0) return baseUrl;
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}_r=${retryNonce}`;
}

export const VisionViewport = memo(function VisionViewport({
  data,
  streamUrl,
  overlay,
  onOverlayChange,
  projectorMode,
  onCaptureRef,
  onSelectScenario,
  onGotoPreset,
  onAdvanceRound,
  linkLost = false,
}: VisionViewportProps) {
  const { locale, t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const reducedMotion = useReducedMotion();
  const glassSheen = useLiquidGlassSheen<HTMLDivElement>();

  const housingRef = useRef<HTMLDivElement | null>(null);
  const apertureRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const shutterTimerRef = useRef<number | null>(null);
  const breathTimerRef = useRef<number | null>(null);
  const contractTimerRef = useRef<number | null>(null);
  const lockFlashTimerRef = useRef<number | null>(null);
  const focusSnapTimerRef = useRef<number | null>(null);
  const focusSweepTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const prevLockKeyRef = useRef<string | null>(null);

  const [captureFlash, setCaptureFlash] = useState(0);
  const [capturingRef, setCapturingRef] = useState(false);
  const [capturedFeedback, setCapturedFeedback] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [shutterVisible, setShutterVisible] = useState(false);
  const [shutterContracting, setShutterContracting] = useState(false);
  const [shutterBreathActive, setShutterBreathActive] = useState(false);
  const [focusLockFlash, setFocusLockFlash] = useState(false);
  const [focusSnapping, setFocusSnapping] = useState(false);
  const [focusSweepSeq, setFocusSweepSeq] = useState(0);
  const [focusSweepVisible, setFocusSweepVisible] = useState(false);
  const [showVernierFlanks, setShowVernierFlanks] = useState(false);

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
  const patrolRound = Math.max(1, data.patrol_round ?? 1);

  const statusUI = useMemo(
    () => resolveStatusPresentation(data, activeTopItem, locale),
    [data, activeTopItem, locale]
  );

  const spotMatchChip = useMemo(
    () => formatSpotMatchChip(data.spot_match, data.v3_state, activeSpot?.aruco_id, locale),
    [data.spot_match, data.v3_state, activeSpot?.aruco_id, locale]
  );

  const toneTokens = getToneTokens(statusUI.tone);
  const isDangerAlert = statusUI.tone === 'danger';
  const isAbstention =
    data.v3_state === 'UNKNOWN_SPOT' ||
    data.v3_state === 'UNREADABLE' ||
    data.v3_state === 'MISALIGNED' ||
    data.state === 'UNREADABLE' ||
    data.state === 'MISALIGNED';
  const spotStable = (data.spot_match?.stable ?? true) && !data.gimbal.moving;
  const recognizedSpotId = data.spot_match?.recognized_spot_id ?? null;

  // Leica / iPhone LiDAR autofocus sweep + synchronized elastic Rangefinder snap-in
  // fires whenever spot ID or active scenario changes and locks in
  useEffect(() => {
    const lockedTargetId = recognizedSpotId ?? data.active_spot_id;
    const lockKey =
      spotStable && !isAbstention && lockedTargetId
        ? `${lockedTargetId}:${data.sim_scenario}`
        : '';
    const prevKey = prevLockKeyRef.current;
    prevLockKeyRef.current = lockKey;

    if (prevKey === null || !lockKey || lockKey === prevKey || reducedMotion) return;

    setFocusLockFlash(true);
    setFocusSnapping(true);
    setFocusSweepSeq((n) => n + 1);
    setFocusSweepVisible(true);

    if (focusSnapTimerRef.current !== null) window.clearTimeout(focusSnapTimerRef.current);
    focusSnapTimerRef.current = window.setTimeout(() => {
      setFocusSnapping(false);
      focusSnapTimerRef.current = null;
    }, 55);

    if (lockFlashTimerRef.current !== null) window.clearTimeout(lockFlashTimerRef.current);
    lockFlashTimerRef.current = window.setTimeout(() => {
      setFocusLockFlash(false);
      lockFlashTimerRef.current = null;
    }, 420);

    if (focusSweepTimerRef.current !== null) window.clearTimeout(focusSweepTimerRef.current);
    focusSweepTimerRef.current = window.setTimeout(() => {
      setFocusSweepVisible(false);
      focusSweepTimerRef.current = null;
    }, 440);
  }, [data.active_spot_id, data.sim_scenario, isAbstention, recognizedSpotId, reducedMotion, spotStable]);

  // Show quiet anodized vernier flanks ONLY when short viewports leave >= 72px per side
  useEffect(() => {
    const housing = housingRef.current;
    const aperture = apertureRef.current;
    if (!housing || !aperture || typeof ResizeObserver === 'undefined') return;

    const measureFlanks = () => {
      const flankPerSide = (housing.clientWidth - aperture.clientWidth) * 0.5;
      const shouldShow = flankPerSide >= 72;
      setShowVernierFlanks((prev) => (prev === shouldShow ? prev : shouldShow));
    };

    measureFlanks();
    const ro = new ResizeObserver(measureFlanks);
    ro.observe(housing);
    ro.observe(aperture);
    return () => ro.disconnect();
  }, [projectorMode]);

  // Drop MJPEG stream while background tab is hidden (saves Pi 5 encoder) and reopen on return
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  );
  useEffect(() => {
    const onVisibility = () => {
      const visible = document.visibilityState !== 'hidden';
      setPageVisible(visible);
      if (visible) setStreamRetryNonce((n) => n + 1);
    };
    // A covered window or a tab Chrome froze never fires visibilitychange, so
    // also reopen the stream on resume / pageshow / focus.
    const onResume = () => setStreamRetryNonce((n) => n + 1);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('resume', onResume);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('resume', onResume);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, []);

  // Stall watchdog: a stalled MJPEG <img> fires no error and just shows black or a
  // frozen frame. Every 2 s sample a 16x12 thumbnail; if there is no picture or it
  // has not changed for 6 s (live camera noise always changes it), reconnect.
  const streamImgRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!pageVisible || linkLost) return;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 12;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let lastSig = '';
    let sameSince = performance.now();
    const timerId = window.setInterval(() => {
      const img = streamImgRef.current;
      if (!img || !ctx || document.visibilityState === 'hidden') {
        sameSince = performance.now();
        return;
      }
      let sig = 'empty';
      if (img.complete || img.naturalWidth > 0) {
        try {
          ctx.drawImage(img, 0, 0, 16, 12);
          const px = ctx.getImageData(0, 0, 16, 12).data;
          let sum = 0;
          for (let i = 0; i < px.length; i += 4) sum = (sum * 31 + px[i] + px[i + 1] * 3 + px[i + 2] * 7) % 1000000007;
          sig = img.naturalWidth > 0 ? String(sum) : 'empty';
        } catch {
          sig = 'empty';
        }
      }
      const now = performance.now();
      if (sig !== lastSig) {
        lastSig = sig;
        sameSince = now;
      } else if (now - sameSince > 6000) {
        sameSince = now;
        lastSig = '';
        setStreamRetryNonce((n) => n + 1);
      }
    }, 2000);
    return () => window.clearInterval(timerId);
  }, [pageVisible, linkLost]);

  useEffect(() => {
    if (!linkLost) setStreamRetryNonce((n) => n + 1);
  }, [linkLost]);

  const effectiveStreamSrc = useMemo(
    () => (pageVisible && !linkLost ? buildEffectiveStreamUrl(streamUrl, streamRetryNonce) : null),
    [pageVisible, linkLost, streamUrl, streamRetryNonce]
  );

  useEffect(() => {
    setStreamError(false);
  }, [streamUrl, overlay, streamRetryNonce]);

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
      if (breathTimerRef.current !== null) window.clearTimeout(breathTimerRef.current);
      if (contractTimerRef.current !== null) window.clearTimeout(contractTimerRef.current);
      if (lockFlashTimerRef.current !== null) window.clearTimeout(lockFlashTimerRef.current);
      if (focusSnapTimerRef.current !== null) window.clearTimeout(focusSnapTimerRef.current);
      if (focusSweepTimerRef.current !== null) window.clearTimeout(focusSweepTimerRef.current);
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  // Optical shutter cadence: .shutter-iris-breath + 90ms bracket contraction + 220ms soft flash curtain
  const triggerShutterSuccess = useCallback(() => {
    setCapturedFeedback(true);
    if (!reducedMotion) {
      setCaptureFlash((n) => n + 1);
      setShutterContracting(true);
      setShutterVisible(true);
      setShutterBreathActive(true);

      if (contractTimerRef.current !== null) window.clearTimeout(contractTimerRef.current);
      contractTimerRef.current = window.setTimeout(() => {
        setShutterContracting(false);
        contractTimerRef.current = null;
      }, 90);

      if (shutterTimerRef.current !== null) window.clearTimeout(shutterTimerRef.current);
      shutterTimerRef.current = window.setTimeout(() => {
        setShutterVisible(false);
        shutterTimerRef.current = null;
      }, 220);

      if (breathTimerRef.current !== null) window.clearTimeout(breathTimerRef.current);
      breathTimerRef.current = window.setTimeout(() => {
        setShutterBreathActive(false);
        breathTimerRef.current = null;
      }, 380);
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
  const isLiveHardware = data.connection === 'live_hardware';
  const diffAvailable =
    !isLiveHardware || data.spot_match?.method === 'orb' || data.spot_match?.method === 'aruco';

  useEffect(() => {
    if (!diffAvailable && overlay === 'diff') onOverlayChange('hud');
  }, [diffAvailable, overlay, onOverlayChange]);

  // Rangefinder focus-lock corner bracket offset/color (pure compositor transform + opacity)
  const bracketOffset = shutterContracting
    ? -2
    : focusSnapping
      ? 5
      : isAbstention
        ? 3
        : !spotStable
          ? 4
          : 0;
  const bracketOpacity = focusLockFlash
    ? 0.92
    : isAbstention
      ? 0.85
      : !spotStable
        ? 0.45
        : 0.24;
  const bracketColor = isAbstention
    ? 'var(--sem-review-solid)'
    : focusLockFlash
      ? 'var(--sem-clear-solid)'
      : 'rgba(255, 255, 255, 0.9)';

  const makeBracketStyle = (dx: number, dy: number): CSSProperties => ({
    borderColor: bracketColor,
    opacity: bracketOpacity,
    transform: `translate3d(${dx * bracketOffset}px, ${dy * bracketOffset}px, 0)`,
    transition: reducedMotion
      ? 'opacity 120ms ease'
      : focusSnapping
        ? 'transform 55ms var(--ease-exit), opacity 90ms ease, border-color 120ms ease'
        : shutterContracting
          ? 'transform 90ms var(--ease-settle), opacity 120ms ease, border-color 180ms ease'
          : 'transform 360ms var(--spring-bouncy), opacity 220ms var(--ease-settle), border-color 220ms var(--ease-settle)',
  });

  // Zero-pillar-box height-coupled 4:3 aperture matching App.tsx (fits ScenarioDock above 1440×900 fold)
  const apertureWidthStyle = projectorMode
    ? 'min(100%, calc(clamp(320px, calc(100svh - 184px), 740px) * 4 / 3))'
    : 'min(100%, calc(clamp(240px, calc(100svh - 306px), 560px) * 4 / 3))';

  return (
    <div
      ref={glassSheen.ref}
      onPointerMove={glassSheen.onPointerMove}
      onPointerLeave={glassSheen.onPointerLeave}
      className="glass-panel liquid-glass-interactive squircle-panel relative overflow-hidden"
    >
      {/* Single crisp 2px top edge accent ONLY on active P1 danger (no triple red rim) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px]"
        style={{
          backgroundColor: toneTokens.solid,
          opacity: isDangerAlert ? 1 : 0,
          transition: 'opacity 260ms var(--ease-settle)',
        }}
      />

      {/* 1) Single-Row 52px Top Instrument Header Rail */}
      <ViewportHeaderRail
        data={data}
        activeSpot={activeSpot}
        nextSpot={nextSpot}
        activeTopItem={activeTopItem}
        statusUI={statusUI}
        spotMatchChip={spotMatchChip}
        projectorMode={projectorMode}
        streamOffline={Boolean(effectiveStreamSrc && streamError)}
        onRetryStream={handleRetryStream}
        onGotoPreset={onGotoPreset ? handleGotoPreset : undefined}
      />

      {/* 2) Recessed Optical Aperture Chamber (fills w-full; vernier ticks only if flank >= 72px) */}
      <div className="px-2.5 py-1.5 sm:px-3">
        <div
          ref={housingRef}
          className="squircle-stage relative flex w-full items-center justify-center overflow-hidden bg-[var(--surface-aperture)] [container-type:inline-size]"
        >
          {/* Quiet anodized left/right optical vernier flanks (rendered ONLY when >= 72px flank exists) */}
          {showVernierFlanks && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-4 left-3 flex flex-col items-start justify-between text-[9.5px] tracking-[0.12em] text-white/25 select-none"
              >
                <span className="num-mono">PITCH</span>
                <div className="flex flex-col gap-1.5">
                  {[0, 1, 2, 3, 4].map((tick) => (
                    <span
                      key={tick}
                      className={`h-px bg-white/20 ${tick === 2 ? 'w-3.5 bg-white/35' : 'w-2'}`}
                    />
                  ))}
                </div>
                <span className="num-mono">{data.gimbal.pitch_deg.toFixed(0)}°</span>
              </div>

              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-4 right-3 flex flex-col items-end justify-between text-[9.5px] tracking-[0.12em] text-white/25 select-none"
              >
                <span className="num-mono">LUM·SHP</span>
                <div className="flex flex-col items-end gap-1.5">
                  {[0, 1, 2, 3, 4].map((tick) => (
                    <span
                      key={tick}
                      className={`h-px bg-white/20 ${tick === 2 ? 'w-3.5 bg-white/35' : 'w-2'}`}
                    />
                  ))}
                </div>
                <span className="num-mono">
                  {Math.round(data.quality.brightness)}/{Math.round(data.quality.sharpness)}
                </span>
              </div>
            </>
          )}

          <div
            ref={apertureRef}
            style={{ width: apertureWidthStyle }}
            className={`relative aspect-[4/3] shrink-0 overflow-hidden bg-[var(--surface-aperture)] ring-1 ring-inset ring-white/10 ${
              shutterBreathActive && !reducedMotion ? 'shutter-iris-breath' : ''
            }`}
          >
            {/* Leica / iPhone LiDAR One-Shot Autofocus Sweep (420ms GPU translate3d + opacity) */}
            {focusSweepVisible && !reducedMotion && (
              <div
                key={focusSweepSeq}
                aria-hidden="true"
                className="focus-sweep-line pointer-events-none absolute inset-0 z-10 overflow-hidden"
              />
            )}

            {/* Rangefinder Focus-Lock 8×8px Corner Brackets (compositor translate3d + opacity) */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-2.5 z-10">
              <span
                className="absolute left-0 top-0 h-2 w-2 border-l-[1.5px] border-t-[1.5px]"
                style={makeBracketStyle(-1, -1)}
              />
              <span
                className="absolute right-0 top-0 h-2 w-2 border-r-[1.5px] border-t-[1.5px]"
                style={makeBracketStyle(1, -1)}
              />
              <span
                className="absolute bottom-0 left-0 h-2 w-2 border-b-[1.5px] border-l-[1.5px]"
                style={makeBracketStyle(-1, 1)}
              />
              <span
                className="absolute bottom-0 right-0 h-2 w-2 border-b-[1.5px] border-r-[1.5px]"
                style={makeBracketStyle(1, 1)}
              />
            </div>

            {/* Live 640×480 MJPEG | Honest Hardware Offline Plate | Lazy CorridorCanvas */}
            {isLiveStreamActive && effectiveStreamSrc ? (
              <img
                ref={streamImgRef}
                key={effectiveStreamSrc}
                src={effectiveStreamSrc}
                alt={t(
                  `楼道易燃物巡检实时画面（${data.active_spot_id}）`,
                  `Corridor flammable patrol live feed (${data.active_spot_id})`
                )}
                className="h-full w-full select-none bg-[var(--surface-aperture)] object-contain"
                onError={() => setStreamError(true)}
              />
            ) : isHardwareStreamOffline ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--surface-aperture)] px-6 text-center text-[#F4F4F5]">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/12 bg-white/5 text-[#FBBF24]">
                  <VideoOff className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold tracking-[-0.01em] text-white">
                    {t('实时视频流已断开', 'Live Camera Stream Offline')}
                  </p>
                  <p className="mt-1 text-[12px] text-[#A1A1AA]">
                    {t(
                      '正在每 2.5 秒自动重连 USB 摄像头视频流…',
                      'Auto-reconnecting USB camera stream every 2.5 s…'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRetryStream}
                  className="apple-press squircle-control inline-flex h-9 cursor-pointer items-center gap-1.5 border border-white/18 bg-white/10 px-4 text-[12px] font-semibold text-white hover:bg-white/16 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{t('立即重试', 'Retry Now')}</span>
                </button>
              </div>
            ) : (
              <Suspense
                fallback={<div className="h-full w-full bg-[var(--surface-aperture)]" />}
              >
                <LazyCorridorCanvas
                  data={data}
                  overlay={overlay}
                  captureFlash={captureFlash}
                />
              </Suspense>
            )}

            {/* Soft translucent white optical shutter flash curtain (disabled under reduced-motion) */}
            {!reducedMotion && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 bg-white"
                style={{
                  opacity: shutterVisible ? (isLiveStreamActive ? 0.28 : 0.14) : 0,
                  transition: 'opacity 180ms var(--ease-settle)',
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* 3) Single-Row 34px Bottom EXIF Telemetry Strip (Pi 5 overflow-safe) */}
      <ViewportTelemetryRail data={data} />

      {/* 4) Slim 46px Control Bar */}
      <ViewportControlBar
        overlay={overlay}
        onOverlayChange={onOverlayChange}
        patrolRound={patrolRound}
        isWriteLocked={isWriteLocked}
        canAdvanceRound={Boolean(onAdvanceRound) && !isLiveHardware}
        diffAvailable={diffAvailable}
        advancingRound={advancingRound}
        onAdvanceRoundClick={handleAdvanceRoundClick}
        capturingRef={capturingRef}
        capturedFeedback={capturedFeedback}
        captureError={captureError}
        onCaptureRefClick={handleCaptureClick}
      />

      {/* 5) 2×4 Optical Test-Pattern Matrix (demo / backend_sim only — zero clipping) */}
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
