---
name: talk-video
description: Turn a raw Google Meet recording of a /dev/mtl talk into a YouTube-ready video plus its title, description with chapters and draft subtitles. The video has a title card, a Gold/Silver sponsor card, the slides full frame with a camera inset, flubs cut out, no Q&A, and an outro. Use when asked to process, edit or prepare a talk recording or video for YouTube, or to do the next speaker's video.
---

# Talk video from a Meet recording

The tooling is in `talks/`:

- `make-talk-video.mjs`: the steps;
- `talk-cards.html`: the title, sponsor and outro cards;
- `talk-music.mjs`: a synthesized music bed.

The script does the mechanics. **The editing decisions are yours**: in/out points, cuts, layout,
chapters. This recipe holds what Nicolas approved on the 2026 pilot (Thomas Salmon, four rounds of
feedback). Follow it rather than re-deriving the style.

## Inputs and outputs

- **Talk folder:** `~/Downloads/dev-mtl/recordings/<n> - <name>/`. It holds the Meet recording
  (`… Track FR|EN <title> … Recording.mp4`) and sometimes an event photo Nicolas dropped there
  (`IMG_*.jpg`, `PXL_*.jpg`).
- **Talk metadata:** `src/assets/speakers-{year}/<slug>.json` (title, description, bio, LinkedIn). Read it,
  never edit it while making the video.
- **Language:** the track in the file name: `Track FR` → `--lang fr`, `Track EN` → `--lang en`. It
  sets the whisper language, the subtitle file name and the outro card text.
- **EN track (2026):** Meet's sound is silent and Meet has no camera. A phone filmed the speaker
  with sound (`N-audio+camera-<name>.mp4`, portrait). Pass it as `--camera-file` with
  `--camera-offset` (the recording's time at the phone file's start): sound and camera come from the
  phone, the slides from Meet. Measure the offset by matching slide changes on the projected screen
  in the phone video with Meet's share, and confirm it by eye early and late in the talk. `--camera`
  is then a rect of the phone frame. Zack's `work/args.sh` (`2 - Zack`) is the example.
- **Per-talk instructions:** each talk has a Notion task in the project « Organiser /dev/mtl 2026 »
  (for example: a part to cut, a consent to confirm before publishing). The orchestrator reads it and
  passes it on in the brief.
- **Outputs, in the talk folder (never in the repo):**
  - `<slug>-youtube.mp4`;
  - `thumbnail.png`;
  - `youtube.md`: title, description, chapters, notes for Nicolas;
  - `<slug>.<lang>.srt`;
  - `chapters.tsv`;
  - `work/`: intermediates, about 2 GB.

All of a talk's settings live in `work/args.sh`. Copy the 2026 pilot's
(`talks/example-2026-thomas/args.sh`, which also has its `notes.md` and `chapters.tsv`) and change
it:

```bash
ARGS=(--speaker "$REPO/src/assets/speakers-2026/<slug>.json" --recording "<file>.mp4" --lang fr
  --in 369 --out 2336.25 --cut 626.75-636.625,2160.125-2163.5/0.167
  --photo IMG_7315.jpg --photo-focus 0.52,0.56 --photo-zoom 3
  --slide 0,90,960,540 --camera 962,270,318,180 --camera-crop 16,0,286,161
  --pip-width 200 --pip-margin 6 --pip-border 2
  --chapters chapters.tsv --notes work/notes.md)
```

Run every step from the talk folder as `node "$REPO/talks/make-talk-video.mjs" <step> "${ARGS[@]}"`, with `REPO` set to
this repo's path.

## Setup (once per machine)

```bash
brew install ffmpeg whisper-cpp
yarn playwright install chromium --only-shell
mkdir -p ~/.cache/whisper-cpp && curl -fL -o ~/.cache/whisper-cpp/ggml-large-v3-turbo.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin # 1.6 GB
```

The cards load Archivo from Google Fonts, so they need network access.

## Recipe

Every command must finish in under 10 minutes (the tool limit). Run all of them in the foreground,
one step per call, and never in the background.

### 1. Layout

1. Extract one frame per minute across the recording.
2. Measure the shared-slide rectangle (`--slide`) and the speaker's camera tile (`--camera`) with
   pixel inspection or `cropdetect`, never by eye.
3. Check that the layout never changes across all the frames. If it does (screen share stopped,
   speaker view, a second presenter), report it before encoding. When the slides sit inside a
   wider share (Keynote window, then a full-screen demo), crop `--slide` to the slide and switch
   for the demo with `--slide-at "from-to=x,y,w,h"` (recording seconds, `;`-separated). The crop
   switches hard at each boundary: put it on a cut or a slide change.
4. Choose `--camera-crop`: the tightest 16:9 crop of the tile that keeps the speaker's head and
   shoulders in frame on **every** sampled frame. Speakers walk around: Thomas only allowed 1.1×,
   and that's fine. Also crop out Meet's name label.

### 2. Transcript

1. Set a provisional `--in` at the first speech.
2. Run `transcribe --chunk k` for each 15-minute chunk, one call per chunk (about 2.5 min each).

The transcript covers everything from `--in` to the end of the recording. If you later move `--in`
earlier, delete `work/whisper/` and transcribe again.

### 3. In and out points

- **In:** the speaker's first real sentence. Cut sound checks (« est-ce que vous m'entendez? »),
  setup and « alors, c'est parti ». If an MC introduces the speaker, flag it in your report and
  leave it out unless the brief says to keep it.
- **Out:** right after the speaker concludes and thanks the room. **No Q&A.** Keep a closing joke or
  last line if a clean cut exists after it.
- **No notification or popup on any kept frame near the out point.** Check every frame there.
- Every cut point falls in a speech gap. Find the gaps with RMS levels or `silencedetect` plus the
  transcript's timings.

### 4. Cuts inside the talk (`--cut`)

**Cut** these when a clean join exists:

- false starts and restarts (« il faut juste que je recommence »);
- self-corrections wrapped in « désolé / excusez-moi / pardon » when the speaker pauses around them;
- laser and cursor fumbling;
- popups and notifications over the slides;
- the desktop or any non-slide screen shown by accident;
- a slide shown too early, then taken back.

**Keep:**

- audience interaction: « pardon? » to someone in the room, people answering during an exercise,
  live typing of their answers;
- pauses while a slide builds;
- story dialogue that happens to contain « désolé »;
- a correction in the middle of continuous speech, which leaves no gap to cut in.

A clean join means:

- both cut points sit in speech gaps and no word is cut;
- the slide is identical on both sides, or changes naturally, like a result appearing.

`--cut a-b/0.167` freezes the picture for the last 0.167 s before `a`. Use it when the next slide
shows a few frames before the last word ends.

Hard cuts by default. Allow a crossfade of 0.3 s or less only if a hard cut looks jarring. The camera
inset jumps a little at each join because the speaker moved. Nicolas accepts that.

### 5. Picture-in-picture

Bottom-right, `--pip-width 200 --pip-margin 6 --pip-border 2` (15.6% of the frame, coral border).

Check it against every sampled slide and every chapter frame:

- covering minor text (a footer, a button label, one word at a line's end) is acceptable;
- covering titles and body text is not.

List each overlap with its time range. If no position works, report the trade-off instead of
guessing.

### 6. Chapters (`chapters.tsv`)

Write one `<recording seconds>\t<label>` line per chapter. The script adds `00:00 Introduction`.

- Use 6 to 12 chapters, labelled in the talk's language.
- Take the boundaries from the transcript and check them against the slide changes (scene detection).
  Use section dividers, agenda items, the demo and the conclusion.
- Put each time **on** the measured slide change, not a second before it. Otherwise YouTube opens the
  chapter on the previous slide.
- YouTube rules: at least 3 chapters, each at least 10 s long, the first at 00:00.

### 7. Notes for Nicolas (`work/notes.md`, in French)

Start with `## Notes à vérifier avant publication`, then one bullet per heading:

- **Coupe:** the in and out points with the first and last words, the Q&A removed, and each inner
  cut with its time in the final video and what it removed;
- **Mise en page:** the rectangles and the overlaps;
- **Chapitres;**
- **Sous-titres:** proofread (step 9), with the cues you could not settle and their timecodes;
- **Photo:** the source, and whether you confirmed it's the speaker;
- **Commanditaires:** Or + Argent only.

Thomas's notes are a good example: `talks/example-2026-thomas/notes.md`.

### 8. Render

1. Run `cards --stills 1` (2 s) and look at `work/still-*.png`.
   - The title must fit.
   - The photo must be sharp: the script warns below 1.5 photo pixels per screen pixel.
   - Every logo must be legible.
   - Use an event photo if the folder has one: crop it on the speaker with
     `--photo-focus x,y --photo-zoom n`. Otherwise the site photo is used.
2. Run `cards` and then `audio`.
3. Run `video --only head,1-body`, then `video --only 2-body,3-body,tail`, and so on.
   - Each body piece covers about 1000 s and encodes in 1–2.5 min.
   - The final file is joined once every piece exists.
4. Run `docs`, which writes `youtube.md` and the `.srt` on the final timeline.

### 9. Proofread the subtitles

The subtitles go up with the video, so proofread them before the upload, not after. On the pilot,
whisper misheard about 65 of 595 cues.

1. Keep the raw file: copy `<slug>.<lang>.srt` to `work/<slug>.<lang>.raw.srt`.
2. Read every cue (number plus text, without the timecodes) and fix:
   - the speaker's, sponsors' and communities' names;
   - the talk's jargon and slide text: check it against the slide frames (« Bonval, Contexte, MD »
     was `docs/brumeval-context.md`);
   - garbled phrases whose meaning is clear from context.
3. Keep the speaker's own words, even franglais: « feeder son AI », « l'AI ».
4. Write the fixes as a list of `(cue number, wrong text, right text)` in `work/srt-fixes.py`, and
   apply them with a script that asserts each wrong text is present. `docs` rewrites the `.srt`, so
   re-run that script whenever you re-run `docs`.
5. List the cues you cannot settle without listening, with their timecode and text, for Nicolas.

### 10. Verify before reporting (measure, don't assume)

Check the file, the sound and the sync:

- `ffprobe`: frame count = duration × 24, 1280x720, AAC 48 kHz.
- A full decode with `ffmpeg -v error -i <final> -f null -` reports no errors.
- `ebur128`: about -16 LUFS and a true peak below -1 dBTP.
- A/V sync at every join: the `sync` step compares the audio and the camera inset on both sides of
  each join with the recording. It must print `no join is out of sync`. It needs numpy, and it does
  catch a 125 ms shift.

Check the frames:

- the last frame before and the first frame after every join, in one sheet;
- a frame at every chapter timestamp, each on its intended slide, in one sheet;
- the intro, the sponsor card, just after the wipe, the last talk frame and the outro.

### 11. Report

Give Nicolas, briefly:

- the final duration;
- the in and out points with the words at each;
- the applied cuts as **final-video timestamps** to review, with the words on either side;
- the candidates you skipped and why;
- the chapters;
- the overlaps;
- the subtitle cues left to check by ear;
- the check-sheet paths.

Tag every claim VERIFIED (with how) or ASSUMED.

## Running several talks in parallel

Spawn one subagent per talk. Each brief contains:

- the talk folder;
- « follow `.claude/skills/talk-video/SKILL.md` »;
- the Notion task's special instructions.

The subagents only write inside their own talk folder and read the repo, so they don't need
worktrees. **They must not edit `talks/`.** If the script needs a change, the subagent stops and
reports it, and the change is made once, in the repo.

On the M-series Mac used in 2026, one talk took about 12 min of machine time:

- whisper: about 2.5 min per 15-min chunk;
- encode: 4–5 min;
- cards and audio: about 1.5 min.

Two talks at once share the GPU, so expect each to run slower.

## After upload

- Fill `videoLink` in the speaker's JSON.
- Add the edition's playlist to the site.
- Once Nicolas confirms the upload, delete the talk's `work/` folder.
