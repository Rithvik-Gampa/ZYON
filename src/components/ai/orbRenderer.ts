import { orbVertex, orbFragment, dustVertex, dustFragment } from './orbShaders';

export interface OrbFrame {
  time: number;
  energy: number;
  bands: readonly number[];
  listening: number;
  thinking: number;
  speaking: number;
  muted: number;
  error: number;
  starting: number;
  reconnecting: number;
  x: number;
  y: number;
  quality: number;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not allocate a shader.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const detail = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(detail || 'Could not compile the sphere shader.');
  }
  return shader;
}

function createPass(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string) {
  const program = gl.createProgram();
  if (!program) throw new Error('Could not allocate an orb program.');
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = compile(gl, type, source);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // Kept alive by the program until disposal.
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Could not link the sphere shader.');
    }
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    return {
      program,
      time: uniform('uTime'),
      state: uniform('uState'),
      screen: uniform('uScreen'),
      mood: uniform('uMood'),
      bands: uniform('uBands'),
    };
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

function noiseTable() {
  // A four-channel periodic random field shared by all octaves and currents.
  const bytes = new Uint8Array(256 * 256 * 4);
  let seed = 218037;
  for (let i = 0; i < bytes.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes[i] = seed >>> 24;
  }
  return bytes;
}

/** One WebGL context, one noise texture, no per-frame geometry allocation. */
export function createOrbRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error('WebGL 2 is unavailable.');

  const noise = gl.createTexture();
  if (!noise) throw new Error('Could not allocate the noise texture.');
  const passes: ReturnType<typeof createPass>[] = [];
  function dispose() {
    if (!gl || gl.isContextLost()) return;
    gl.useProgram(null);
    for (const pass of passes) gl.deleteProgram(pass.program);
    passes.length = 0;
    gl.deleteTexture(noise);
  }

  try {
    passes.push(createPass(gl, orbVertex, orbFragment));
    passes.push(createPass(gl, dustVertex, dustFragment));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, noise);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseTable());
    gl.blendFunc(gl.ONE, gl.ONE);
  } catch (error) {
    dispose();
    throw error;
  }

  const spectrum = new Float32Array(4);
  let lastTime = 0;
  let clock = 0;

  const draw = (frame: OrbFrame) => {
    if (!passes.length || gl.isContextLost()) return;
    const { listening, speaking, thinking, muted, quality } = frame;
    // Integrate speed so phase changes never jump to a different pose.
    const dt = Math.max(0, Math.min(0.15, frame.time - lastTime));
    lastTime = frame.time;
    const input = Math.max(listening * (1 - muted), speaking);
    const energy = input * frame.energy;
    clock += dt * (0.72 + 0.96*thinking + 0.46*speaking + 0.38*energy) * (1 - 0.82*muted);
    spectrum.fill(0);
    if (input > 0) {
      for (let i = 0; i < 24; i++) {
        spectrum[Math.floor(i/6)] += (frame.bands[i] || 0)*input/6;
      }
    }

    const size = gl.drawingBufferWidth;
    gl.viewport(0, 0, size, gl.drawingBufferHeight);
    gl.disable(gl.BLEND);
    for (const pass of passes) {
      gl.useProgram(pass.program);
      gl.uniform1f(pass.time, clock);
      gl.uniform4f(pass.screen, frame.x, -frame.y, 2 / (size * 0.72), quality);
      gl.uniform4f(pass.state, energy, listening, thinking, speaking);
      gl.uniform4f(pass.mood, frame.starting, muted, frame.error, frame.reconnecting);
      if (pass.bands) gl.uniform4fv(pass.bands, spectrum);
      if (pass === passes[0]) {
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else {
        gl.enable(gl.BLEND);
        const count = Math.floor(Math.min(3200, 12*size) * (0.25 + 0.75*quality));
        gl.drawArrays(gl.POINTS, 0, count);
      }
    }
  };

  return { draw, dispose };
}
