import { useMemo } from 'react';
import type { GlassLayerProps, GlassLensProps, GlassOptics } from '../glass-kit';
import { useGlassKit, useGlassReady } from './glassReady';

export type KitGlassKind = 'bar' | 'control' | 'panel' | 'accent' | 'media';

export interface KitGlassProps {
  kind?: KitGlassKind;
  disabled?: boolean;
  swell?: boolean;
  pull?: boolean;
  tapGlow?: boolean;
  melts?: boolean;
  live?: boolean;
  tint?: number;
  blur?: number;
  restHeight?: number;
  optics?: GlassOptics;
}

interface PresetConfig {
  material: 'clear' | 'tinted';
  tint?: number;
  blur?: number;
  restHeight?: number;
  swell: boolean;
  pull: boolean;
  optics: GlassOptics;
}

/**
 * Authentic iOS 26 / qiyu-diary airy crystalline Liquid Glass radial optics:
 * - Zero top-level `tintColor` on clear presets so `optics.dark` ALWAYS executes in Dark Mode
 *   (light pages default cleanly to `[1, 1, 1]` inside `glass-layer.tsx`).
 * - `dispersion: 0` (zero rainbow fringe), `cursorLight: false` (zero pointermove GPU churn).
 */
const LIQUID_OPTICS: GlassOptics = {
  bendMode: 'radial',
  frostMix: 0.72,
  frostEdge: 1.15,
  saturation: 1.55,
  refraction: 1.28,
  bendDepth: 0.85,
  bendCurve: 5.5,
  dispersion: 0,
  magnify: 0,
  light: 0.9,
  rim: 0.92,
  rimWidth: 1.15,
  rimShine: 0.88,
  fresnel: 0.8,
  reflection: 0.55,
  inner: 0.08,
  caustic: 0.32,
  mirror: 0,
  cursorLight: false,
  borderColor: '#ffffff',
  borderAlpha: 0.9,
  borderWidth: 1.2,
  outlineColor: '#000000',
  outlineAlpha: 0.055,
  outlineWidth: 0.5,
  shadow: 0.32,
  shadowSoftness: 1.15,
  shadowOffset: 0.45,
  dark: {
    tint: 0.54,
    tintColor: '#282e3b',
    borderColor: '#ffffff',
    borderAlpha: 0.28,
    outlineColor: '#000000',
    outlineAlpha: 0.22,
  },
};

const PRESETS: Record<KitGlassKind, PresetConfig> = {
  // Compact floating controls & interactive pills (TopBar, ViewportControlBar, Gimbal actions, Toasts)
  control: {
    material: 'clear',
    tint: 0.44,
    blur: 8,
    swell: true,
    pull: true,
    optics: LIQUID_OPTICS,
  },
  // Floating dialog sheets & popovers (ModalShell)
  panel: {
    material: 'clear',
    tint: 0.74,
    blur: 10,
    restHeight: 68,
    swell: false,
    pull: false,
    optics: {
      ...LIQUID_OPTICS,
      frostMix: 0.82,
      light: 0.75,
      rim: 0.8,
      rimShine: 0.72,
      fresnel: 0.6,
      reflection: 0.4,
      inner: 0.07,
      caustic: 0.2,
      shadow: 0.52,
      shadowOffset: 0.55,
      shadowFlush: true,
      dark: {
        tint: 0.78,
        tintColor: '#1e2430',
        borderColor: '#ffffff',
        borderAlpha: 0.24,
        outlineColor: '#000000',
        outlineAlpha: 0.26,
      },
    },
  },
  // Active tinted pills (Stage Mode On, Active Gimbal Aim)
  accent: {
    material: 'tinted',
    swell: true,
    pull: true,
    optics: {
      shadow: 0.28,
      inner: 0.24,
      fresnel: 0.55,
      dispersion: 0,
      cursorLight: false,
    },
  },
  // Floating navigation bar preset
  bar: {
    material: 'clear',
    tint: 0.72,
    blur: 10,
    restHeight: 52,
    swell: false,
    pull: false,
    optics: {
      ...LIQUID_OPTICS,
      frostMix: 0.8,
      light: 0.78,
      rim: 0.82,
      shadow: 0.24,
      dark: {
        tint: 0.8,
        tintColor: '#141926',
        borderColor: '#ffffff',
        borderAlpha: 0.16,
        outlineColor: '#000000',
        outlineAlpha: 0.24,
      },
    },
  },
  // Translucent chrome over camera / photography apertures
  media: {
    material: 'clear',
    tint: 0.48,
    blur: 8,
    swell: false,
    pull: false,
    optics: {
      ...LIQUID_OPTICS,
      shadow: 0.28,
      dark: {
        tint: 0.62,
        tintColor: '#161c28',
        borderColor: '#ffffff',
        borderAlpha: 0.22,
        outlineColor: '#000000',
        outlineAlpha: 0.24,
      },
    },
  },
};

/**
 * Progressive WebGL2 Liquid Glass surface mounted as the FIRST child of any
 * `[data-glass][data-glass-host]` element. Zero-cost airy CSS fallback renders immediately;
 * desktop browsers seamlessly upgrade after idle with `dispersion: 0` & `cursorLight: false`.
 */
const SWELL_ROOM_PX = 10;

export function KitGlass({
  kind = 'control',
  disabled = false,
  swell,
  pull,
  tapGlow,
  melts,
  live,
  tint,
  blur,
  restHeight,
  optics,
}: KitGlassProps) {
  const kit = useGlassKit();
  const ready = useGlassReady();
  const preset = PRESETS[kind];

  const mergedOptics = useMemo<GlassOptics>(() => {
    if (!optics) return preset.optics;
    return {
      ...preset.optics,
      ...optics,
      dark:
        preset.optics.dark || optics.dark
          ? { ...preset.optics.dark, ...optics.dark }
          : undefined,
    };
  }, [preset.optics, optics]);

  if (disabled || !kit || !ready) {
    return null;
  }

  const resolvedSwell = swell ?? preset.swell;
  const resolvedPull = pull ?? preset.pull;

  const layerProps: GlassLayerProps = {
    material: preset.material,
    tint: tint ?? preset.tint,
    blur: blur ?? preset.blur,
    restHeight: restHeight ?? preset.restHeight,
    swell: resolvedSwell,
    pull: resolvedPull,
    tapGlow: tapGlow ?? resolvedSwell,
    melts: melts ?? resolvedSwell,
    live,
    // Room in the glass's picture of the page: a hover/press swell (a few px) then reads the
    // picture it has instead of walking the whole page again on every frame of the spring
    // (60-180 ms frames on each click). A new picture is taken once the glass is at rest.
    slack: resolvedSwell && !live ? SWELL_ROOM_PX : 0,
    optics: mergedOptics,
  };

  const { GlassLayer, GlassStyles } = kit;
  return (
    <>
      <GlassStyles />
      <GlassLayer {...layerProps} />
    </>
  );
}

/**
 * Lazy progressive WebGL2 sliding lens for `SegmentedControl` & spot rails (`dispersion: 0` default).
 * Stays completely inert on Raspberry Pi 5 ARM, reduced-transparency, or before idle hydration.
 */
export function GlassLens({ value, disabled = false, dispersion = 0 }: GlassLensProps) {
  const kit = useGlassKit();
  const ready = useGlassReady();

  if (disabled || !kit || !ready) {
    return null;
  }

  const { GlassLens: KitGlassLens, GlassStyles } = kit;
  return (
    <>
      <GlassStyles />
      <KitGlassLens value={value} disabled={disabled} dispersion={dispersion} />
    </>
  );
}

export default KitGlass;
