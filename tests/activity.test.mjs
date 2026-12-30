import test from 'node:test';
import assert from 'node:assert/strict';
import { visiblePhase, canReadMeter } from '../src/components/ai/activity.ts';

const listening = {
  micLive: true, muted: false, session: true, speech: 'idle',
  wake: 'off', processing: false, interim: false, phase: 'listening',
};

for (const [label, patch, expect, meter] of [
  ['listen to a real track', {}, 'listening', true],
  ['interim transcript preserves listening', {interim:true}, 'listening', true],
  ['starting is not listening', {phase:'starting'}, 'starting', false],
  ['muted tracks cannot animate', {muted:true}, 'paused', false],
  ['disconnected tracks cannot animate', {micLive:false}, 'stopped', false],
  ['ignore stale samples after leaving', {session:false}, 'idle', false],
  ['standby is not a live call', {session:false, wake:'standby'}, 'idle', false],
  ['scheduled speech must wait for onstart', {phase:'speaking'}, 'idle', false],
  ['synthesis never reads mic', {speech:'speaking'}, 'speaking', false],
  ['paused synthesis is still', {speech:'paused'}, 'paused', false],
  ['synthesis independent of muted input', {speech:'speaking', muted:true}, 'speaking', false],
  ['recognizer reconnecting', {phase:'reconnecting'}, 'reconnecting', false],
  ['recognizer stopped', {phase:'stopped'}, 'stopped', false],
  ['recognizer failed', {phase:'error'}, 'error', false],
  ['visual analysis is processing', {processing:true}, 'thinking', false],
  ['waiting for assistant response', {phase:'thinking'}, 'thinking', false],
]) {
  test(label, () => {
    const state = { ...listening, ...patch };
    assert.equal(visiblePhase(state), expect);
    assert.equal(canReadMeter(state), meter);
  });
}
