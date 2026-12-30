import type { OrbFrame } from './orbRenderer';

const { sin, cos } = Math;
const saturate = (x: number) => Math.min(1, Math.max(0, x));
const peak = (x: number) => 1 / (1 + x * x);
const square = (x: number) => x * x;
const fourth = (x: number) => square(square(x));
const tone = (c: number) => 255 * (1 - 1 / (1 + c * (1 + c * 0.5)));

const STEPS = 88;
const STRIDE = 10;

// Bilinear splats avoid aliased strands without hundreds of stroke calls.
function deposit(
  field: Float32Array, width: number, intensity: number,
  x0: number, y0: number, x1: number, y1: number,
) {
  const dx = x1 - x0, dy = y1 - y0;
  const length = Math.sqrt(dx * dx + dy * dy);
  const samples = Math.max(1, Math.ceil(length));
  const light = intensity * length / samples;
  const strideX = dx / samples, strideY = dy / samples;
  for (let n = 0; n < samples; n++) {
    const sx = x0 + strideX * n, sy = y0 + strideY * n;
    if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= width - 1) continue;
    const k = (sy | 0) * width + (sx | 0);
    const fx = sx - (sx | 0), fy = sy - (sy | 0);
    field[k] += light * (1 - fx) * (1 - fy);
    field[k + 1] += light * fx * (1 - fy);
    field[k + width] += light * (1 - fx) * fy;
    field[k + width + 1] += light * fx * fy;
  }
}

/** A software-friendly counterpart to the two refracted layers in orbShaders.
 * All coordinates are measured in sphere radii. The owner schedules frames. */
export function createOrbFallback(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('A 2D canvas is required to draw the fallback.');
  const ctx = context;
  let previous: number | undefined;
  let time = 0;
  // Evaluate the expensive parts once per cross section, then interpolate
  // every fibre of the sheet through the same moving fold.
  const sections = new Float32Array((STEPS + 1) * STRIDE);

  let pixels: ImageData;
  let front: Float32Array;
  let back: Float32Array;

  function draw(frame: OrbFrame) {
    const { x, y, speaking, thinking, starting, muted, reconnecting, error } = frame;
    const energy = frame.energy * Math.max(frame.listening * (1 - muted), speaking);
    const dt = Math.min(0.1, Math.max(0, frame.time - (previous ?? frame.time)));
    previous = frame.time;
    time += dt * (1 + 1.35 * thinking + 0.3 * speaking + 0.55 * energy) * (1 - 0.88 * muted);
    const t = time;
    const width = canvas.width;
    if (width < 32) return;
    const px = 1 / (width * 0.36);
    const compact = width < 210;
    const radius = (0.994 + 0.006 * sin(t) + 0.041 * energy + speaking * (0.019 + 0.009 * sin(2.7 * t))) / px;
    const brightness = 1 - 0.45 * muted;

    const centre = (width - 1) / 2;
    const cx = centre + 0.008 * x * radius;
    const cy = centre + (0.009 * sin(t * 0.91) + 0.008 * y) * radius;
    if (pixels?.width !== width) {
      pixels = ctx.createImageData(width, width);
      front = new Float32Array(width * width);
      back = new Float32Array(width * width);
    } else {
      front.fill(0);
      back.fill(0);
    }

    function current(field: Float32Array, rear: boolean) {
      const phase = (rear ? 3.4 : 0) + t * 0.37;
      const angle = (rear ? 0.66 : -0.2) + 0.08 * sin(phase) + thinking * 0.26 * cos(phase);
      const axisX = cos(angle) * radius;
      const axisY = sin(angle) * radius;
      const offsetX = cx + (rear ? -0.08 : 0.05) * x * radius;
      const offsetY = cy + (rear ? -0.08 : 0.05) * y * radius;
      const steps = compact ? 42 : STEPS;
      for (let i = 0; i <= steps; i++) {
        const u = (i / steps - 0.5) * 2.5;
        const bend = sin(4.1 * u + phase);
        const j = i * STRIDE;
        const band = frame.bands[Math.floor(frame.bands.length * i / (steps + 1))] || 0;
        sections[j] = u + 0.024 * cos(7.8 * u + phase) + 0.011 * cos(13 * u - 2 * phase);
        sections[j + 1] = (rear ? -0.18 : 0.15) + 0.18 * bend + 0.059 * cos(9.8 * u - phase)
          + 0.023 * sin(19 * u + phase) + 0.01 * cos(35 * u - phase)
          + (energy * (0.032 + 0.07 * band) + speaking * 0.054) * sin(9 * u - 2.1 * t);
        sections[j + 2] = 0.32 * sin(3.8 * u - 0.57 * phase) + 0.08 * cos(13 * u + 0.4 * phase);
        sections[j + 3] = 0.22 + 0.19 * cos(5 * u + phase) + 0.068 * cos(11.1 * u - phase);
        sections[j + 4] = 0.18 * sin(6 * u - phase) + 0.047 * sin(15 * u + phase);
        sections[j + 5] = 0.15 * sin(3 * u + 1.2 * phase);
        sections[j + 6] = 0.041 * sin(12.9 * u + phase);
        sections[j + 7] = 0.041 * cos(12.9 * u + phase);
        sections[j + 8] = 0.012 * sin(16.5 * u + phase);
        sections[j + 9] = 0.012 * cos(16.5 * u + phase);
      }

      // Deposit subpixel light samples into the two depth planes. Density
      // peaks where the sheet folds over itself, producing bright caustics.
      const fibres = compact ? 32 : Math.round(64 + 56 * frame.quality);
      const power = (rear ? 0.72 + 0.44 * thinking : 1.1 + 0.25 * energy + 0.1 * speaking) * radius / fibres;
      for (let i = 0; i < fibres; i++) {
        const v = (2 * i + 1) / fibres - 1;
        const line = v * (0.49 + 0.67 * v * v) + 0.032 * sin(i * 19.3 + phase);
        const scatter = 0.8 + 0.2 * sin(phase + i * 0.73);
        const intensity = scatter * power * (1 - v ** 4) * (0.157 + 0.56 * fourth(cos(i * 27.16))) * peak(2.8 * v);
        const twist = sin(7 * line), lift = cos(7 * line);
        const fine = sin(18 * line), soft = cos(18 * line);
        let x0 = 0, y0 = 0;
        for (let j = 0; j <= steps * STRIDE; j += STRIDE) {
          const f = line * (1 + 0.37 * sections[j + 2]) + sections[j + 6] * lift + sections[j + 7] * twist;
          const u = sections[j] + f * (sections[j + 2] + f * sections[j + 5]);
          const w = sections[j + 1] + f * (sections[j + 3] + f * sections[j + 4])
            + sections[j + 8] * soft + sections[j + 9] * fine;
          const lens = 1.11 - (rear ? 0.12 : 0.097) * (u * u + w * w);
          const x1 = offsetX + (u * axisX - w * axisY) * lens;
          const y1 = offsetY + (u * axisY + w * axisX) * lens;
          if (j > 0) deposit(field, width, intensity, x0, y0, x1, y1);
          x0 = x1;
          y0 = y1;
        }
      }
    }
    current(back, true);
    current(front, false);

    const coreX = 0.05 * x + 0.04 * sin(t * 0.7);
    const key = -2.34 + 0.08 * sin(0.48 * t) + 0.12 * x;
    const keyX = cos(key) * 0.95, keyY = sin(key) * 0.95;
    const lightX = cos(t), lightY = sin(t);
    const colour = pixels.data;
    const rimWidth = 1 / (0.006 + 0.66 * px);
    const pulse = 0.12 * sin(t * 0.71);
    const progress = (t * 0.56) % 1;
    const waveStrength = 0.26 * (speaking + energy) * sin(Math.PI * progress);
    // Light from the two sheets is shaded against the curved surface normal.
    // The attenuation curve below keeps highlights soft when caustics meet.
    let k = 0;
    for (let row = 0; row < width; row++) {
      const v = (row - cy) / radius;
      for (let col = 0; col < width; col++, k++) {
        const u = (col - cx) / radius;
        const r2 = u * u + v * v;
        const p = k * 4;
        if (r2 > 1.5625) { colour[p + 3] = 0; continue; }
        const r = Math.sqrt(r2);
        const e = r - 1 - (0.003 + energy * 0.012) *
          (u * (u * u - 3 * v * v) * lightX + v * (3 * u * u - v * v) * lightY);
        const arc = e + 0.02 + 0.018 * (u * u - v * v) * lightX;
        const edge = peak(e * rimWidth) + 0.29 * peak(arc * rimWidth * 1.6);
        const halo = peak(e * 15);
        const shade = saturate(0.47 + 0.46 * u + 0.26 * v + pulse);
        const shine = 0.23 + 0.95 * (keyX * u + keyY * v) ** 2;
        const fade = saturate((1.25 - r) * 8);
        const mask = saturate(0.5 - e / px);
        const sweep = reconnecting * peak(12 * (1 - u * lightX - v * lightY));
        const wave = waveStrength * peak((e - progress * 0.22) * 86);
        const skin = shine * (edge + 0.46 * halo) + sweep + wave;
        let red = (0.09 + shade * 0.4) * skin + 0.24 * edge * shine;
        let green = (0.75 - shade * 0.6) * skin + 0.27 * edge * shine;
        let blue = 1.23 * skin + 0.27 * halo;
        if (mask > 0) {
          const z = Math.sqrt(Math.max(0, 1 - r2));
          const spec = Math.max(0, u * keyX + v * keyY + z * 0.31);
          const glow = fourth(spec * spec * spec);
          const glint = fourth(fourth(square(glow)));
          const fill = fourth(fourth(Math.max(0, 0.82 * u + 0.56 * v + 0.1 * z)));
          const core = 1 / (1 + 14 * ((u - coreX) ** 2 + (v - y * 0.05) ** 2));
          const a = front[k] + 0.13 * (front[k + 2] + front[k - 2] + front[k + 2 * width] + front[k - 2 * width]);
          const b = back[k] + 0.13 * (back[k + 2] + back[k - 2] + back[k + 2 * width] + back[k - 2 * width]);
          const ice = a * (1.2 - 0.55 * shade) + (0.55 + 0.62 * starting + 0.4 * speaking) * core
            + 0.66 * glow + (0.38 * energy + 0.07 * frame.listening) * (0.35 + 0.5 * glow + a);
          const iris = 0.81 * b + 0.66 * fill + 0.3 * shade * a + 0.12 * thinking * (0.33 + core + b);
          const white = Math.max(0, a + b - 0.64) * 0.38 + 1.4 * glint;
          red += mask * (0.024 + (0.11 + 0.41 * thinking) * ice + 0.58 * iris + white);
          green += mask * (0.038 + (0.85 - 0.28 * thinking) * ice + 0.23 * iris + white);
          blue += mask * (0.105 + 0.44 * (1 - z) + 2.35 * (ice + iris) + white);
        }
        const factor = brightness * fade;
        const rr = tone(factor * (red + error * (blue * 0.72 - red) * 0.85));
        const gg = tone(factor * (green + error * (blue * 0.24 - green * 0.77) * 0.85));
        const bb = tone(factor * (blue + error * (green * 0.17 - blue * 0.964) * 0.85));
        // ImageData expects unpremultiplied channels in the translucent halo.
        const alpha = mask === 1 ? 255 : Math.max(255 * mask, rr, gg, bb, 1);
        colour[p] = rr * 255 / alpha;
        colour[p + 1] = gg * 255 / alpha;
        colour[p + 2] = bb * 255 / alpha;
        colour[p + 3] = alpha;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(radius, radius);
    // Dust moves in depth through the currents. Each seed stays fixed to a
    // particle, so changing quality never reshuffles the entire star field.
    ctx.fillStyle = error > 0.5 ? '#ffdc9d' : '#caf5ff';
    for (let i = 0; i < (compact ? 48 : 310); i++) {
      const a = i * 2.39996 + 0.08 * t;
      const d = Math.sqrt((i * 0.75488) % 1) * (0.88 + 0.08 * sin(2.7 * i + t * 0.36)
        - 0.36 * thinking + 0.068 * speaking * sin(2.3 * t - i));
      const size = px * (0.6 + 0.9 * (i % 7) / 7);
      ctx.globalAlpha = brightness * (0.15 + 0.56 * sin(i * 33 + t * 0.83) ** 4);
      ctx.fillRect(d * cos(a), d * sin(a), size, size);
    }
    ctx.restore();
  }

  return {
    draw,
    dispose() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      front = back = new Float32Array(0);
      pixels = ctx.createImageData(1, 1);
    },
  };
}
