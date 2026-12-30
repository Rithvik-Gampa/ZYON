import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import { startListening } from '../src/services/speech.ts';
import { acquireVoiceInput, startRecognition } from '../src/services/microphone.ts';
import { InterruptionDetector, LiveAudioEngine } from '../src/services/liveConversationEngine.ts';
import { WakeWordStandbyEngine } from '../src/services/wakeWordService.ts';
import { needsLiveMemory, parseVoiceCommand } from '../src/services/voiceCommands.ts';
import { analyzeImageScene } from '../server/services/visionService.ts';
import { prepareVisionPhoto } from '../src/services/visionPhoto.ts';

function stubGlobal(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

function browser(t) {
  const recognizers = [], captures = [], events = [];
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', kind: 'audio', enabled: true,
    stop() { this.readyState = 'ended'; },
  });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const mediaDevices = { async getUserMedia(opts) { captures.push(opts); return stream; } };
  class Recognition {
    constructor() { recognizers.push(this); }
    start(input) { this.input = input; }
    abort() { this.aborted = true; this.onend?.(); }
    results(...parts) {
      this.onresult?.({ results: parts.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })) });
    }
  }
  stubGlobal(t, 'window', { SpeechRecognition: Recognition, clearTimeout, setTimeout });
  stubGlobal(t, 'navigator', { mediaDevices });
  stubGlobal(t, 'document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  const callbacks = {
    onTranscript: (text, final) => events.push([text, final]),
    onEnd: () => events.push('end'),
    onError: (_, code) => events.push(code),
  };
  return { recognizers, captures, mediaDevices, track, stream, events, callbacks };
}

test('the final words finish a turn immediately, with no duplicated segments or late end', t => {
  const { events, callbacks, recognizers, track, captures } = browser(t);
  const stop = startListening({ ...callbacks, track });
  const [rec] = recognizers;
  assert.equal(rec.input, track);
  assert.equal(captures.length, 0);
  const lateEnd = rec.onend;
  rec.results(['read', true], ['the', false]);
  assert.deepEqual(events, [['read the', false]]);
  rec.results(['read', true], ['the sign', true]);
  assert.deepEqual(events, [['read the', false], ['read the sign', true], 'end']);
  assert.equal(rec.aborted, true);
  lateEnd();
  stop();
  assert.equal(events.length, 3);
  assert.equal(track.readyState, 'live', 'live session retains the track across turns');
});

test('one-shot commands share standby capture and release only their lease', async t => {
  const { events, callbacks, recognizers, captures, track } = browser(t);
  const standby = new WakeWordStandbyEngine({
    onStatusChange() {}, onWakeDetected() {}, onError: callbacks.onError,
  });
  t.after(() => standby.dispose());
  await standby.start();
  startListening(callbacks);
  await nextTick();
  assert.equal(captures.length, 1);
  const { audio, video } = captures[0];
  assert.equal(video, false);
  assert.ok(audio.echoCancellation && audio.noiseSuppression && audio.autoGainControl);
  assert.equal(audio.sampleRate.ideal, 48000);
  assert.equal(recognizers[0].input, track);
  assert.equal(recognizers[1].input, track);
  recognizers[1].results(['hello', true]);
  assert.deepEqual(events, [['hello', true], 'end']);
  assert.equal(track.readyState, 'live');
  standby.stop();
  assert.equal(track.readyState, 'ended');
});

test('wake to live handoff keeps the same microphone open until live mode ends', async t => {
  const { track, captures, callbacks } = browser(t);
  const standby = new WakeWordStandbyEngine({
    onStatusChange() {}, onWakeDetected() {}, onError: callbacks.onError,
  });
  const live = new LiveAudioEngine({ onMeter() {} });
  t.after(() => { standby.dispose(); live.dispose(); });
  await standby.start();
  standby.pauseForConversation();
  await live.start();
  standby.stop('paused_conversation');
  assert.equal(captures.length, 1);
  assert.equal(live.getRecognitionTrack(), track);
  live.dispose();
  assert.equal(track.readyState, 'ended');
});

test('hiding the tab releases one-shot capture and rejects any delayed results', async t => {
  const { callbacks, recognizers, events, track, captures } = browser(t);
  startListening(callbacks);
  await nextTick();
  const late = recognizers[0].onresult;
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  late({results:[{0:{transcript:'Hey Zyon'},isFinal:true}]});
  assert.deepEqual(events,['end']);
  assert.equal(track.readyState,'ended');
  assert.equal(startListening(callbacks),null);
  assert.equal(captures.length,1);
});

test('suspending live capture while permission is pending discards a late grant', async t => {
  const { mediaDevices, stream, track } = browser(t);
  let grant;
  mediaDevices.getUserMedia = () => new Promise(resolve => { grant = resolve; });
  const live = new LiveAudioEngine({onMeter() {}});
  const opening = live.start();
  document.visibilityState = 'hidden';
  live.suspend();
  grant(stream);
  assert.equal(await opening, false);
  assert.equal(live.getRecognitionTrack(), undefined);
  assert.equal(track.readyState,'ended');
  assert.equal(await live.start(), false);
  live.dispose();
});

test('cancelling before permission is granted never starts a recognizer or leaks capture', async t => {
  const { callbacks, mediaDevices, stream, track, recognizers, events } = browser(t);
  let grant;
  mediaDevices.getUserMedia = () => new Promise(resolve => { grant = resolve; });
  const cancel = startListening(callbacks);
  cancel();
  grant(stream);
  await nextTick();
  assert.equal(recognizers[0].input, undefined);
  assert.deepEqual(events, ['end']);
  assert.equal(track.readyState, 'ended');
});

test('denied microphone access surfaces once, and a new request can recover', async t => {
  const { callbacks, mediaDevices, stream, track, events } = browser(t);
  mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
  startListening(callbacks);
  await nextTick();
  assert.deepEqual(events, ['not-allowed', 'end']);
  mediaDevices.getUserMedia = async () => stream;
  const input = await acquireVoiceInput();
  input.release();
  assert.equal(track.readyState, 'ended');
});

test('live mute silences capture, disconnect and dispose are safe', async t => {
  const { track } = browser(t);
  let ended = 0;
  const engine = new LiveAudioEngine({ onMeter() {}, onTrackEnded: () => ended++ });
  await engine.start();
  engine.setMuted(true);
  assert.equal(engine.getRecognitionTrack(), undefined);
  assert.equal(track.enabled, false);
  engine.setMuted(false);
  assert.equal(engine.getRecognitionTrack(), track);
  assert.equal(track.enabled, true);
  track.stop();
  track.dispatchEvent(new Event('ended'));
  assert.equal(engine.isRunning(), false);
  assert.equal(ended, 1);
  engine.dispose();
});

test('legacy fallback is limited to unsupported track input', t => {
  const { track } = browser(t);
  const calls = [];
  const legacy = { start(input) { calls.push(input); if (input) throw new TypeError(); } };
  startRecognition(legacy, track);
  assert.deepEqual(calls, [track, undefined]);
  const denied = { start(input) { calls.push(input); throw new DOMException('', 'NotAllowedError'); } };
  assert.throws(() => startRecognition(denied, track), { name: 'NotAllowedError' });
  track.enabled = false;
  assert.throws(() => startRecognition(legacy, track), { name: 'InvalidStateError' });
  assert.equal(calls.length, 3);
});

test('steady noise, a single click and low rumble cannot interrupt a reply, sustained voice can', () => {
  const detector = new InterruptionDetector();
  for (let time = 0; time < 5000; time += 16) detector.sample(time, .065, .7);
  detector.setSpeaking(true, 5000);
  for (let time = 5000; time < 5800; time += 20) assert.equal(detector.sample(time, .09, .8), false);
  assert.equal(detector.sample(5800, .3, .8), false);
  for (let time = 5820; time < 6300; time += 20) assert.equal(detector.sample(time, .3, .15), false);
  assert.equal(detector.sample(6300, .2, .8), false);
  assert.equal(detector.sample(6460, .2, .8), true);
  assert.equal(detector.sample(6700, .2, .8), false);
});

test('general live questions can skip forced remote recall while personal and follow-up requests retain it', () => {
  const ordinary = parseVoiceCommand('Why is the sky blue?');
  assert.equal(needsLiveMemory(ordinary, []), false);
  assert.equal(needsLiveMemory(ordinary, [{ memoryRefs: [{ id: 'item' }] }]), true);
  for (const question of ['Where did I leave my backpack?', 'What is my locker number?', 'What changed?', 'How about that one?']) {
    assert.equal(needsLiveMemory(parseVoiceCommand(question), []), true, question);
  }
});

test('photo preparation keeps the original for text, detail, small images and unsupported formats', async t => {
  stubGlobal(t, 'document', {});
  let decoded = 0;
  stubGlobal(t, 'Image', class { decode() { decoded++; throw new Error('decode failed'); } });
  const jpeg = 'data:image/jpeg;base64,' + 'a'.repeat(600000);
  const png = jpeg.replace('jpeg', 'png');
  assert.equal(await prepareVisionPhoto(jpeg, 'Read the sign'), jpeg);
  assert.equal(await prepareVisionPhoto(jpeg, 'Which small details are visible?'), jpeg);
  assert.equal(await prepareVisionPhoto(png), png);
  assert.equal(await prepareVisionPhoto(jpeg.slice(0, 300)), jpeg.slice(0, 300));
  assert.equal(decoded, 0);
  assert.equal(await prepareVisionPhoto(jpeg), jpeg);
  assert.equal(decoded, 1);
});

test('concise speech requests only what is spoken, while OCR, detailed speech and visual reports retain their data', async t => {
  const prompts = [];
  const original = process.env.AICREDITS_API_KEY;
  process.env.AICREDITS_API_KEY = 'unit-test';
  t.after(() => {
    if (original === undefined) delete process.env.AICREDITS_API_KEY;
    else process.env.AICREDITS_API_KEY = original;
  });
  stubGlobal(t, 'fetch', async (_, options) => {
    const { messages } = JSON.parse(options.body);
    assert.equal(messages[0].role, 'system');
    assert.match(messages[0].content, /You are Zyon,/);
    assert.match(messages[0].content, /Never guarantee that a path or environment is safe/);
    assert.match(messages[0].content, /obtain consent before saving personal observations/);
    prompts.push(messages[1].content[0].text);
    const content = JSON.stringify({ summary: 'Classroom.', visibleText: ['Room 204'] });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const input = { imageBase64: 'a'.repeat(60), spokenOnly: true };
  assert.equal((await analyzeImageScene(input)).summary, 'Classroom.');
  assert.doesNotMatch(prompts[0], /suggestedObservations|spatialRelationships/);
  const reading = await analyzeImageScene({ ...input, focusPrompt: 'Read the sign' });
  assert.deepEqual(reading.visibleText, ['Room 204']);
  assert.match(prompts[1], /verbatim in visibleText/);
  await analyzeImageScene({ ...input, detailed: true });
  await analyzeImageScene({ ...input, spokenOnly: false });
  for (const prompt of prompts.slice(2)) assert.match(prompt, /spatialRelationships.*suggestedObservations/);
});
