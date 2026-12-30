import { outputMeter } from '../../services/sarvamSpeech';
import { memo, useLayoutEffect, useRef, type RefObject } from 'react';
import type { AudioMeterSnapshot } from '../../services/liveConversationEngine';
import { canReadMeter, visiblePhase, type Activity } from './activity';
import { createOrbRenderer, type OrbFrame } from './orbRenderer';
import { createOrbFallback } from './orbFallback';
import './sphere.css';

type Dock = 'home' | 'camera' | 'live' | null;
interface Props extends Activity {
  target: Dock;
  meter: RefObject<AudioMeterSnapshot>;
  camera: boolean;
  reducedMotion: boolean;
}

const approaches = ['listening','thinking','speaking','muted','starting','reconnecting','error'] as const;
const lowPower = () => (navigator.hardwareConcurrency || 8) <= 4 || matchMedia('(pointer: coarse)').matches;

// A single canvas survives route and conversation changes. Only the optical centre moves.
// Its transparent perimeter is reserved for soft scattering around the 72% glass body.
export const IntelligenceSphere = memo(function IntelligenceSphere(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const input = useRef(props);
  const sync = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    input.current = props;
    sync.current();
  });

  useLayoutEffect(() => {
    const container = host.current!;
    const canvas = document.createElement('canvas');
    container.append(canvas);
    let renderer: ReturnType<typeof createOrbRenderer>;
    let activeCanvas = canvas;
    let fallback = false;
    let running = true;
    let anchor: HTMLElement | null = null;
    let dock: Dock = null;
    let diameter = 0;
    let renderId = 0;
    let scrollId = 0;
    let last = 0;
    let tick = 0;
    let sampleCount = 0;
    let cost = 0;
    let cursorX = 0;
    let cursorY = 0;
    let dirty = true;
    let visible = true;
    let flight: Animation | undefined;
    let lastTarget = '';
    let lowSince = 0;
    let landing = 0;
    const economy = lowPower();
    let quality = economy ? .69 : 1;
    const bands = new Array<number>(24).fill(0);
    const frame: OrbFrame = { time:0, energy:0, bands, listening:0, thinking:0, speaking:0, muted:0, starting:0, reconnecting:0, error:0, x:0, y:0, quality };
    function software() {
      fallback = true;
      activeCanvas = document.createElement('canvas');
      container.replaceChildren(activeCanvas);
      renderer = createOrbFallback(activeCanvas);
      activeCanvas.dataset.renderer = 'canvas2d';
    }
    function init() {
      try {
        renderer = createOrbRenderer(canvas);
        activeCanvas = canvas;
        activeCanvas.dataset.renderer = 'webgl2';
        fallback = false;
        container.replaceChildren(canvas);
      } catch { software(); }
    }
    function onLoss(event: Event) {
      event.preventDefault();
      if (!running || fallback) return;
      renderer.dispose();
      software();
      schedule(true);
    }
    function onRestore() {
      if (!running) return;
      renderer.dispose();
      init();
      schedule(true);
    }

    function schedule(force = false) {
      if (force) dirty = true;
      if (renderId || !running || !anchor || !visible || document.hidden ||
          (input.current.reducedMotion && !dirty)) return;
      renderId = requestAnimationFrame(render);
    }

    function render(now: number) {
      renderId = 0;
      if (!anchor || !running || !visible || document.hidden) return;
      const state = input.current;
      const still = state.reducedMotion;
      const small = dock === 'camera' && now > landing;
      if (quality <= .41 && !state.camera && !small && now - lowSince > 10000) {
        quality = .55;
        sampleCount = cost = 0;
      }
      const interval = small ? 48 : fallback ? 46 : state.camera || quality <= .41 ? 31 : 0;
      if (!dirty && (still || now - last < interval)) { schedule(); return; }

      // Change resolution after sustained frame pressure. Avoid reallocating on every layout tick.
      const elapsed = last ? Math.min(100, now - last) : 16;
      last = now;
      if (!still && !fallback && !small && !state.camera && !dirty && now > landing) {
        cost += elapsed;
        if (++sampleCount === 50) {
          const avg = cost / sampleCount;
          if (avg > 22 && quality > .41) {
            quality = Math.max(.4, quality - .2);
            if (quality <= .41) lowSince = now;
          }
          else if (avg < 17.5 && quality > .41) quality = Math.min(economy ? .8 : 1, quality + .1);
          sampleCount = cost = 0;
        }
      }
      const detail = small || state.camera ? .52 : quality;
      const dpr = fallback ? 1 : Math.min(1.7, Math.max(economy ? 1.22 : 1.45, devicePixelRatio)) * (.45 + detail * .55);
      const pixels = Math.max(140, Math.min(fallback ? (economy ? 350 : 420) : 940, Math.round(diameter / .72 * dpr)));
      if (activeCanvas.width !== pixels && (!small && dock !== 'camera' || now >= landing || !tick || still)) {
        activeCanvas.width = activeCanvas.height = pixels;
      }
      const phase = visiblePhase(state);
      const blend = still ? 1 : 1 - Math.exp(-elapsed / 210);
      const output = !still && phase === 'speaking' ? outputMeter() : null;
      const signal = output ?? state.meter.current;
      const read = !still && (Boolean(output) || canReadMeter(state)) && signal.isTrackLive;
      const level = read ? Math.min(1, Math.max(0, signal.rms - .008) * 4) : 0;
      const response = 1 - Math.exp(-elapsed / (level > frame.energy ? 54 : 160));
      frame.energy = still ? 0 : frame.energy + (level - frame.energy) * response;
      for (let i = 0; i < bands.length; i++) {
        bands[i] = read ? bands[i] + ((signal.bands[i] || 0) - bands[i]) * response : 0;
      }
      for (const channel of approaches) {
        const to = channel === 'error' ? phase === 'error' || phase === 'stopped'
          : channel === 'muted' ? phase === 'paused' : phase === channel;
        const strength = channel === 'speaking' && output ? Math.min(1, frame.energy * 2) : Number(to);
        frame[channel] += (strength - frame[channel]) * blend;
      }
      frame.time += still ? 0 : elapsed / 1000;
      frame.quality = detail;
      frame.x += ((still ? 0 : cursorX) - frame.x) * blend;
      frame.y += ((still ? 0 : cursorY) - frame.y) * blend;
      renderer.draw(frame);
      if (!tick++) container.dataset.formed = 'true';
      dirty = false;
      if (!still) schedule();
    }

    function locate(move = false) {
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const size = Math.min(rect.width, rect.height);
      const centreX = rect.left + rect.width / 2;
      const centreY = rect.top + rect.height / 2;
      const within = size > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
      if (visible !== within || diameter !== size) dirty = true;
      visible = within;
      const transform = 'translate3d(' + centreX + 'px,' + centreY + 'px,0) scale(' + size / 360 + ')';
      const old = lastTarget;
      if (old !== transform) {
        lastTarget = transform;
        const origin = flight && flight.playState === 'running' ? getComputedStyle(container).transform : old;
        flight?.cancel();
        container.style.transform = transform;
        if (move && old && !input.current.reducedMotion) {
          landing = performance.now() + 520;
          flight = container.animate([{transform:origin},{transform}], {
            duration:520, easing:'cubic-bezier(.22,.8,.23,1)',
          });
        }
      }
      diameter = size;
      schedule();
    }
    const observe = new ResizeObserver(() => locate());
    function align() {
      const state = input.current;
      const next = state.target && document.querySelector<HTMLElement>('[data-sphere-target="' + state.target + '"]');
      if (next !== anchor) {
        const move = !!anchor && !!next;
        observe.disconnect();
        anchor = next;
        dock = state.target;
        container.dataset.dock = dock || 'hidden';
        if (anchor) {
          observe.observe(anchor);
          if (anchor.parentElement) observe.observe(anchor.parentElement);
          locate(move);
        } else {
          last = 0;
          flight?.cancel();
          container.style.removeProperty('transform');
          lastTarget = '';
        }
      }
      if (state.reducedMotion) flight?.cancel();
      // Ignore queued transcript updates for decorative motion when still.
      container.dataset.phase = visiblePhase(state);
      if (!state.reducedMotion || dirty || !tick || container.dataset.stillPhase !== container.dataset.phase) {
        container.dataset.stillPhase = state.reducedMotion ? container.dataset.phase : '';
        schedule(true);
      }
    }
    function onVisibility() {
      last = 0;
      if (!document.hidden) { locate(); schedule(true); }
      else { cancelAnimationFrame(renderId); renderId = 0; }
    }
    function onScroll() {
      if (!scrollId && anchor) scrollId = requestAnimationFrame(() => { scrollId = 0; locate(); });
    }
    function onPointer(e: PointerEvent) {
      if (input.current.reducedMotion || e.pointerType !== 'mouse') return;
      cursorX = e.clientX / innerWidth * 2 - 1;
      cursorY = e.clientY / innerHeight * 2 - 1;
    }

    init();
    sync.current = align;
    align();
    canvas.addEventListener('webglcontextlost', onLoss);
    canvas.addEventListener('webglcontextrestored', onRestore);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onScroll);
    window.addEventListener('scroll', onScroll, { passive:true });
    window.visualViewport?.addEventListener('resize', onScroll);
    window.visualViewport?.addEventListener('scroll', onScroll);
    window.addEventListener('pointermove', onPointer, { passive:true });
    return () => {
      running = false;
      sync.current = () => {};
      observe.disconnect();
      flight?.cancel();
      cancelAnimationFrame(renderId);
      cancelAnimationFrame(scrollId);
      renderer.dispose();
      canvas.removeEventListener('webglcontextlost', onLoss);
      canvas.removeEventListener('webglcontextrestored', onRestore);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('scroll', onScroll);
      window.visualViewport?.removeEventListener('resize', onScroll);
      window.visualViewport?.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointermove', onPointer);
      container.replaceChildren();
    };
  }, []);

  return <div className="orb-flight" ref={host} aria-hidden="true" />;
});
