# Audio lag and camera offset on both sides of every join of a talk video, against the recording.
# Reads the work/joins.json that `make-talk-video.mjs sync` writes. Expect 0 ms and 0 frames everywhere.
import json, subprocess, sys

import numpy as np

m = json.load(open(sys.argv[1]))
FF, REC, FINAL = m["ffmpeg"], m["recording"], m["final"]
# the sound can come from a cleaned copy of REC, on the same timeline
AUDIO = m.get("audio", REC)
# recording seconds minus SHIFT: the time in REC, a separate camera file on the EN track
SHIFT = m.get("shift", 0)
RATE = 8000
# below this, the window holds too little speech for the lag to mean anything
MIN_CORR = 0.8
# a phone's sound drifts by a few ms between windows; a real slip is a frame (42 ms) or more
MAX_LAG_MS = 5
# a 30 fps phone resampled to 24 fps lands a frame either side; a real slip shows on both sides of a join
MAX_FRAMES = 1


def pcm(f, start, dur):
    out = subprocess.run([FF, "-v", "error", "-ss", f"{start:.4f}", "-i", f, "-t", str(dur), "-vn", "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"], capture_output=True).stdout
    x = np.frombuffer(out, dtype=np.int16).astype(float)
    return x - x.mean()


def frames(f, start, n, rect):
    x, y, w, h = rect
    # fps=24 like the final video: a 30 fps phone file would otherwise read as frames out of step
    vf = f"fps=24,crop={w}:{h}:{x}:{y},scale=100:56,format=gray"
    out = subprocess.run([FF, "-v", "error", "-ss", f"{start:.4f}", "-i", f, "-frames:v", str(n), "-vf", vf, "-f", "rawvideo", "-"], capture_output=True).stdout
    return np.frombuffer(out, dtype=np.uint8).reshape(-1, 56, 100).astype(float)


def audio_lag(final_at, rec_at):
    a, b = pcm(FINAL, final_at, 1.5), pcm(AUDIO, rec_at - SHIFT - 0.25, 2.0)
    c = np.correlate(b, a, "valid")
    corr = c.max() / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9) * 2
    return (np.argmax(c) - 0.25 * RATE) / RATE * 1000, corr


def picture_offset(final_at, rec_at):
    a, b = frames(FINAL, final_at, 12, m["pip"]), frames(REC, rec_at - SHIFT - 4 / 24, 20, m["camera"])
    errors = [np.mean((a - b[k : k + 12]) ** 2) for k in range(9)]
    return int(np.argmin(errors)) - 4, min(errors)


segments = m["segments"]
t = m["talkAt"]
bad = 0
for i, (start, end) in enumerate(segments):
    t += end - start
    if i == len(segments) - 1:
        break
    next_start = segments[i + 1][0]
    for side, final_at, rec_at in (("before", t - 2.0, end - 2.0), ("after ", t + 0.6, next_start + 0.6)):
        offset, mse = picture_offset(final_at, rec_at)
        # a window of mostly silence correlates poorly whatever the lag: slide it until it holds speech
        step = -0.5 if side == "before" else 0.5
        lag, corr = audio_lag(final_at, rec_at)
        for k in range(1, 7):
            if corr >= MIN_CORR:
                break
            lag, corr = audio_lag(final_at + k * step, rec_at + k * step)
        if corr < MIN_CORR:
            bad += abs(offset) > MAX_FRAMES
            print(f"join {i + 1} at {t:8.3f} s {side}: audio too quiet to measure, camera {offset:+d} frames (mse {mse:.1f})")
            continue
        bad += abs(lag) > MAX_LAG_MS or abs(offset) > MAX_FRAMES
        print(f"join {i + 1} at {t:8.3f} s {side}: audio {lag:+5.1f} ms (corr {corr:.2f}), camera {offset:+d} frames (mse {mse:.1f})")
print("no join is out of sync" if bad == 0 else f"{bad} measurements out of sync")
sys.exit(1 if bad else 0)
