'use client'

// GlassLens — the sliding glass lens of a segmented control / tab bar. Bring your own
// options (Radix Tabs, a radiogroup, anything) and put the lens first in the container:
//
//   <div role="radiogroup" data-glass-host className="relative isolate …">
//     <GlassLens value={value} />
//     {options.map(o => (
//       <button role="radio" aria-checked={o === value} …>
//         {o === value && <span data-glass-highlight className="absolute inset-0 rounded-full bg-white" />}
//         <span className="relative z-20">{o}</span>
//       </button>
//     ))}
//   </div>
//
// Contract: options carry role="radio" or role="tab"; the selected option contains the
// flat highlight element marked `data-glass-highlight`. Its background colour is the
// lens colour and its corners are the lens's corners: `rounded-full` travels as a pill,
// `rounded-lg` as a rounded rectangle, and the corners grow with the lens as it swells.
// When the selection changes the lens leaves the old highlight, swells into clear glass
// that bends and magnifies the options it passes, then settles into the flat highlight
// again. A label reads in the selected colour wherever the lens covers it and in its own
// colour everywhere else: the colour is cut to the lens's shape, it does not fade. (Under
// clear glass that holds only where the selected colour reads on the track at least as well
// as the label's own; a dark label on a white pill over a dark track keeps its own.) Press and hold opens the glass where the press lands: on the selected option the
// lens opens in place; on another, glass grows out of the press while the highlight fades,
// and settles there when the press is let go (a quick click still travels). Drag it and
// release to select. While the lens is visible the container carries:
//   data-glass-moving     — hide the flat highlight:  [[data-glass-moving]_&]:opacity-0
//   data-glass-traveling  — paint the selected label as unselected, so it reads under clear glass
// Without WebGL2 or with reduced motion the highlight simply jumps. COPY VERBATIM. MIT.

import { useEffect, useLayoutEffect, useRef } from 'react'

import { drawAround } from './dom-snapshot'
import { GlassStyles } from './glass-layer'
import { SPRINGS, clamp, getGlassEngine, lerp, stepSpring, surfaceColorOf, type GlassView, type Rgb, type Spring } from './engine'

/** One option is designed 80 units tall; the optics are scaled to the slider's 120-unit lens. */
const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.35) / 120
/** The lens swells while it travels: width +12 %, height +35 %. */
const TRAVEL_W = 0.12
const TRAVEL_H = 0.35
/** A press on another option is held this long (ms) before glass appears under it; a quicker click sends the lens travelling. */
const HOLD = 100
/** The click that chooses comes right after the press is let go: this long (ms) without one, and the glass that appeared goes out. */
const GRACE = 80
/** qiyu-diary patch: ms after a change to the options before they are painted once more (past the tabs' 200 ms colour transition). */
const SETTLE_PAINT = 260

/** An option's centre and size; `r` = its corner radius in px, null for a pill. */
type Box = { x: number; y: number; w: number; h: number; r: number | null }

/** The corner radius of `el` in px (`rounded-lg`, `50%`) on a w × h box. */
function cornerOf(el: Element, w: number, h: number) {
  const v = getComputedStyle(el).borderTopLeftRadius
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0
}

const svgCache = new WeakMap<Element, Map<string, HTMLImageElement>>()

function drawSvg(ctx: CanvasRenderingContext2D, el: SVGSVGElement, color: string, x: number, y: number, w: number, h: number, redraw: () => void) {
  let byColor = svgCache.get(el)
  if (!byColor) svgCache.set(el, (byColor = new Map()))
  let img = byColor.get(color)
  if (!img) {
    const clone = el.cloneNode(true) as SVGSVGElement
    clone.removeAttribute('class')
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))
    clone.style.color = color
    img = new Image()
    img.onload = redraw
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    if (byColor.size > 12) byColor.clear()
    byColor.set(color, img)
  }
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h)
}

const visible = (c: string) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

/** Returns `root`'s viewport rect plus its effective CSS scale (`rect / offset`), so getBoundingClientRect() deltas convert cleanly back to unscaled layout space. */
function scaleOf(root: HTMLElement, rect = root.getBoundingClientRect()) {
  const ow = root.offsetWidth
  const oh = root.offsetHeight
  const sx = ow > 0 && rect.width > 0 ? rect.width / ow : 1
  const sy = oh > 0 && rect.height > 0 ? rect.height / oh : 1
  return { rect, sx, sy }
}

/**
 * Paints the container into `back` (everything beneath the lens) and the labels into `front` in
 * the selected colour. `through` is the colour a label has beneath the clear lens.
 */
function paintOptions(
  back: CanvasRenderingContext2D,
  front: CanvasRenderingContext2D,
  root: HTMLElement,
  selectedColor: string,
  through: (own: string) => string,
  redraw: () => void,
) {
  const { rect: o, sx, sy } = scaleOf(root)
  let lang: string | undefined
  try {
    lang = Intl.getCanonicalLocales(document.documentElement.lang)[0]
  } catch {
    // Not a language tag: the default locale's rules apply.
  }
  const walk = (el: Element) => {
    if (el instanceof HTMLCanvasElement || el.hasAttribute('data-glass-highlight') || el.hasAttribute('data-glass-layer')) return
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden') return
    const r = el.getBoundingClientRect()
    const x = (r.left - o.left) / sx
    const y = (r.top - o.top) / sy
    const w = r.width / sx
    const h = r.height / sy
    if (el instanceof SVGSVGElement) {
      if (w < 1 || h < 1) return
      drawSvg(back, el, through(st.color), x, y, w, h, redraw)
      drawSvg(front, el, selectedColor, x, y, w, h, redraw)
      return
    }
    if (st.display !== 'contents' && w > 1 && h > 1) {
      const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, w / 2, h / 2)
      if (visible(st.backgroundColor)) {
        back.beginPath()
        back.roundRect(x, y, w, h, radius)
        back.fillStyle = st.backgroundColor
        back.fill()
      }
      const bw = parseFloat(st.borderTopWidth) || 0
      if (bw > 0 && st.borderTopStyle !== 'none' && visible(st.borderTopColor)) {
        back.beginPath()
        back.roundRect(x + bw / 2, y + bw / 2, w - bw, h - bw, Math.max(0, radius - bw / 2))
        back.lineWidth = bw
        back.strokeStyle = st.borderTopColor
        back.stroke()
      }
    }
    for (const n of el.childNodes) {
      if (n instanceof Element) walk(n)
      else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
        const range = document.createRange()
        range.selectNodeContents(n)
        const m = range.getBoundingClientRect()
        const mw = m.width / sx
        const mh = m.height / sy
        if (mw < 1) continue
        // Labels are drawn as the page shows them (`uppercase` tabs).
        const raw = n.textContent.trim()
        const text = st.textTransform === 'uppercase' ? raw.toLocaleUpperCase(lang) : st.textTransform === 'lowercase' ? raw.toLocaleLowerCase(lang) : raw
        for (const [ctx, color] of [
          [back, through(st.color)],
          [front, selectedColor],
        ] as const) {
          ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
          ctx.letterSpacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing
          ctx.textAlign = 'left'
          ctx.textBaseline = 'alphabetic'
          const mt = ctx.measureText(text)
          ctx.fillStyle = color
          ctx.fillText(text, (m.left - o.left) / sx, (m.top - o.top) / sy + (mh - mt.fontBoundingBoxAscent - mt.fontBoundingBoxDescent) / 2 + mt.fontBoundingBoxAscent)
        }
      }
    }
  }
  walk(root)
}

export type GlassLensProps = {
  /** The selected value (any change slides the lens). `null` = nothing selected. */
  value: string | number | null
  disabled?: boolean
  /**
   * Colour split at the lens's rim while it travels (default 0.12, the kit's own).
   * qiyu-diary patch (2026-12-05): the site passes 0 (no rainbow fringes). (The other patch: the options are painted again only when they change, see paintGen.)
   */
  dispersion?: number
}

export function GlassLens({ value, disabled = false, dispersion = 0.12 }: GlassLensProps) {
  const boxRef = useRef<HTMLSpanElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dispersionRef = useRef(dispersion)
  useLayoutEffect(() => {
    dispersionRef.current = dispersion
  }, [dispersion])
  const syncRef = useRef<((slide: boolean) => void) | null>(null)

  useEffect(() => {
    const box = boxRef.current
    const canvas = canvasRef.current
    const root = box?.parentElement
    const engine = disabled ? null : getGlassEngine()
    if (!box || !canvas || !root || !engine) return
    const bitmapCtx = engine.bitmap ? canvas.getContext('bitmaprenderer') : null
    const ctx = bitmapCtx ? null : canvas.getContext('2d')
    if (!bitmapCtx && !ctx) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

    let target: Box | null = null
    let active = false
    let pressed = false
    /** The one pointer a press follows: a second finger on the options changes nothing. */
    let finger = -1
    /** Whether the selection last changed by a key (an arrow): the lens is there at once then, as a key is pressed often. */
    let byKey = false
    let dragX: number | null = null
    /** The row a press on another option landed in: glass that appears there is dragged along it. */
    let dragY: number | null = null
    /** Glass that appeared under a press on another option, apart from the selection: nothing is chosen yet. */
    let apart = false
    /** That glass going out again: the press ended and chose nothing. */
    let leaving = false
    let holdTimer = 0
    let graceTimer = 0
    let stopTimer = 0
    /** The selected highlight, faded out while the glass is apart from it. */
    let fade: Animation | null = null
    let color: Rgb = [0, 0, 0]
    let surface: Rgb = [1, 1, 1]
    let selectedColor = 'white'
    /** The track the options sit on, as the clear lens shows it. */
    let track: Rgb = [1, 1, 1]
    const luminance = (c: readonly number[]) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    /** How well a colour reads on the track: its contrast with it, 1 to 21. */
    const reads = (css: string) => {
      const c = engine.resolveColor(css)
      const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])))
      const b = luminance(track)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    // Beneath the clear lens a label takes the selected colour too, so the colour changes at the
    // lens's edge. Not where the label would be lost on the track: there it keeps its own.
    const through = (own: string) => (reads(selectedColor) >= reads(own) ? selectedColor : own)
    // qiyu-diary patch (2026-12-05): the options beneath the lens are painted again only when they may have changed.
    // The engine repaints a moving lens's layers on every frame, but the lens moves over options that stay where they
    // are: walking them (computed styles, text ranges, icons) for each of the ~50 frames of a tab switch cost a phone
    // ~45 ms a frame and held up the page being opened. A change to the options (a class, the selected tab, a label),
    // their size or the theme paints them again, at once and once more when a colour transition it started has played
    // out (SETTLE_PAINT ms later: not on each of its frames, which made an image of every icon in every passing colour).
    // An icon that has just loaded paints them again too. Returning false keeps the textures the engine already has.
    let paintGen = 0
    let paintedKey = ''
    let settleTimer = 0
    let iconRaf = 0
    let themeStale = false
    let hasAround = false
    let slideFrame = 0
    const bump = () => {
      paintGen++
    }
    const scheduleSettle = () => {
      clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        bump()
        if (active) {
          view.dirty = true
          engine.wake()
        }
      }, SETTLE_PAINT)
    }
    const changed = () => {
      bump()
      scheduleSettle()
    }
    const onIconLoad = () => {
      if (iconRaf) return
      iconRaf = requestAnimationFrame(() => {
        iconRaf = 0
        bump()
        if (active) {
          view.dirty = true
          engine.wake()
        }
      })
    }
    const mx: Spring = { x: 0, v: 0 }
    const my: Spring = { x: 0, v: 0 }
    const mw: Spring = { x: 0, v: 0 }
    const mh: Spring = { x: 0, v: 0 }
    /** Corner radius (px) of a rounded-rectangle lens; it travels with the size. */
    const mr: Spring = { x: 0, v: 0 }
    const press: Spring = { x: 0, v: 0 }
    /** The size of glass that appears apart from the selection: it grows out of the press, 0 to 1. */
    const bud: Spring = { x: 1, v: 0 }
    const place = (b: Box) => {
      mx.x = b.x
      my.x = b.y
      mw.x = b.w
      mh.x = b.h
      mr.x = b.r ?? Math.min(b.w, b.h) / 2
      mx.v = my.v = mw.v = mh.v = mr.v = 0
    }
    const OPTION_SEL = '[role="radio"], [role="tab"], [data-glass-option]'
    const options = () => {
      const { rect: a, sx, sy } = scaleOf(root)
      const list: { el: HTMLElement; x: number; y: number; w: number; h: number }[] = []
      for (const el of root.querySelectorAll<HTMLElement>(OPTION_SEL)) {
        const b = el.getBoundingClientRect()
        const w = b.width / sx
        const h = b.height / sy
        // Exclude hidden options (e.g. .wide-only /tags on mobile) so their 0x0 rect never pollutes drag bounds.
        if (w < 1 || h < 1) continue
        list.push({ el, x: (b.left - a.left) / sx + w / 2, y: (b.top - a.top) / sy + h / 2, w, h })
      }
      return list
    }
    const nearest = (x: number, y: number) => {
      let best: ReturnType<typeof options>[number] | null = null
      let d = Infinity
      for (const o of options()) {
        const dd = Math.abs(o.x - x) + Math.abs(o.y - y) * 4
        if (dd < d) {
          d = dd
          best = o
        }
      }
      return best
    }
    const stop = () => {
      active = false
      press.x = press.v = 0
      apart = leaving = false
      bud.x = 1
      bud.v = 0
      fade?.cancel()
      fade = null
      if (target) place(target)
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
      view.dirty = true
      clearTimeout(stopTimer)
      stopTimer = window.setTimeout(() => {
        stopTimer = 0
        const el = root.querySelector('[data-glass-highlight]')?.parentElement
        if (!active && el) {
          const nextColor = getComputedStyle(el).color
          if (nextColor !== selectedColor) {
            selectedColor = nextColor
            bump()
          }
        }
      }, 400)
    }
    const start = () => {
      if (active) return
      if (themeStale) {
        themeStale = false
        target = measure() ?? target
      }
      if (!target) return
      place(target)
      slideFrame = 0
      active = true
    }

    const view: GlassView = {
      canvas,
      box,
      host: root,
      ctx,
      bitmapCtx,
      dirty: false,
      visible: false,
      step: (dt, still) => {
        if (!active || !target) return false
        if (still) {
          stop()
          return false
        }
        let goal: Box = target
        if (dragX !== null) {
          const all = options()
          const near = nearest(dragX, dragY ?? my.x)
          if (near && all.length) {
            const xs = all.map((o) => o.x)
            goal = { x: clamp(dragX, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r }
          }
        } else if (apart) goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r } // Let go, it stays where it appeared.
        const spring = dragX !== null ? SPRINGS.drag : SPRINGS.slide
        const a = stepSpring(mx, goal.x, spring, dt)
        const b = stepSpring(my, goal.y, spring, dt)
        const c = stepSpring(mw, goal.w, spring, dt)
        const d = stepSpring(mh, goal.h, spring, dt)
        const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt)
        // The lens stays clear until it is within 6 % of an option's width from its target.
        const traveling = dragX === null && Math.hypot(mx.x - goal.x, my.x - goal.y) > target.w * 0.06
        // Glass apart from the selection stays clear, on its way out too.
        const open = pressed || traveling || apart
        if (!open || leaving) delete root.dataset.glassTraveling
        else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = ''
        const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
        const g = stepSpring(bud, leaving ? 0 : 1, SPRINGS.press, dt)
        if (leaving && bud.x < 0.02) {
          stop()
          return false
        }
        const moving = a || b || c || d || e || f || g
        if (!moving && !pressed && !apart) stop()
        return moving
      },
      lens: () => {
        if (!active || !target) return null
        // Glass that appears apart from the selection grows out of the press, whole and already
        // clear: the open lens, scaled about its centre.
        const s = clamp(bud.x, 0, 1.15)
        if (s < 0.02) return null
        slideFrame++
        const p = clamp(press.x, -0.12, 1.15)
        const pc = clamp(press.x)
        const frost = 1 - pc
        const padX = 16
        // Room for the larger of the lens and its target: it may travel between sizes.
        const tall = Math.max(target.h, mh.x)
        const padTop = Math.round(tall * 0.3 + 6)
        const padBottom = Math.round(tall * 1.1 + 8)
        const { rect: box, sx, sy } = scaleOf(root)
        // The optics follow the lens's own height, so they scale as it changes size.
        const unit = (mh.x / OPTION_UNITS) * s
        if (!(unit > 0) || root.offsetWidth < 2 || root.offsetHeight < 2) return null
        const swell = 1 + TRAVEL_H * p
        const hx = (mw.x / 2) * (1 + TRAVEL_W * p) * s
        const hy = (mh.x / 2) * swell * s
        const bevel = lerp(OPTION_UNITS * 0.42, 62 * OPTICS, pc)
        const pill = target.r === null
        // The highlight's corners, growing with the glass; a pill stays a pill.
        const radius = pill ? 999 : Math.min(mr.x * swell * s, hx, hy)
        return {
          left: -padX,
          top: -padTop,
          width: root.offsetWidth + 2 * padX,
          height: root.offsetHeight + padTop + padBottom,
          unit,
          cx: padX + mx.x,
          cy: padTop + my.x,
          hx,
          hy,
          radius,
          bodyX: 0,
          // Shading deeper than a square corner would meet in diagonal seams: the bevel stays
          // within the corner, and the bend keeps the depth it has on a pill.
          bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
          band: pill ? undefined : bevel * 0.35,
          shadow: 0.12 * lerp(0.55, 1, pc),
          shadowSoftness: 34 * OPTICS * lerp(0.6, 1, pc),
          shadowOffset: 22 * OPTICS * lerp(0.5, 1, pc),
          strength: pc,
          color,
          surface,
          edgeClear: 0,
          refraction: {
            same: (bw, bh, devW, devH, dpr) => {
              const key = `${bw}x${bh}|${devW}x${devH}|${dpr}|${dpr}|${padTop}|${root.offsetWidth}x${root.offsetHeight}|${selectedColor}|${paintGen}`
              return key === paintedKey
            },
            paint: (back, front) => {
              const at = back.getTransform()
              const key = `${back.canvas.width}x${back.canvas.height}|${front.canvas.width}x${front.canvas.height}|${at.a}|${at.d}|${padTop}|${root.offsetWidth}x${root.offsetHeight}|${selectedColor}|${paintGen}`
              if (key === paintedKey) return false
              paintedKey = key
              back.translate(padX, padTop)
              front.translate(padX, padTop)
              paintOptions(back, front, root, selectedColor, through, onIconLoad)
            },
            refract: lerp(6, 37, pc) * OPTICS * lerp(0.06, 1, pc),
            magnify: 0.12 * pc,
            dispersion: dispersionRef.current * pc,
            blurCenter: lerp(0.35, 4, frost),
            blurEdge: lerp(2.2, 4, frost),
            frost,
          },
          cursorLight: true,
          pointerLight: true,
          // What the lens's rim mirrors while it travels (clear): pinned to target.h (no spring churn),
          // and skipped on Frame 1-2 of a cold slide so route commit + label upload stay unblocked.
          reflection:
            hasAround || slideFrame > 2
              ? {
                  height: target.h,
                  paint: (around, reach) => {
                    hasAround = true
                    drawAround(around, document.body, { left: box.left - padX * sx, top: box.top - padTop * sy, width: (root.offsetWidth + 2 * padX) * sx, height: (root.offsetHeight + padTop + padBottom) * sy }, reach, {
                      skip: (el) => el === boxRef.current || el === canvas || el.hasAttribute('data-glass-skip') || el.hasAttribute('data-glass-layer'),
                      onStale: () => {
                        view.dirty = true
                        engine.wake()
                      },
                    })
                  },
                }
              : undefined,
          screenX: box.left + mx.x * sx,
          screenY: box.top + my.x * sy,
        }
      },
      // The flat highlight hides only once the lens has drawn its first frame.
      drawn: () => {
        if (!active || 'glassMoving' in root.dataset) return
        root.dataset.glassMoving = ''
        root.dataset.glassTraveling = ''
      },
      lost: () => {
        bump()
        hasAround = false
        clearTimeout(holdTimer)
        clearTimeout(graceTimer)
        clearTimeout(stopTimer)
        if (iconRaf) {
          cancelAnimationFrame(iconRaf)
          iconRaf = 0
        }
        pressed = false
        finger = -1
        dragX = dragY = null
        stop()
      },
    }

    const measure = (): Box | null => {
      const hl = root.querySelector<HTMLElement>('[data-glass-highlight]')
      const el = hl?.parentElement
      if (!hl || !el) return null
      const { rect: a, sx, sy } = scaleOf(root)
      const b = el.getBoundingClientRect()
      const w = b.width / sx
      const h = b.height / sy
      if (w < 2 || h < 2) return null
      const c = engine.resolveColor(getComputedStyle(hl).backgroundColor)
      color = [c[0], c[1], c[2]]
      const s = engine.resolveColor(surfaceColorOf(root.parentElement))
      surface = [s[0], s[1], s[2]]
      const t = engine.resolveColor(getComputedStyle(root).backgroundColor)
      track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
      const st = getComputedStyle(el)
      if (!active) selectedColor = st.color
      // The corners the highlight shows: its own, or its option's when the option clips it.
      let r = cornerOf(hl, w, h)
      if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, w, h))
      return { x: (b.left - a.left) / sx + w / 2, y: (b.top - a.top) / sy + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r }
    }
    const sync = (slide: boolean) => {
      const wasThemeStale = themeStale
      themeStale = false
      const keepColor = selectedColor
      const old = target
      const next = measure()
      const same =
        !!next &&
        !!old &&
        Math.abs(next.x - old.x) < 0.5 &&
        Math.abs(next.y - old.y) < 0.5 &&
        Math.abs(next.w - old.w) < 0.5 &&
        Math.abs(next.h - old.h) < 0.5 &&
        next.r === old.r
      if (same) return
      // Glass that appeared under the press is the selection's lens from here on: it settles.
      if (apart) {
        apart = leaving = false
        clearTimeout(graceTimer)
        fade?.cancel()
        fade = null
      }
      if (!slide || byKey || !next || !old || !view.visible || reduced.matches) {
        target = next
        if (active && !pressed) stop()
        return
      }
      if (!wasThemeStale) selectedColor = keepColor
      start()
      target = next
      engine.wake()
    }
    syncRef.current = sync
    sync(false)

    // Press, drag, release. The pointer is not captured: a tap still clicks the option.
    let downX = 0
    let downY = 0
    let moved = false
    let suppressClickTimer = 0
    const clearSuppressClick = () => {
      if (!suppressClickTimer) return
      clearTimeout(suppressClickTimer)
      suppressClickTimer = 0
      root.removeEventListener('click', suppressNativeClick, true)
    }
    const suppressNativeClick = (ev: MouseEvent) => {
      if (!ev.isTrusted) return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      clearSuppressClick()
    }
    const localX = (e: PointerEvent) => {
      const { rect, sx } = scaleOf(root)
      return (e.clientX - rect.left) / sx
    }
    const localY = (e: PointerEvent) => {
      const { rect, sy } = scaleOf(root)
      return (e.clientY - rect.top) / sy
    }
    // Glass appears under a press held on another option: it grows out of the press, already
    // clear, while the selected highlight fades. Nothing is chosen until the press is let go.
    const appear = () => {
      holdTimer = 0
      if (!pressed || active || !view.visible) return
      if (themeStale) {
        themeStale = false
        target = measure() ?? target
      }
      if (!target) return
      const x = dragX ?? downX
      const near = nearest(x, downY)
      if (!near) return
      const xs = options().map((o) => o.x)
      if (!xs.length) return
      place({ x: clamp(x, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r })
      bud.x = bud.v = 0
      press.x = 1
      press.v = 0
      slideFrame = 0
      apart = active = true
      dragX = x
      dragY = downY
      // 140 ms: the highlight is gone, and on the way out back, before the glass has grown or gone.
      const hl = root.querySelector('[data-glass-highlight]')
      fade = hl?.animate([{ opacity: getComputedStyle(hl).opacity }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'both' }) ?? null
      engine.wake()
    }
    // The press chose nothing: the glass goes back into the point it grew from, and the highlight returns.
    const leave = () => {
      graceTimer = 0
      if (!apart || pressed) return
      leaving = true
      fade?.reverse()
      engine.wake()
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== finger) return
      const x = localX(e)
      if (!moved && Math.abs(x - downX) < 4) return
      moved = true
      dragX = x
      // Dragged before it was held long enough: the glass appears now.
      if (holdTimer) {
        clearTimeout(holdTimer)
        appear()
      }
      engine.wake()
    }
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== finger) return
      finger = -1
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      holdTimer = 0
      pressed = false
      if (moved && dragX !== null && e.type === 'pointerup') {
        const near = nearest(dragX, dragY ?? my.x)
        if (near && !near.el.querySelector('[data-glass-highlight]')) {
          // Suppress the browser's immediately-following native click on 4px touch-slips so the option is never clicked twice.
          clearSuppressClick()
          root.addEventListener('click', suppressNativeClick, true)
          suppressClickTimer = window.setTimeout(clearSuppressClick, 50)
          near.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
          near.el.click()
        } else apart = false // Dragged back over the selected option, the glass settles on it like any dragged lens.
      }
      // Let go where it appeared: the click that follows chooses the option. A press that is
      // cancelled, or one no click follows, chooses nothing.
      if (apart) {
        if (e.type === 'pointercancel') leave()
        else graceTimer = window.setTimeout(leave, GRACE)
      }
      dragX = dragY = null
      engine.wake()
    }
    const onDown = (e: PointerEvent) => {
      byKey = false
      if (e.button !== 0 || finger !== -1 || reduced.matches || !target || !view.visible) return
      const option = e.target instanceof Element ? e.target.closest(OPTION_SEL) : null
      if (!option) return
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      // A new press ends glass that was on its way out.
      clearSuppressClick()
      if (leaving) stop()
      pressed = true
      finger = e.pointerId
      moved = false
      downX = localX(e)
      downY = localY(e)
      // The glass opens where the press lands. On the selected option the lens opens in place,
      // at once. On another, a quick click sends the lens travelling as ever; held (HOLD) or
      // dragged, the press has glass appear under it.
      const other = !active && !option.querySelector('[data-glass-highlight]') && !option.matches(':disabled, [aria-disabled="true"], [data-disabled]')
      if (other) holdTimer = window.setTimeout(appear, HOLD)
      else start()
      addEventListener('pointermove', onMove)
      addEventListener('pointerup', onUp)
      addEventListener('pointercancel', onUp)
      engine.wake()
    }
    const onKey = () => {
      byKey = true
    }
    root.addEventListener('pointerdown', onDown)
    root.addEventListener('keydown', onKey, { capture: true })
    const touchAction = root.style.touchAction
    root.style.touchAction = 'pan-y'
    const io = new IntersectionObserver(([entry]) => {
      view.visible = entry.isIntersecting
    })
    io.observe(root)
    const ro = new ResizeObserver(() => {
      hasAround = false
      changed()
      if (!active) sync(false)
    })
    ro.observe(root)
    // (The lens's own canvas/wrapper and its own state attributes are left out: the engine moves and sizes
    // the wrapper, and glass-lens toggles data-glass-moving / data-glass-traveling itself. Highlight elements,
    // aria-* / tabindex changes, and transient .is-pressed / .bump classes do not change steady-state labels;
    // option class switches like .on start a 200ms CSS color transition, so deferring via scheduleSettle() avoids
    // sampling mid-transition RGB colors and allocating throwaway data:image/svg+xml images.)
    const stripTransient = (cls: string | null) =>
      (cls ?? '')
        .split(/\s+/)
        .filter((c) => c && c !== 'is-pressed' && c !== 'bump')
        .join(' ')
    const mo = new MutationObserver((records) => {
      let structural = false
      let classChanged = false
      for (const r of records) {
        if (r.target === box || r.target === canvas) continue
        if (r.type === 'attributes') {
          const name = r.attributeName!
          if (r.target === root && (name === 'data-glass-moving' || name === 'data-glass-traveling')) continue
          if (name === 'aria-current' || name === 'aria-selected' || name === 'aria-checked' || name === 'tabindex') continue
          const cur = (r.target as Element).getAttribute(name)
          if (r.oldValue === cur) continue
          if (name === 'class') {
            if (stripTransient(r.oldValue) !== stripTransient(cur)) classChanged = true
            continue
          }
          structural = true
          break
        }
        if (r.type === 'childList') {
          const nodes = [...r.addedNodes, ...r.removedNodes]
          if (nodes.length && nodes.every((n) => n instanceof Element && n.hasAttribute('data-glass-highlight'))) continue
        }
        structural = true
        break
      }
      if (structural) changed()
      else if (classChanged) scheduleSettle()
    })
    mo.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true })
    const onTheme = () => {
      bump()
      hasAround = false
      if (!active) {
        // Idle lens: defer style/layout re-measure until the next interaction or selection change
        // so theme switching pays zero forced reflow or timer cost.
        themeStale = true
        return
      }
      themeStale = false
      const prevColor = selectedColor
      measure()
      const el = root.querySelector('[data-glass-highlight]')?.parentElement
      if (el) selectedColor = getComputedStyle(el).color
      if (selectedColor !== prevColor) bump()
      changed()
      view.dirty = true
      engine.wake()
    }
    const themeMo = new MutationObserver(onTheme)
    themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    engine.add(view)

    return () => {
      engine.remove(view)
      try {
        if (bitmapCtx) bitmapCtx.transferFromImageBitmap(null)
        else ctx?.clearRect(0, 0, canvas.width, canvas.height)
      } catch {
        // Ignore teardown errors if the context was already lost.
      }
      io.disconnect()
      ro.disconnect()
      mo.disconnect()
      themeMo.disconnect()
      clearTimeout(settleTimer)
      clearTimeout(stopTimer)
      clearSuppressClick()
      if (iconRaf) cancelAnimationFrame(iconRaf)
      root.removeEventListener('pointerdown', onDown)
      root.removeEventListener('keydown', onKey, { capture: true })
      removeEventListener('pointermove', onMove)
      removeEventListener('pointerup', onUp)
      removeEventListener('pointercancel', onUp)
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      fade?.cancel()
      root.style.touchAction = touchAction
      syncRef.current = null
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
    }
  }, [disabled])

  useEffect(() => {
    syncRef.current?.(true)
  }, [value])

  return (
    <>
      <GlassStyles />
      <span
        ref={boxRef}
        aria-hidden
        data-glass-layer=""
        style={{ position: 'absolute', zIndex: 30, maxWidth: 'none', pointerEvents: 'none', overflow: 'hidden', width: 0, height: 0 }}
      >
        <canvas
          ref={canvasRef}
          style={{ position: 'absolute', left: 0, bottom: 0, width: '100%', height: '100%', maxWidth: 'none', pointerEvents: 'none', display: 'block' }}
        />
      </span>
    </>
  )
}

export default GlassLens
