// A short, procedural music bed for the talk cards, in the spirit of the promo reel's soundtrack
// (website repo, video/soundtrack.mjs): same Fm–Db–Ab–Eb turn, softer, 100 BPM, no download.
import fs from "node:fs";

const SR = 48000;
const BPM = 100;
const BEAT = 60 / BPM;
const FM = [53, 56, 60, 63];
const DB = [49, 53, 56, 60];
const AB = [51, 56, 60, 63];
const EB = [51, 55, 58, 63];
const PROGRESSION = [
  [FM, 41],
  [DB, 37],
  [AB, 44],
  [EB, 39],
];
const FINAL_CHORD = [[53, 56, 60, 65, 68], 41];
const RING_OUT = 3;

// duration: seconds. fadeOutAt/fadeOut: fade into the talk. fadeInFor: fade in from the talk.
// ending: land on a final chord that rings out instead of looping the turn.
export function renderMusic(
  file,
  {
    duration,
    fadeOutAt = duration,
    fadeOut = 0,
    fadeInFor = 0,
    ending = false,
  },
) {
  const n = Math.round(duration * SR);
  const mix = [new Float32Array(n), new Float32Array(n)];
  const bar = 4 * BEAT;
  const groovesUntil = ending ? duration - RING_OUT : duration;

  for (let t0 = 0, k = 0; t0 < groovesUntil; t0 += bar, k++) {
    const [notes, root] = PROGRESSION[k % PROGRESSION.length];
    const len = Math.min(bar, groovesUntil - t0);
    pad(mix, t0, len + 0.4, notes, 0.05);
    for (let b = 0; b * BEAT < len; b++) {
      kick(mix, t0 + b * BEAT, b === 0 ? 0.55 : 0.4);
      bassNote(mix, t0 + b * BEAT + BEAT / 2, BEAT * 0.45, root, 0.22);
    }
    const pattern = [0, 2, 1, 3, 2, 3, 1, 2];
    for (let s = 0; s * (BEAT / 2) < len; s++) {
      pluck(
        mix,
        t0 + s * (BEAT / 2),
        notes[pattern[s % 8] % notes.length] + 12,
        0.06,
        Math.sin(s * 0.9) * 0.4,
      );
    }
  }
  if (ending) {
    const t = groovesUntil;
    pad(mix, t, duration - t, FINAL_CHORD[0], 0.07);
    kick(mix, t, 0.7);
    bassNote(mix, t, 1.5, FINAL_CHORD[1], 0.3);
  }

  let peak = 0;
  for (let i = 0; i < n; i++) {
    for (const c of mix) {
      c[i] = Math.tanh(c[i] * 1.2);
      peak = Math.max(peak, Math.abs(c[i]));
    }
  }
  const norm = 0.7 / peak;
  const out = Buffer.alloc(44 + n * 4);
  writeWavHeader(out, n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const fadeIn = Math.min(1, t / (fadeInFor || 0.01));
    const fadeOutGain =
      t < fadeOutAt ? 1 : Math.max(0, 1 - (t - fadeOutAt) / fadeOut) ** 1.5;
    const tail = ending ? Math.max(0, Math.min(1, (duration - t) / 1.5)) : 1;
    const gain = norm * fadeIn * fadeOutGain * tail;
    for (let c = 0; c < 2; c++) {
      out.writeInt16LE(
        Math.round(clamp(mix[c][i] * gain, -1, 1) * 32767),
        44 + i * 4 + c * 2,
      );
    }
  }
  fs.writeFileSync(file, out);
}

function pad(mix, t0, len, notes, gain) {
  const oscs = notes.map(() => [saw(), saw(), saw(), saw()]);
  const lpL = biquad(1800, 0.8);
  const lpR = biquad(1900, 0.8);
  voice(mix, t0, len, (t) => {
    let l = 0;
    let r = 0;
    notes.forEach((m, k) => {
      const f = mtof(m);
      l += oscs[k][0](f * 1.004) + oscs[k][1](f * 0.997);
      r += oscs[k][2](f * 0.996) + oscs[k][3](f * 1.003);
    });
    const env = Math.min(1, t / 0.5) * Math.min(1, (len - t) / 0.4);
    return [lpL(l) * gain * env, lpR(r) * gain * env];
  });
}

function pluck(mix, t0, m, gain, pan) {
  const osc = saw();
  const lp = biquad(2600, 1.2);
  voice(mix, t0, 0.5, (t) => {
    const v = lp(osc(mtof(m))) * Math.exp(-t * 9) * Math.min(1, t * 800) * gain;
    return [v * (1 - pan), v * (1 + pan)];
  });
}

function kick(mix, t0, gain) {
  let phase = 0;
  voice(mix, t0, 0.45, (t) => {
    phase += (45 + 110 * Math.exp(-t * 30)) / SR;
    const v =
      Math.sin(2 * Math.PI * phase) *
      Math.exp(-t * 8) *
      Math.min(1, t * 900) *
      gain;
    return [v, v];
  });
}

function bassNote(mix, t0, len, m, gain) {
  let phase = 0;
  voice(mix, t0, len, (t) => {
    phase += mtof(m) / SR;
    const v =
      Math.sin(2 * Math.PI * phase) *
      Math.min(1, t * 300) *
      Math.min(1, (len - t) * 60) *
      gain;
    return [v, v];
  });
}

function voice(mix, t0, len, fn) {
  const i0 = Math.max(0, Math.round(t0 * SR));
  const i1 = Math.min(mix[0].length, Math.round((t0 + len) * SR));
  for (let i = i0; i < i1; i++) {
    const [l, r] = fn((i - Math.round(t0 * SR)) / SR);
    mix[0][i] += l;
    mix[1][i] += r;
  }
}

function saw() {
  let p = Math.random();
  return (f) => {
    p = (p + f / SR) % 1;
    return 2 * p - 1;
  };
}

function biquad(f, q) {
  const w = (2 * Math.PI * f) / SR;
  const a = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const a0 = 1 + a;
  const [b0, b1, b2, a1, a2] = [
    (1 - c) / 2 / a0,
    (1 - c) / a0,
    (1 - c) / 2 / a0,
    (-2 * c) / a0,
    (1 - a) / a0,
  ];
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  };
}

function writeWavHeader(out, n) {
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + n * 4, 4);
  out.write("WAVE", 8);
  out.write("fmt ", 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(SR, 24);
  out.writeUInt32LE(SR * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(n * 4, 40);
}

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
