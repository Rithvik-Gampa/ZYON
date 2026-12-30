import type { RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';

/** A single capture feeds recognition, the meter and interruption detection. */
export interface VoiceInput {
  readonly source: MediaStreamTrack;
  readonly track: MediaStreamTrack;
  readonly analyser: AnalyserNode | null;
  setMuted(muted: boolean): void;
  release(): void;
}

// Start with native processing immediately. Adding RNNoise in the background
// keeps permission prompts and the first recognition turn off the model's load path.
function createGraph(stream: MediaStream) {
  const Ctor = window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  let context: AudioContext | undefined;
  try {
    try { context = new Ctor({ sampleRate: 48000, latencyHint: 'interactive' }); }
    catch { context = new Ctor(); }
    const ctx = context;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = 85;
    highPass.Q.value = Math.SQRT1_2;
    highPass.channelCount = 1;
    highPass.channelCountMode = 'explicit';
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.65;
    const output = ctx.createMediaStreamDestination();
    output.channelCount = 1;
    source.connect(highPass);
    highPass.connect(analyser);
    // Never monitor microphone audio through the speakers.
    analyser.connect(output);
    const track = output.stream.getAudioTracks()[0];
    let closed = false;
    let filter: RnnoiseWorkletNode | null = null;

    function bypass() {
      if (!filter) return;
      filter.onprocessorerror = null;
      highPass.disconnect();
      filter.disconnect();
      filter.destroy();
      filter = null;
      if (!closed) highPass.connect(analyser);
    }

    if (ctx.sampleRate === 48000 && ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      void import('./denoise').then(({ loadDenoiser }) => closed ? null : loadDenoiser(ctx))
        .then(node => {
          if (!node) return;
          if (closed) { node.destroy(); return; }
          filter = node;
          node.onprocessorerror = bypass;
          node.channelCount = 1;
          node.channelCountMode = 'explicit';
          node.connect(analyser);
          highPass.disconnect();
          highPass.connect(node);
        }).catch(bypass);
    }
    return {
      analyser,
      track,
      get running() { return ctx.state === 'running' && track.readyState === 'live'; },
      close() {
        closed = true;
        bypass();
        source.disconnect();
        highPass.disconnect();
        analyser.disconnect();
        track.stop();
        void ctx.close().catch(() => {});
      },
    };
  } catch {
    void context?.close().catch(() => {});
    return null;
  }
}

async function openInput() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
  const source = stream.getAudioTracks()[0];
  if (!source || source.readyState !== 'live') {
    stream.getTracks().forEach(t => t.stop());
    throw new DOMException('No live microphone', 'NotFoundError');
  }
  const graph = createGraph(stream);
  return {
    source, graph, users: 0,
    close() {
      graph?.close();
      stream.getTracks().forEach(t => t.stop());
    },
  };
}

// Standby and a one-shot command can overlap. Share the permission request and
// release the hardware as soon as the last consumer stops, including late grants.
let shared: ReturnType<typeof openInput> | null = null;
export async function acquireVoiceInput(): Promise<VoiceInput> {
  const opening = shared ??= openInput();
  const input = await opening.catch(error => {
    if (shared === opening) shared = null;
    throw error;
  });
  const { source, graph } = input;
  if (source.readyState !== 'live') {
    if (shared === opening) shared = null;
    return acquireVoiceInput();
  }
  input.users++;
  let released = false;
  return {
    source,
    get track() { return graph?.running ? graph.track : source; },
    analyser: graph?.analyser ?? null,
    setMuted(muted) {
      if (released) return;
      source.enabled = !muted;
      if (graph) graph.track.enabled = !muted;
    },
    release() {
      if (released) return;
      released = true;
      if (--input.users === 0) {
        if (shared === opening) shared = null;
        input.close();
      }
    },
  };
}

export function startRecognition(
  recognition: { start(): void },
  track?: MediaStreamTrack,
) {
  if (track && (track.readyState !== 'live' || !track.enabled)) {
    throw new DOMException('Microphone unavailable', 'InvalidStateError');
  }

  recognition.start();
}