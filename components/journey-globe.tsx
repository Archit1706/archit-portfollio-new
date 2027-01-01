'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from './theme-provider';
import { COUNTRY_COUNT, JOURNEY, JOURNEY_PLACES, PLACES, PlaceId } from '@/lib/journey-data';

/* =========================================================
   GEOMETRY — unit sphere, orthographic projection
   ========================================================= */
type Vec = [number, number, number];

const RAD = Math.PI / 180;
const GLOBE_SCALE = 0.4; // globe radius / canvas size; leaves room for raised arcs
const ARC_SEGMENTS = 72;
const STEP_MS = 5200;
const FLIGHT_DELAY_MS = 700;
const FLIGHT_MS = 1900;
const ARRIVED_MS = FLIGHT_DELAY_MS + FLIGHT_MS;
const SETTLE_MS = ARRIVED_MS + 400; // when paused, a chosen step runs this long, then freezes
const OVERVIEW = JOURNEY.length; // the step after the last: every arc lit, slow spin
const OVERVIEW_MS = 14000;

const toVec = (lon: number, lat: number): Vec => {
  const c = Math.cos(lat * RAD);
  return [c * Math.sin(lon * RAD), Math.sin(lat * RAD), c * Math.cos(lon * RAD)];
};

function buildArc(a: Vec, b: Vec): Vec[] {
  const angle = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  const lift = 0.05 + 0.1 * angle;
  return Array.from({ length: ARC_SEGMENTS + 1 }, (_, i) => {
    const t = i / ARC_SEGMENTS;
    const p = Math.sin((1 - t) * angle) / Math.sin(angle);
    const q = Math.sin(t * angle) / Math.sin(angle);
    const r = 1 + lift * Math.sin(Math.PI * t);
    return [(a[0] * p + b[0] * q) * r, (a[1] * p + b[1] * q) * r, (a[2] * p + b[2] * q) * r];
  });
}

const PLACE_VECS = Object.fromEntries(
  JOURNEY_PLACES.map((id) => [id, toVec(PLACES[id].lon, PLACES[id].lat)]),
) as Record<PlaceId, Vec>;

const ARCS = JOURNEY.flatMap((s, step) =>
  s.to.map((to) => ({ step, kind: s.kind, points: buildArc(PLACE_VECS[s.from], PLACE_VECS[to]) })),
);

const GRATICULE: Vec[][] = [
  ...Array.from({ length: 18 }, (_, i) =>
    Array.from({ length: 41 }, (_, j) => toVec(i * 20 - 180, j * 4 - 80))),
  ...Array.from({ length: 7 }, (_, i) =>
    Array.from({ length: 73 }, (_, j) => toVec(j * 5 - 180, i * 20 - 60))),
];

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const shortestTurn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

/* =========================================================
   GLOBE
   Nothing moves unless the clock runs: while playing, or while
   settling (a step picked during a pause plays its own flight
   once, then freezes). Dragging holds the clock.
   ========================================================= */
export function JourneyGlobe() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redrawRef = useRef<() => void>(() => {});
  const { theme, accentHue } = useTheme();

  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [stillMode, setStillMode] = useState(false); // reduced motion: steps only, no autoplay

  // Mutable state read by the draw loop, so it never restarts on a step change.
  const view = useRef({
    step: 0, elapsed: 0, clock: 0, playing: true, settling: false, dirty: true, reduced: false,
    lon: JOURNEY[0].focus[0], lat: JOURNEY[0].focus[1],
    dragging: false, held: false, // held: the visitor turned the globe; stop steering until the next step
  });

  const goTo = useCallback((next: number) => {
    Object.assign(view.current, { step: next, elapsed: 0, held: false, settling: true, dirty: true });
    setStep(next);
    redrawRef.current();
  }, []);

  const setPlay = useCallback((next: boolean) => {
    const v = view.current;
    v.playing = next;
    v.settling = false;
    setPlaying(next);
    if (!next) return;
    v.held = false;
    // Already arrived: move on at once, so pressing play always shows a result.
    if (v.step !== OVERVIEW && v.elapsed >= ARRIVED_MS) goTo(v.step + 1);
  }, [goTo]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const v = view.current;
    let size = 0;
    let raf = 0;
    let last = 0;
    let visible = true;
    let coast: Vec[][] = [];
    let dots: Vec[] = [];
    let colors = { accent: '', text: '', muted: '', bg: '' };
    const font = `500 13px ${getComputedStyle(document.body).getPropertyValue('--font-jetbrains-mono') || 'monospace'}, monospace`;

    const readColors = () => {
      const css = getComputedStyle(document.documentElement);
      const get = (name: string) => css.getPropertyValue(name).trim();
      colors = { accent: get('--accent'), text: get('--text-primary'), muted: get('--text-muted'), bg: get('--bg') };
    };

    const draw = () => {
      if (!size) return;
      const R = size * GLOBE_SCALE;
      const C = size / 2;
      const sl = Math.sin(v.lon * RAD), cl = Math.cos(v.lon * RAD);
      const sp = Math.sin(v.lat * RAD), cp = Math.cos(v.lat * RAD);
      // Returns screen x, y and depth (positive faces the viewer).
      const project = ([x, y, z]: Vec): Vec => {
        const x1 = x * cl - z * sl;
        const z1 = x * sl + z * cl;
        return [C + R * x1, C - R * (y * cp - z1 * sp), y * sp + z1 * cp];
      };
      const hidden = (p: Vec) => p[2] < 0 && Math.hypot(p[0] - C, p[1] - C) < R;

      const strokeLines = (lines: Vec[][], color: string, front: number, back: number, width: number) => {
        const near = new Path2D();
        const far = new Path2D();
        for (const line of lines) {
          let prev = project(line[0]);
          let pen: Path2D | null = null;
          for (let i = 1; i < line.length; i++) {
            const p = project(line[i]);
            const path = p[2] >= 0 ? near : far;
            if (path !== pen) path.moveTo(prev[0], prev[1]);
            path.lineTo(p[0], p[1]);
            pen = path;
            prev = p;
          }
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.globalAlpha = back;
        ctx.stroke(far);
        ctx.globalAlpha = front;
        ctx.stroke(near);
      };

      ctx.clearRect(0, 0, size, size);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Halo and rim
      const halo = ctx.createRadialGradient(C, C, R * 0.86, C, C, R * 1.2);
      // Fade to clear accent: plain 'transparent' is clear black and greys the light theme
      const clear = colors.accent.replace(')', ' / 0)');
      halo.addColorStop(0, clear);
      halo.addColorStop(0.42, colors.accent);
      halo.addColorStop(1, clear);
      ctx.globalAlpha = 0.09;
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, size, size);
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = colors.muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(C, C, R, 0, Math.PI * 2);
      ctx.stroke();

      // Skeleton: see-through, with the far side fainter
      strokeLines(GRATICULE, colors.muted, 0.17, 0.06, 0.7);
      if (coast.length) strokeLines(coast, colors.text, 0.55, 0.12, 0.9);
      ctx.fillStyle = colors.muted;
      ctx.globalAlpha = 0.6;
      for (const d of dots) {
        const p = project(d);
        if (p[2] > 0.04) ctx.fillRect(p[0] - 0.7, p[1] - 0.7, 1.4, 1.4);
      }

      // Hops
      const overview = v.step === OVERVIEW;
      const flight = v.reduced ? 1 : easeInOut(clamp01((v.elapsed - FLIGHT_DELAY_MS) / FLIGHT_MS));
      const seen = new Set<PlaceId>();
      JOURNEY.forEach((s, i) => {
        if (i > v.step) return;
        seen.add(s.from);
        if (i < v.step || flight > 0.97) s.to.forEach((id) => seen.add(id));
      });

      ARCS.forEach((arc, n) => {
        if (arc.step > v.step) return;
        const current = arc.step === v.step;
        const pts = arc.points.map(project);
        const end = current ? flight * ARC_SEGMENTS : ARC_SEGMENTS;
        if (end <= 0) return;

        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = current ? 2 : 1.3;
        ctx.globalAlpha = current ? 1 : overview ? 0.75 : 0.32;
        ctx.setLineDash(arc.kind === 'remote' ? [5, 5] : []);
        ctx.beginPath();
        let down = false;
        for (let i = 0; i <= Math.floor(end); i++) {
          if (hidden(pts[i])) { down = false; continue; }
          if (down) ctx.lineTo(pts[i][0], pts[i][1]);
          else ctx.moveTo(pts[i][0], pts[i][1]);
          down = true;
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Travelling light: leads the arc on its first flight, then keeps commuting
        if (v.reduced || !(current || overview)) return;
        const head = current && flight < 1 ? end : (((overview ? v.clock / 2400 + n * 0.37 : (v.elapsed - ARRIVED_MS) / 2400) % 1) * ARC_SEGMENTS);
        for (let k = 0; k < 14; k++) {
          const i = Math.round(head - k * 0.9);
          if (i < 0 || hidden(pts[i])) continue;
          ctx.globalAlpha = (1 - k / 14) ** 2;
          ctx.fillStyle = k < 2 ? colors.text : colors.accent;
          ctx.beginPath();
          ctx.arc(pts[i][0], pts[i][1], 3.2 * (1 - k / 18), 0, Math.PI * 2);
          ctx.fill();
        }
      });

      // Cities. Overview labels skip near neighbours so they stay readable.
      const active = overview
        ? new Set<PlaceId>(['mumbai', 'chicago', 'seattle', 'seoul', 'germany'])
        : new Set<PlaceId>([JOURNEY[v.step].from, ...JOURNEY[v.step].to]);
      ctx.font = font;
      ctx.textBaseline = 'middle';
      for (const id of seen) {
        const p = project(PLACE_VECS[id]);
        if (p[2] < 0) continue;
        const on = active.has(id);
        ctx.fillStyle = colors.accent;
        ctx.globalAlpha = on ? 1 : 0.6;
        ctx.beginPath();
        ctx.arc(p[0], p[1], on ? 3.6 : 2.2, 0, Math.PI * 2);
        ctx.fill();
        if (!on) continue;

        if (!v.reduced) {
          const t = (v.clock / 2200) % 1;
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1;
          ctx.globalAlpha = (1 - t) * 0.7;
          ctx.beginPath();
          ctx.arc(p[0], p[1], 4 + t * 14, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (p[2] < 0.12) continue;

        const { name } = PLACES[id];
        const width = ctx.measureText(name).width;
        // Western US cities and anything near the right edge read leftwards.
        const left = id === 'california' || id === 'seattle' || (id === 'chicago' && !seen.has('seattle')) || p[0] + width + 16 > size;
        const x = left ? Math.max(4, p[0] - width - 12) : p[0] + 12;
        const y = p[1] + (id === 'chicago' && seen.has('seattle') ? 16 : 0);
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 5;
        ctx.strokeStyle = colors.bg;
        ctx.strokeText(name, x, y);
        ctx.fillStyle = colors.text;
        ctx.fillText(name, x, y);
      }
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      const dt = Math.min(64, now - (last || now));
      last = now;

      const running = !v.dragging && (v.playing || v.settling);
      if (running) {
        v.elapsed += dt;
        v.clock += dt;
        const limit = v.step === OVERVIEW ? OVERVIEW_MS : STEP_MS;
        if (v.playing && v.elapsed >= limit) {
          const next = v.step === OVERVIEW ? 0 : v.step + 1;
          Object.assign(v, { step: next, elapsed: 0, held: false });
          setStep(next);
        } else if (!v.playing && v.elapsed >= SETTLE_MS) {
          v.settling = false;
        }

        if (!v.held) {
          const k = 1 - Math.exp(-dt / 420);
          if (v.step === OVERVIEW) {
            v.lon += dt * 0.026;
            v.lat += (28 - v.lat) * k;
          } else {
            const [lon, lat] = JOURNEY[v.step].focus;
            v.lon += shortestTurn(v.lon, lon) * k;
            v.lat += (lat - v.lat) * k;
          }
        }
      }
      if (running || v.dirty) {
        draw();
        v.dirty = false;
      }
      raf = requestAnimationFrame(tick);
    };

    const start = () => {
      cancelAnimationFrame(raf);
      last = 0;
      if (visible && !v.reduced) raf = requestAnimationFrame(tick);
    };

    redrawRef.current = () => {
      readColors();
      v.dirty = true;
      if (!v.reduced) return;
      if (!v.held && v.step !== OVERVIEW) [v.lon, v.lat] = JOURNEY[v.step].focus;
      draw();
    };

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotion = () => {
      v.reduced = motion.matches;
      setStillMode(motion.matches);
      if (motion.matches) setPlay(false);
      redrawRef.current();
      start();
    };
    motion.addEventListener('change', onMotion);

    const resize = new ResizeObserver(([entry]) => {
      size = entry.contentRect.width;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    });
    readColors();
    resize.observe(canvas);

    const onScreen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      start();
    });
    onScreen.observe(canvas);
    onMotion();

    let cancelled = false;
    import('@/lib/globe-land').then(({ COASTLINES, LAND_DOTS }) => {
      if (cancelled) return;
      const unpack = (flat: number[]) =>
        Array.from({ length: flat.length / 2 }, (_, i) => toVec(flat[i * 2] / 10, flat[i * 2 + 1] / 10));
      coast = COASTLINES.map(unpack);
      dots = unpack(LAND_DOTS);
      redrawRef.current();
    });

    // Drag to turn. Vertical swipes still scroll the page on touch (touch-action: pan-y).
    let pressed = false;
    let px = 0, py = 0;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pressed = true;
      px = e.clientX; py = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!pressed) return;
      if (!v.dragging && Math.hypot(e.clientX - px, e.clientY - py) < 4) return; // a tap is not a drag
      v.dragging = v.held = v.dirty = true;
      const perPx = 1 / (size * GLOBE_SCALE * RAD);
      v.lon -= (e.clientX - px) * perPx;
      v.lat = Math.max(-80, Math.min(80, v.lat + (e.clientY - py) * perPx));
      px = e.clientX; py = e.clientY;
      if (v.reduced) draw();
    };
    const onUp = () => { pressed = v.dragging = false; };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      onScreen.disconnect();
      motion.removeEventListener('change', onMotion);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
    };
  }, [setPlay]);

  // ThemeProvider writes the CSS vars in its own effect, which runs after this one.
  useEffect(() => {
    const id = requestAnimationFrame(() => redrawRef.current());
    return () => cancelAnimationFrame(id);
  }, [theme, accentHue]);

  const overview = step === OVERVIEW;
  const now = overview
    ? {
        when: 'so far',
        kind: 'all hops',
        title: `${JOURNEY_PLACES.length} places, ${COUNTRY_COUNT} countries`,
        detail: 'Two moves, and remote work with everyone in between.',
      }
    : JOURNEY[step];

  return (
    <div>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Wireframe globe tracing my career from Mumbai to Seattle across ${COUNTRY_COUNT} countries. Each hop is described below.`}
        className="block w-full mx-auto"
        style={{ aspectRatio: '1', maxWidth: 540, marginBottom: -12, touchAction: 'pan-y' }}
        data-hover
      />

      <div className="mx-auto" style={{ maxWidth: 480 }}>
        <div style={{ minHeight: 116 }}>
          <div className="flex items-center gap-3 font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span style={{ color: 'var(--accent)' }}>{now.when}</span>
            {now.kind !== 'start' && (
              <span className="flex items-center gap-2">
                {!overview && (
                  <span aria-hidden="true" style={{ width: 20, borderTop: `2px ${now.kind === 'remote' ? 'dashed' : 'solid'} var(--accent)` }} />
                )}
                {now.kind === 'remote' ? 'worked remotely' : now.kind}
              </span>
            )}
          </div>
          <div className="font-serif text-xl mt-1">{now.title}</div>
          <p className="text-[14px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>{now.detail}</p>
        </div>

        <div className="flex items-center gap-3 mt-2">
          {!stillMode && (
            <button
              type="button"
              className="smooth shrink-0 rounded-md font-mono text-[11px] px-3 py-1.5"
              style={{ border: '1px solid var(--border-strong)', color: 'var(--text-primary)', minWidth: 68 }}
              onClick={() => setPlay(!playing)}
              aria-label={playing ? 'Pause the journey' : 'Play the journey'}
              data-hover
            >
              {playing ? 'pause' : 'play'}
            </button>
          )}
          <div className="flex flex-1 gap-1.5">
            {[...JOURNEY.map((s) => s.title), 'The whole journey'].map((title, i) => (
              <button
                key={title}
                type="button"
                className="flex-1 py-3"
                onClick={() => goTo(i)}
                aria-label={title}
                aria-current={i === step ? 'step' : undefined}
                title={title}
                data-hover
              >
                <span className="smooth block rounded-full" style={{ height: 3, background: i <= step ? 'var(--accent)' : 'var(--border-strong)', opacity: i === step || i > step ? 1 : 0.45 }} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
