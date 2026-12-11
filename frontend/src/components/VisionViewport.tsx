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
import { streamIsCrossOrigin } from '../services/api';
import { localizeBackendError, useLocale } from '../i18n';
import { useReducedMotion } from '../motion';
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

/** How long a background tab keeps its MJPEG stream before closing it. */
// Chrome allows only 6 HTTP connections per address, shared by every tab: a stream
// left open in a background tab (or an old <img> Chrome forgot to abort) holds one
// for good, and after a few of them gimbal commands queue for ages. So the stream
// closes 3 s after the tab is hidden (the last frame stays on screen) and every
// replaced stream element is explicitly aborted.
const STREAM_HIDDEN_GRACE_MS = 3_000;
const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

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
  /** Side-by-side collapsible Live Gimbal Aim Studio state (collapsed by default). */
  gimbalAimOpen?: boolean;
  onToggleGimbalAim?: () => void;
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
  gimbalAimOpen = false,
  onToggleGimbalAim,
  linkLost = false,
}: VisionViewportProps) {
  const { locale, t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const reducedMotion = useReducedMotion();

  const housingRef = useRef<HTMLDivElement | null>(null);
  const apertureRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const shutterTimerRef = useRef<number | null>(null);
  const lockFlashTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const prevLockKeyRef = useRef<string | null>(null);

  const [captureFlash, setCaptureFlash] = useState(0);
  const [capturingRef, setCapturingRef] = useState(false);
  const [capturedFeedback, setCapturedFeedback] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [shutterVisible, setShutterVisible] = useState(false);
  const [focusLockFlash, setFocusLockFlash] = useState(false);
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

  // Quiet Apple Pro Camera focus-lock color/opacity settle whenever spot or scenario locks in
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

    if (lockFlashTimerRef.current !== null) window.clearTimeout(lockFlashTimerRef.current);
    lockFlashTimerRef.current = window.setTimeout(() => {
      setFocusLockFlash(false);
      lockFlashTimerRef.current = null;
    }, 360);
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

  // A tab in the background keeps its stream for STREAM_HIDDEN_GRACE_MS (switching away for a
  // moment costs nothing on return), then drops it to spare the Pi's encoder. Returning never
  // reloads a stream that still runs: the stall watchdog below checks it at once instead.
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  );
  const quickCheckRef = useRef<() => void>(() => {});
  useEffect(() => {
    let hideTimer: number | null = null;
    const clearHide = () => {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        clearHide();
        hideTimer = window.setTimeout(() => {
          hideTimer = null;
          if (document.visibilityState === 'hidden') setPageVisible(false);
        }, STREAM_HIDDEN_GRACE_MS);
        return;
      }
      clearHide();
      setPageVisible(true);
      quickCheckRef.current();
    };
    // A covered window or a tab Chrome froze never fires visibilitychange: check the
    // stream on resume / pageshow / focus too (it is reopened only if it is stuck).
    const onResume = () => quickCheckRef.current();
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('resume', onResume);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      clearHide();
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('resume', onResume);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, []);

  // Every stream <img> ever mounted: when the stream URL changes or closes, all but
  // the current one get a blank src, which makes Chrome abort their connection.
  const streamEls = useRef(new Set<HTMLImageElement>());
  const trackStreamImg = useCallback((el: HTMLImageElement | null) => {
    streamImgRef.current = el;
    if (el) streamEls.current.add(el);
  }, []);
  // The last real camera frame, shown while the stream is closed or reopening instead of
  // the simulated corridor drawing (which made a real camera look like a demo).
  const [lastFrame, setLastFrame] = useState<string | null>(null);

  // Stall watchdog: a stalled MJPEG <img> fires no error and just shows black or a
  // frozen frame. Every 2 s sample a 16x12 thumbnail; if there is no picture or it
  // has not changed for 6 s (live camera noise always changes it), reconnect.
  const streamImgRef = useRef<HTMLImageElement | null>(null);
  // The real camera streams its full 16:9 view; the simulator is 4:3. Size the
  // aperture to the frames actually received instead of cropping or letterboxing.
  const [frameAspect, setFrameAspect] = useState(4 / 3);
  useEffect(() => {
    const id = window.setInterval(() => {
      const img = streamImgRef.current;
      if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      const a = img.naturalWidth / img.naturalHeight;
      setFrameAspect((prev) => (Math.abs(prev - a) > 0.01 ? a : prev));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (!pageVisible || linkLost) return;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 12;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let lastSig = '';
    let sameSince = performance.now();
    const still = document.createElement('canvas');
    const sample = () => {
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
        // Keep a copy of the newest real frame (one small JPEG every 2 s).
        if (sig !== 'empty' && img.naturalWidth > 0) {
          try {
            still.width = img.naturalWidth;
            still.height = img.naturalHeight;
            still.getContext('2d')?.drawImage(img, 0, 0);
            setLastFrame(still.toDataURL('image/jpeg', 0.8));
          } catch {
            // tainted or not decodable: keep the previous copy
          }
        }
      } else if (now - sameSince > 6000) {
        sameSince = now;
        lastSig = '';
        setStreamRetryNonce((n) => n + 1);
      }
    };
    const timerId = window.setInterval(sample, 2000);
    // Back in front: sample now and 1.5 s later; a picture that did not change is stuck.
    let quickTimer: number | null = null;
    quickCheckRef.current = () => {
      sample();
      const before = lastSig;
      if (quickTimer !== null) window.clearTimeout(quickTimer);
      quickTimer = window.setTimeout(() => {
        quickTimer = null;
        sample();
        if (lastSig === before) {
          sameSince = performance.now();
          lastSig = '';
          setStreamRetryNonce((n) => n + 1);
        }
      }, 1500);
    };
    return () => {
      window.clearInterval(timerId);
      if (quickTimer !== null) window.clearTimeout(quickTimer);
      quickCheckRef.current = () => {};
    };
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

  useEffect(() => {
    const els = streamEls.current;
    for (const el of els) {
      if (el !== streamImgRef.current || !el.isConnected || !effectiveStreamSrc) {
        if (!el.src.startsWith('data:')) el.src = BLANK_IMG;
        els.delete(el);
      }
    }
  }, [effectiveStreamSrc]);

  useEffect(
    () => () => {
      for (const el of streamEls.current) el.src = BLANK_IMG;
      streamEls.current.clear();
    },
    []
  );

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
      if (lockFlashTimerRef.current !== null) window.clearTimeout(lockFlashTimerRef.current);
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  // Calm optical shutter feedback: subtle white translucent curtain (zero aperture scaling)
  const triggerShutterSuccess = useCallback(() => {
    setCapturedFeedback(true);
    if (!reducedMotion) {
      setCaptureFlash((n) => n + 1);
      setShutterVisible(true);

      if (shutterTimerRef.current !== null) window.clearTimeout(shutterTimerRef.current);
      shutterTimerRef.current = window.setTimeout(() => {
        setShutterVisible(false);
        shutterTimerRef.current = null;
      }, 180);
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

  // Calm critically-damped Rangefinder corner brackets (0% overshoot, pure compositor transform + opacity)
  const bracketOffset = isAbstention || !spotStable ? 2 : 0;
  const bracketOpacity = focusLockFlash
    ? 0.85
    : isAbstention
      ? 0.82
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
      : 'transform 200ms var(--ease-settle), opacity 200ms var(--ease-settle), border-color 200ms var(--ease-settle)',
  });

  // Zero-pillar-box height-coupled aperture at the stream's own aspect (4:3 sim, 16:9 camera)
  const apertureWidthStyle = projectorMode
    ? `min(100%, calc(clamp(320px, calc(100svh - 184px), 740px) * ${frameAspect.toFixed(4)}))`
    : `min(100%, calc(clamp(240px, calc(100svh - 306px), 560px) * ${frameAspect.toFixed(4)}))`;

  return (
    <div className="glass-panel squircle-panel relative overflow-hidden">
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
            style={{ width: apertureWidthStyle, aspectRatio: String(frameAspect) }}
            className="relative shrink-0 overflow-hidden bg-[var(--surface-aperture)] ring-1 ring-inset ring-white/10"
          >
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
              <div
                className="relative h-full w-full bg-[var(--surface-aperture)]"
                style={
                  lastFrame
                    ? {
                        backgroundImage: `url(${lastFrame})`,
                        backgroundSize: 'contain',
                        backgroundPosition: 'center',
                        backgroundRepeat: 'no-repeat',
                      }
                    : undefined
                }
              >
                {/* Transparent until its first frame arrives: the last frame shows through. */}
                <img
                  ref={trackStreamImg}
                  key={effectiveStreamSrc}
                  crossOrigin={streamIsCrossOrigin() ? 'anonymous' : undefined}
                  src={effectiveStreamSrc}
                  alt={t(
                    `楼道易燃物巡检实时画面（${data.active_spot_id}）`,
                    `Corridor flammable patrol live feed (${data.active_spot_id})`
                  )}
                  className="h-full w-full select-none object-contain"
                  onError={() => setStreamError(true)}
                />
              </div>
            ) : lastFrame && data.connection === 'live_hardware' && !isHardwareStreamOffline ? (
              <img
                src={lastFrame}
                alt={t('最后一帧画面（恢复中）', 'Last frame (resuming)')}
                className="h-full w-full select-none bg-[var(--surface-aperture)] object-contain"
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

            {/* Subtle white translucent optical shutter flash curtain (disabled under reduced-motion) */}
            {!reducedMotion && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 bg-white"
                style={{
                  opacity: shutterVisible ? 0.18 : 0,
                  transition: 'opacity 180ms var(--ease-settle)',
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* 3) Single-Row 28px Bottom EXIF Telemetry Strip (Pi 5 overflow-safe) */}
      <ViewportTelemetryRail data={data} />

      {/* 4) Slim 42px Control Bar */}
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
        gimbalAimOpen={gimbalAimOpen}
        onToggleGimbalAim={onToggleGimbalAim}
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
