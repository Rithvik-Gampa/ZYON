import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { BRAND } from '../shared/brand.ts';
import { listenForLiveWake, matchesWakeWord, wakeRequest, WAKE_WORD_PHRASE, WAKE_WORD_RESPONSE, WakeWordStandbyEngine } from '../src/services/wakeWordService.ts';
import { parseVoiceCommand, VOICE_INTRO_MESSAGE, VOICE_ONBOARDING_MESSAGE } from '../src/services/voiceCommands.ts';
import { speakText, getLastSpokenText, startListening, stopSpeaking } from '../src/services/speech.ts';
import { recognitionLanguage, spokenText, wakeBlocked } from '../src/services/voiceInputPolicy.ts';
import { listenForWelcomeCommand, welcomeCommand, welcomeMessage } from '../src/services/welcomeCommands.ts';
import { visiblePhase } from '../src/components/ai/activity.ts';

function install(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
}

function result(...segments) {
  return { results: segments.map(([transcript, isFinal]) => ({ 0: { transcript }, isFinal })) };
}

async function fixture(t, language = 'en-IN') {
  t.after(() => { standby.dispose(); stopSpeaking(); });
  const sessions = [], requests = [], statuses = [], speech = [], tracks = [];
  class Recognizer {
    start(track) { this.input = track; sessions.push(this); }
    abort() { this.aborted = true; }
    emit(...parts) { this.onresult?.(result(...parts)); }
  }
  const synth = {
    speaking: false,
    cancel() { this.speaking = false; },
    speak(utterance) { this.speaking = true; speech.push(utterance); utterance.onstart?.(); },
  };
  install(t, 'SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  install(t, 'window', { SpeechRecognition: Recognizer, speechSynthesis: synth, setTimeout, clearTimeout });
  install(t, 'document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  install(t, 'navigator', { language, mediaDevices: {
    async getUserMedia() {
      const track = Object.assign(new EventTarget(), {
        readyState: 'live', enabled: true, stop() { this.readyState = 'ended'; },
      });
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  } });
  const standby = new WakeWordStandbyEngine({
    onWakeDetected(command) {
      const request = wakeRequest(command);
      requests.push(request);
      if (request.initialGreeting) speakText(request.initialGreeting);
    },
    onStatusChange(status) { statuses.push(status); },
    onError(message) { throw new Error(message); },
  });
  await standby.start();
  return { sessions, standby, requests, statuses, speech, tracks, synth };
}

test('the introduction explains how to enable voice input only when needed', () => {
  assert.equal(welcomeMessage('granted', true), BRAND.welcome);
  assert.match(welcomeMessage('prompt', true), /tap the microphone and allow access/);
  assert.match(welcomeMessage('denied', true), /browser settings/);
  assert.doesNotMatch(welcomeMessage('granted', false), /Say 'Open camera'/);
});

test('returning visitors hear a distinct greeting, the full purpose and the same available commands', () => {
  for (const [permission, supported] of [
    ['granted', true], ['prompt', true], ['denied', true], ['unsupported', true], ['granted', false],
  ]) {
    const first = welcomeMessage(permission, supported, false);
    const returning = welcomeMessage(permission, supported, true);
    assert.match(first, /^Hi, I'm Zyon\./);
    assert.match(returning, /^Welcome back! I'm Zyon\./);
    assert.match(returning, /blind or visually impaired/);
    assert.equal(returning, first.replace(/^Hi, /, 'Welcome back! '));
    assert.equal(welcomeCommand(returning, true, true), null);
  }
  assert.ok(welcomeMessage('granted', true, true).endsWith(BRAND.welcomeChoices));
  assert.equal(VOICE_ONBOARDING_MESSAGE, BRAND.welcome);
});

test('welcome accepts direct commands without treating prompts or ambient sentences as camera requests', () => {
  for (const phrase of ['Open camera.', 'Open the camera', 'Please open my camera!', 'Start camera']) {
    assert.equal(welcomeCommand(phrase, false, false), 'open camera');
    assert.equal(welcomeCommand(phrase, true, true), null);
  }
  for (const phrase of [BRAND.welcome, 'Say open camera for assistance', 'do not open camera', 'stop to stop me', 'Hi', 'save this']) {
    assert.equal(welcomeCommand(phrase, false, true), null);
  }
  assert.equal(welcomeCommand('Hey Zyon, describe this.', false, true), 'describe this.');
  assert.equal(welcomeCommand('Hey Zyon, describe this.', false, false), null);
  assert.equal(welcomeCommand('Stop!', true, true), 'stop');
  assert.equal(welcomeCommand('Stop', false, false), 'stop');
  assert.equal(parseVoiceCommand('Stop.').type, 'stop');
  assert.equal(parseVoiceCommand('Stop', {awaitingConfirmation:true}).type, 'confirm_no');
  assert.equal(parseVoiceCommand('Stop camera.').type, 'stop_camera');
  assert.equal(parseVoiceCommand('Stop speaking.').type, 'stop_speaking');
});

test('the welcome hands off to one fresh recognizer, discards delayed echo and accepts one final reply', async t => {
  const { sessions, tracks, requests, speech, synth } = await fixture(t);
  const commands = [];
  const options = {wakeEnabled:true, onCommand: value => commands.push(value), onClose: assert.fail};
  speakText(BRAND.welcome);
  const cancelInterrupt = listenForWelcomeCommand({...options, speaking:true});
  t.after(cancelInterrupt);
  await wait(0);
  const late = sessions.at(-1).onresult;
  assert.equal(sessions[0].aborted, true);
  assert.equal(tracks.length, 1);
  synth.speaking = false;
  speech[0].onend();
  cancelInterrupt();
  const cancelReply = listenForWelcomeCommand({...options, speaking:false});
  t.after(cancelReply);
  await wait(0);
  late(result(['Open camera', true]));
  const reply = sessions.at(-1);
  const repeat = reply.onresult;
  reply.emit(['Open camera', false]);
  assert.deepEqual(commands, []);
  reply.emit(['Open', true], ['camera.', true]);
  repeat(result(['Open camera', true]));
  assert.deepEqual(commands, ['open camera']);
  assert.equal(reply.aborted, true);
  assert.equal(wakeBlocked(), false);
  assert.deepEqual(requests, []);
});

test('a spoken stop interrupts the introduction and never starts a wake request', async t => {
  const { sessions, synth, requests } = await fixture(t);
  speakText(BRAND.welcome);
  const commands = [];
  t.after(listenForWelcomeCommand({speaking:true, wakeEnabled:true,
    onCommand(command) { commands.push(command); stopSpeaking(); }, onClose:assert.fail}));
  await wait(0);
  sessions.at(-1).emit(['Stop!', true]);
  assert.deepEqual(commands, ['stop']);
  assert.equal(synth.speaking, false);
  assert.equal(wakeBlocked(), false);
  assert.deepEqual(requests, []);
});

test('hiding the welcome releases recognition and rejects stale commands', async t => {
  const { sessions } = await fixture(t);
  let closed = 0;
  t.after(listenForWelcomeCommand({speaking:false, wakeEnabled:true, onCommand:assert.fail, onClose() {closed++;}}));
  await wait(0);
  const late = sessions.at(-1).onresult;
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  late(result(['Open camera', true]));
  assert.equal(closed, 1);
  assert.equal(wakeBlocked(), false);
});

test('a silent reply retries within the same 20 seconds and then returns to standby', async t => {
  const { sessions, tracks } = await fixture(t);
  let expire, retry, closed = 0;
  window.setTimeout = (fn, ms) => {
    if (ms === 20000) expire = fn;
    if (ms === 150) retry = fn;
    return 1;
  };
  t.after(listenForWelcomeCommand({speaking:false, wakeEnabled:true, onCommand:assert.fail, onClose() {closed++;}}));
  await wait(0);
  const first = sessions.at(-1);
  first.onerror({error:'no-speech'});
  assert.equal(closed, 0);
  retry();
  await wait(0);
  const second = sessions.at(-1);
  assert.notEqual(second, first);
  assert.equal(second.input, tracks[0]);
  expire();
  assert.equal(second.aborted, true);
  assert.equal(closed, 1);
  assert.equal(wakeBlocked(), false);
});

test('an enabled wake phrase can interrupt the introduction and carry a command', async t => {
  const { sessions } = await fixture(t);
  const replies = [];
  assert.equal(welcomeCommand('Hey Zion', true, true), '');
  assert.equal(welcomeCommand('Hey Zyon', true, false), null);
  speakText(BRAND.welcome, { allowWake:true });
  t.after(listenForWelcomeCommand({speaking:true, wakeEnabled:true,
    onCommand(text) { replies.push(wakeRequest(text)); stopSpeaking(); }, onClose:assert.fail}));
  await wait(0);
  sessions.at(-1).emit(['Hey Zai-on, open camera.', true]);
  assert.deepEqual(replies, [{ trailingCommand: 'open camera.' }]);
});

test('safe readouts permit wake but reading a quoted wake command silences the recognizer', async t => {
  const { sessions, requests } = await fixture(t);
  speakText('Your bottle is on the desk.', {allowWake:true});
  sessions[0].emit(['Hey Zyon, read this text', true]);
  assert.deepEqual(requests, [{trailingCommand:'read this text'}]);
  stopSpeaking();
  speakText('The sign says “Hey Zyon”.', {allowWake:true});
  assert.equal(wakeBlocked(), true);
  stopSpeaking();
});

test('live wake ignores ordinary speech until interruption and never duplicates a final', async t => {
  const { standby, sessions, tracks } = await fixture(t);
  standby.pauseForConversation();
  const heard = [];
  const watch = listenForLiveWake(tracks[0], text => heard.push(text));
  t.after(watch.stop);
  sessions.at(-1).emit(['ambient speech', true]);
  assert.deepEqual(heard, []);
  await wait(135);
  const rec = sessions.at(-1);
  const late = rec.onresult;
  rec.emit(['Hey Zi', false]);
  assert.equal(watch.promote(), true);
  rec.emit(['Hey Zyon', true]);
  late(result(['Hey Zyon', true]));
  assert.deepEqual(heard, ['Hey Zyon']);
  assert.equal(tracks.length, 1);
  assert.equal(watch.promote(), false);
});

test('a quiet or busy live session accepts wake without requiring a loud interruption', async t => {
  const { standby, sessions, tracks } = await fixture(t);
  standby.pauseForConversation();
  const heard = [];
  const watch = listenForLiveWake(tracks[0], text => heard.push(text));
  t.after(watch.stop);
  sessions.at(-1).emit(['Hey Zion, open camera', true]);
  assert.deepEqual(heard, ['Hey Zion, open camera']);
  tracks[0].enabled = false;
  const count = sessions.length;
  listenForLiveWake(tracks[0], assert.fail).stop();
  assert.equal(sessions.length, count);
});

test('hidden tabs release the microphone and cannot start standby or dispatch stale commands', async t => {
  const { standby, tracks, sessions, requests } = await fixture(t);
  const late = sessions[0].onresult;
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(sessions[0].aborted,true);
  assert.equal(tracks[0].readyState, 'ended');
  await standby.start();
  assert.equal(tracks.length, 1);
  late(result(['Hey Zion, open camera',true]));
  assert.deepEqual(requests,[]);
  document.visibilityState = 'visible';
  await standby.start();
  sessions.at(-1).emit(['Hey Zyon, read this text',true]);
  assert.deepEqual(requests,[{trailingCommand:'read this text'}]);
});

test('ending and restarting standby accepts a second wake immediately and keeps retrying network outages', async t => {
  const { standby, sessions, requests } = await fixture(t);
  sessions.at(-1).emit(['Hey Zyon, stop',true]);
  standby.stop();
  await standby.start();
  let retry;
  window.setTimeout = fn => { retry = fn; return 1; };
  for (let i=0;i<7;i++) {
    sessions.at(-1).onerror({error:'network'});
    sessions.at(-1).onend();
    retry();
  }
  sessions.at(-1).emit(['Hey Zyon, open camera',true]);
  assert.deepEqual(requests,[{trailingCommand:'stop'},{trailingCommand:'open camera'}]);
});

test('brand constants and speech-only pronunciation', () => {
  assert.equal(WAKE_WORD_PHRASE, 'Hey Zyon');
  assert.equal(WAKE_WORD_RESPONSE, "Yes, I'm listening.");
  assert.equal(VOICE_INTRO_MESSAGE, "Hi, I'm Zyon. I'm a virtual assistant for people who are blind or visually impaired. I can help you find objects, remember where you left things, read labels and documents, and describe your surroundings. Say 'Open camera' for assistance, or say 'Stop' to stop me.");
  assert.equal(VOICE_ONBOARDING_MESSAGE, VOICE_INTRO_MESSAGE);
  assert.equal(spokenText("Zyon, ZYON's example and Zyonic"), "Zai-on, Zai-on's example and Zyonic");
});

for (const input of ['Hey Zyon', 'Hey Zion', 'Hey Zyan', 'Hey Ziyon', 'Hey Zai on', 'Hey Zy on',
    'Hi Zyon', 'Hello Zyon', 'Okay Zyon', 'OK Zyon', ' HEY,  Zai-on! ', 'hey zAiOn']) {
  test('accepts ' + input, () => {
    assert.deepEqual(matchesWakeWord(input), { matched: true, trailingCommand: '' });
  });
}

for (const input of ['Hey Siri', 'Hello everyone', 'Hey Google', 'Turn the light on',
    'I visited Zion National Park', 'Hey ContextSight', 'Hey Context Sight', 'Hey Contact Site', 'Hey Context Side',
    'Hey Context Site', 'Zyon', 'I said hey Zyon yesterday', 'Hey Zyonic', 'Hey Zionism', 'They Zyon', 'hey Zyon123', '']) {
  test('rejects unrelated transcript ' + input, () => {
    assert.deepEqual(matchesWakeWord(input), { matched: false, trailingCommand: '' });
  });
}

for (const [command, intent] of [
  ['open the camera.', 'start_camera'], ['what is in front of me?', 'describe_surroundings'],
  ['describe my surroundings.', 'describe_surroundings'], ['read this text.', 'read_text'],
  ['read this label.', 'read_text'], ['find my water bottle.', 'find_object'],
  ['where is my backpack?', 'recall'], ['remember where I kept my bottle.', 'remember'],
  ['what has changed?', 'what_changed'], ['open my memories.', 'navigate'], ['stop speaking.', 'stop_speaking'],
]) {
  test('routes a complete command once without a greeting — ' + command, async t => {
    const { sessions: [rec], speech, requests } = await fixture(t);
    const stale = rec.onresult;
    rec.emit(['Hey Zyon', false]);
    rec.emit(['Hey Zyon, ' + command.slice(0, 4), false]);
    assert.equal(requests.length, 0);
    rec.emit(['Hey Zyon, ' + command, true]);
    stale(result(['Hey Zyon, ' + command, true]));
    assert.deepEqual(requests, [{ trailingCommand: command }]);
    assert.equal(speech.length, 0);
    const routed = parseVoiceCommand(requests[0].trailingCommand);
    assert.equal(routed.type, intent);
    if (intent === 'navigate') assert.equal(routed.section, 'memory');
  });
}

for (const language of ['en-IN', 'en-US']) {
  test('bare greeting activates and speaks once with ' + language, async t => {
    const { sessions: [rec], requests, statuses, speech } = await fixture(t, language);
    assert.equal(rec.lang, language);
    rec.emit(['Hey Zion', false]);
    assert.equal(statuses.at(-1), 'triggered');
    assert.equal(visiblePhase({ wake: 'triggered', speech: 'idle', session: false }), 'listening');
    rec.emit(['Hey Zion', true]);
    await wait(250);
    assert.deepEqual(requests, [{ initialGreeting: WAKE_WORD_RESPONSE }]);
    assert.deepEqual(speech.map(s => s.text), ["Yes, I'm listening."]);
  });
}

test('separate final prefix and revised interim phrase become a single complete command', async t => {
  const { sessions: [rec], requests } = await fixture(t);
  rec.emit(['Hey Zyon', true]);
  rec.emit(['Hey Zyon', true], ['read', false]);
  await wait(240);
  assert.equal(requests.length, 0);
  rec.emit(['Hey Zyon', true], ['read this text', true]);
  assert.deepEqual(requests, [{ trailingCommand: 'read this text' }]);
});

test('a separate greeting segment joins the name, but a complete sentence never does', async t => {
  const { sessions: [rec], requests } = await fixture(t);
  rec.emit(['I said hey', true]);
  rec.emit(['I said hey', true], ['Zion open camera', true]);
  assert.deepEqual(requests, []);
  rec.emit(['I said hey', true], ['Zion open camera', true], ['Hey,', true]);
  rec.emit(['I said hey', true], ['Zion open camera', true], ['Hey,', true], ['Zai on read this text.', true]);
  assert.deepEqual(requests, [{ trailingCommand: 'read this text.' }]);
});

test('an incorrect interim guess never fires, and earlier background conversation is discarded', async t => {
  const { sessions: [rec], requests } = await fixture(t);
  rec.emit(['Hey Zion', false]);
  rec.emit(['Hey Simon', true]);
  assert.equal(requests.length, 0);
  rec.emit(['Hey Simon', true], ['Hey Zyon open my memories', true]);
  assert.deepEqual(requests, [{ trailingCommand: 'open my memories' }]);
});

test('synthesis aborts standby, discards echo and ignores a late final from the previous recognizer', async t => {
  const { sessions, speech, requests, synth } = await fixture(t);
  const late = sessions[0].onresult;
  speakText(BRAND.wakePhrase);
  assert.equal(speech[0].text, 'Hey Zai-on');
  assert.equal(getLastSpokenText(), 'Hey Zyon');
  assert.equal(sessions[0].aborted, true);
  late(result(['Hey Zyon', true]));
  synth.speaking = false;
  speech[0].onend();
  await wait(540);
  assert.equal(sessions.length, 2);
  late(result(['Hey Zyon open camera', true]));
  assert.equal(requests.length, 0);
  sessions[1].emit(['Hey Zyon open camera', true]);
  assert.equal(requests.length, 1);
});

test('the installed Windows default voice uses its verified pronunciation without changing captions', async t => {
  const { synth, speech } = await fixture(t);
  synth.getVoices = () => [
    { name: 'Microsoft David - English (United States)', default: true, lang: 'en-US' },
    { name: 'Selected voice', default: false, lang: 'en-IN' },
  ];
  speakText(BRAND.nameAnswer);
  assert.equal(speech[0].text, "I'm Zion, your personal visual assistant.");
  assert.equal(getLastSpokenText(), BRAND.nameAnswer);
  speakText(BRAND.nameAnswer, { voiceName: 'Selected voice' });
  assert.equal(speech[1].text, "I'm Zai-on, your personal visual assistant.");
  assert.equal(speech[1].lang, 'en-IN');
});

test('silently blocked synthesis releases the next turn without a duplicate completion', async t => {
  const { synth } = await fixture(t);
  let pending, check, ended = 0;
  synth.speak = utterance => { pending = utterance; };
  window.setTimeout = callback => { check = callback; return 1; };
  speakText(BRAND.camera, { onEnd: () => ended++ });
  assert.ok(wakeBlocked());
  check();
  assert.equal(wakeBlocked(), false);
  pending.onerror();
  assert.equal(ended, 1);
});

test('resuming standby retains one mic, observes cooldown and respects disable', async t => {
  const { sessions, standby, requests, tracks } = await fixture(t);
  sessions[0].emit(['Hey Zyon open camera', true]);
  assert.ok(standby.isPausedForConversation());
  standby.resumeFromConversation();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1].input, tracks[0]);
  sessions[1].emit(['Hey Zion stop speaking', true]);
  assert.equal(requests.length, 1);
  const stale = sessions[1].onresult;
  standby.stop();
  stale(result(['Hey Zyon, read this text', true]));
  assert.equal(requests.length, 1);
  assert.equal(tracks[0].readyState, 'ended');
});

test('standby cancels a pending activation on disable and on hiding the tab', async t => {
  const { sessions, requests, standby } = await fixture(t);
  sessions[0].emit(['Hey Zyon', true]);
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(sessions[0].aborted, true);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await standby.start();
  sessions[1].emit(['Hey Zyon', true]);
  standby.stop();
  await wait(250);
  assert.deepEqual(requests, []);
});

test('regional language support and US fallback when a speech engine rejects en-IN', async t => {
  assert.equal(recognitionLanguage(['hi-IN', 'en-US']), 'en-IN');
  assert.equal(recognitionLanguage(['en-US', 'en-IN']), 'en-US');
  const { sessions, standby, tracks } = await fixture(t);
  sessions[0].onerror({ error: 'language-not-supported' });
  sessions[0].onend();
  await wait(310);
  assert.equal(sessions[1].lang, 'en-US');
  standby.pauseForConversation();
  const stop = startListening({ track: tracks[0], onError: assert.fail, onTranscript() {}, onEnd() {} });
  const rec = sessions.at(-1);
  assert.equal(rec.lang, 'en-IN');
  rec.onerror({ error: 'language-not-supported' });
  rec.onend();
  assert.equal(rec.lang, 'en-US');
  stop();
});
