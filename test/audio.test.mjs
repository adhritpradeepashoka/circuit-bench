import test from 'node:test';
import assert from 'node:assert/strict';
import { Sound } from '../src/ui/audio.js';

// a tiny stand-in for the Web Audio API that records which oscillators are still running
function fakeAudio() {
  const live = new Set();
  class Node { connect(n) { return n; } disconnect() {} }
  class Osc extends Node { constructor() { super(); this.frequency = { value: 0, setValueAtTime(v) { this.value = v; } }; } start() { live.add(this); } stop() { live.delete(this); } }
  class Gain extends Node { constructor() { super(); this.gain = { value: 0 }; } }
  globalThis.AudioContext = class { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = new Node(); } createOscillator() { return new Osc(); } createGain() { return new Gain(); } };
  return live;
}

test('a voice whose part was deleted is silenced by keepOnly', () => {
  const live = fakeAudio(), s = new Sound(); s.enabled = true;
  s.tone('buzzer-1', 2700); s.tone('buzzer-2', 440);
  assert.equal(live.size, 2);
  s.keepOnly(['buzzer-2', 'led-1']);                 // buzzer-1 was deleted
  assert.equal(live.size, 1);
  assert.ok(s.voices.has('buzzer-2') && !s.voices.has('buzzer-1'));
  s.keepOnly([]);
  assert.equal(live.size, 0);
});

test('keepOnly with nothing sounding is harmless', () => {
  fakeAudio(); const s = new Sound(); s.keepOnly(['a']); s.keepOnly([]); assert.equal(s.voices.size, 0);
});
