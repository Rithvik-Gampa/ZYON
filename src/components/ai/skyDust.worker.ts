export {};

// A single, low-resolution dust exposure. The two sharper star layers are
// independent, so this texture never has to be regenerated for motion.
self.onmessage = ({ data }: MessageEvent<{ width: number; height: number; aspect: number }>) => {
  const { width, height, aspect } = data;
  let seed = 27481;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const samples = new Float32Array(256 * 256);
  for (let i = 0; i < samples.length; i++) samples[i] = random() * 2 - 1;
  function noise(x: number, y: number) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const dx = x - ix;
    const dy = y - iy;
    const u = dx * dx * (3 - 2 * dx);
    const v = dy * dy * (3 - 2 * dy);
    const a = (iy & 255) << 8;
    const b = ((iy + 1) & 255) << 8;
    const l = ix & 255;
    const r = (ix + 1) & 255;
    return (samples[a + l] * (1 - u) + samples[a + r] * u) * (1 - v)
      + (samples[b + l] * (1 - u) + samples[b + r] * u) * v;
  }

  const pixels = new Uint8ClampedArray(width * height * 4);
  let p = 0;
  for (let row = 0; row < height; row++) {
    const y = row / height - 0.35;
    for (let col = 0; col < width; col++) {
      const x = (col / width - 0.5) * aspect;
      const space = noise(x * 3.5 + 11, y * 4.2 + 0.2);
      // Warp the domain before layering finer ridges, keeping the plume asymmetric.
      const u = x * 4.8 - y * 1.5;
      const v = (y + 0.3 * x) * 8 + space * 1.15;
      const curl = noise(u + 21, v + 1.7);
      const ridge = v + curl * 0.6 + noise(3 * u, 2.5 * v) * 0.28;
      const grain = noise(5 * u, 4 * ridge) * 0.22 + noise(11 * u, 6 * ridge) * 0.12;
      const plume = Math.exp(-ridge * ridge * 0.48);
      const smoke = Math.max(0, 0.5 + 0.26 * space + 0.37 * curl + 0.32 * noise(2 * u, ridge) + grain);
      const dust = plume * smoke * smoke * (1.13 + Math.abs(x) * 0.52);
      const violet = Math.max(0, Math.min(1, 0.5 + x + space * 0.3));
      const halo = Math.exp(-7 * x * x - 12 * y * y);
      const sky = Math.exp(-x * x * 0.7 - y * y * 3.8);
      const dither = (random() - 0.5) * 1.1;
      pixels[p++] = 2 + 3 * sky + 9 * halo + (6 + 13 * violet) * dust + dither;
      pixels[p++] = 4 + 6 * sky + 15 * halo + (17 - 10 * violet) * dust + dither;
      pixels[p++] = 10 + 16 * sky + 42 * halo + 36 * dust + dither;
      pixels[p++] = 255;
    }
  }
  postMessage(pixels, { transfer: [pixels.buffer] });
};
