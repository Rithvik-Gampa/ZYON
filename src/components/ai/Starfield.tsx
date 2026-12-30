import { memo, useEffect, useRef } from 'react';
import './starfield.css';

function paintStars(ctx: CanvasRenderingContext2D, w: number, h: number, aspect: number, near: boolean) {
  // Make rotations and page changes return to a familiar sky.
  let seed = near ? 21849 : 15973;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const count = Math.min(4200, w * h * 0.00165) * (near ? 0.09 : 1);
  const tones = ['#b5caff', '#86b7ff', '#f3f7ff', '#acb1ef', '#84e1ff'];
  for (let i = 0; i < count; i++) {
    const x = random();
    const y = random();
    const magnitude = random() ** 3;
    const band = y - 0.35 + 0.3 * (x - 0.5) * aspect;
    const light = Math.exp(-band * band * 14);
    const quiet = Math.abs(x - 0.5) < 0.2 && y > 0.52;
    const alpha = (near ? 0.33 + magnitude * 0.6 : 0.19 + magnitude * 0.53)
      * (0.6 + light * 0.4) * (quiet ? 0.48 : 1);
    const radius = near ? 0.58 + magnitude * 0.68 : 0.32 + magnitude * 0.45;
    const color = tones[Math.floor(random() * tones.length)];
    const px = x * w;
    const py = y * h;
    if (near && magnitude > 0.65) {
      const glow = ctx.createRadialGradient(px, py, 0, px, py, 9);
      glow.addColorStop(0, color);
      glow.addColorStop(0.3, color + '45');
      glow.addColorStop(1, color + '00');
      ctx.fillStyle = glow;
      ctx.globalAlpha = alpha * 0.32;
      ctx.fillRect(px - 9, py - 9, 18, 18);
      if (magnitude > 0.94) {
        ctx.globalAlpha = alpha * 0.6;
        ctx.fillRect(px - 4, py - 0.34, 8, 0.68);
        ctx.fillRect(px - 0.34, py - 6, 0.68, 12);
      }
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

interface StarfieldProps {
  reducedMotion: boolean;
  dimmed: boolean;
}

export const Starfield = memo(function Starfield({ reducedMotion, dimmed }: StarfieldProps) {
  const sky = useRef<HTMLDivElement>(null);
  const dust = useRef<HTMLCanvasElement>(null);
  const far = useRef<HTMLCanvasElement>(null);
  const near = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const field = sky.current!;
    const clouds = dust.current!;
    const planes = [far.current!, near.current!];
    let pending: number | undefined;
    let size = '';
    let worker: Worker | undefined;
    const stopWorker = () => {
      worker?.terminate();
      worker = undefined;
    };

    const bakeDust = (width: number, height: number, aspect: number) => {
      stopWorker();
      // If workers are restricted, the CSS illumination and both star planes remain.
      if (!window.Worker) return;
      try {
        const job = new Worker(new URL('./skyDust.worker.ts', import.meta.url), { type: 'module' });
        worker = job;
        job.onmessage = (event: MessageEvent<Uint8ClampedArray<ArrayBuffer>>) => {
          if (job !== worker) return;
          stopWorker();
          clouds.width = width;
          clouds.height = height;
          const pixels = new ImageData(event.data, width, height);
          clouds.getContext('2d', { alpha: false })?.putImageData(pixels, 0, 0);
        };
        job.onerror = () => { if (worker === job) stopWorker(); };
        job.postMessage({ width, height, aspect });
      } catch {
        stopWorker();
      }
    };

    const paint = () => {
      if (document.hidden) return;
      const w = planes[0].clientWidth;
      const h = planes[0].clientHeight;
      const key = [w, h, window.devicePixelRatio].join('/');
      if (!w || !h || key === size) return;
      size = key;
      const aspect = Math.min(2.1, Math.max(0.78, w / h));
      const ratio = Math.min(0.36, Math.sqrt(96000 / (w * h)));
      bakeDust(Math.ceil(w * ratio), Math.ceil(h * ratio), aspect);
      const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(2600000 / (w * h)));
      planes.forEach((plane, i) => {
        plane.width = Math.round(w * dpr);
        plane.height = Math.round(h * dpr);
        const layer = plane.getContext('2d');
        if (!layer) return;
        layer.scale(dpr, dpr);
        paintStars(layer, w, h, aspect, i === 1);
      });
    };
    const updateVisibility = () => {
      field.toggleAttribute('data-hidden', document.hidden);
      if (document.hidden && worker) {
        stopWorker();
        size = '';
      } else if (!document.hidden) paint();
    };
    const observer = new ResizeObserver(() => {
      // Keep the cached sky stretched during a drag or mobile keyboard transition.
      window.clearTimeout(pending);
      pending = window.setTimeout(paint, 140);
    });
    observer.observe(field);
    document.addEventListener('visibilitychange', updateVisibility);
    updateVisibility();
    return () => {
      window.clearTimeout(pending);
      stopWorker();
      observer.disconnect();
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (reducedMotion || dimmed) return;
    const plane = near.current!;
    const finePointer = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
    function move(event: PointerEvent) {
      if (document.hidden || !finePointer.matches || event.pointerType !== 'mouse') return;
      const x = 0.5 - event.clientX / window.innerWidth;
      const y = 0.5 - event.clientY / window.innerHeight;
      plane.style.transform = `translate3d(${x * 12}px, ${y * 10}px, 0)`;
    }
    window.addEventListener('pointermove', move, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      plane.style.removeProperty('transform');
    };
  }, [dimmed, reducedMotion]);

  return (
    <div ref={sky} aria-hidden="true" className="cs-sky" data-dimmed={dimmed} data-reduced={reducedMotion}>
      <canvas ref={dust} />
      <canvas ref={far} />
      <div className="cs-sky-drift"><canvas ref={near} /></div>
    </div>
  );
});
