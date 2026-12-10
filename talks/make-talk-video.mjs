// Turns a raw Google Meet recording of a /dev/mtl talk into a YouTube-ready video:
// title card → sponsor card → the talk, untouched → outro card, with a synthesized music bed.
//
// Each step is its own command, so every call stays well under 10 minutes:
//   node make-talk-video.mjs <step> --speaker <json> --recording <mp4> --in <s> [--out <s>] [--cut <a-b,c-d>] [--photo <img>]
//     [--slide x,y,w,h --camera x,y,w,h --camera-crop x,y,w,h --pip-width 272 --pip-margin 16 --pip-border 2]
//     [--photo-focus <x,y fractions>] [--photo-zoom <n>] [--outdir <dir>] [--chapters <tsv>] [--notes <md>] [--chunk <k>] [--only <pieces>] [--site <website repo>] [--lang fr|en] [--slide-at "a-b=x,y,w,h;…"]
//     [--camera-file <mp4> --camera-offset <s>] [--audio-file <wav, on the timeline of --camera-file or the recording>]
//
//   transcribe [--chunk k]  French transcript of the talk with whisper-cpp, 15-min chunks (~2.5 min each)
//   cards [--stills 1]      intro, sponsor and outro cards + thumbnail.png (headless Chromium);
//                           --stills 1 only screenshots each card's last frame into work/, to check a layout
//   audio                   music bed + talk audio, loudness-normalized to -16 LUFS
//   video [--only head,1-body] the final <slug>-youtube.mp4 (~6 min for a 50-min talk, split it over calls with --only)
//   docs                    youtube.md and <slug>.<lang>.srt, both on the final video's timeline
//   sync                    audio lag and camera offset on both sides of every join (needs numpy)
//   all                     cards, audio, video, docs (transcribe first, chunk by chunk)
//
// --in/--out are seconds in the recording; --cut removes spans of it (hard cuts, pick them in speech gaps).
// --cut a-b/0.167 also freezes the picture over the last 0.167 s before a, when the slide changes
// a few frames before the speaker's last word ends.
// --chapters is a TSV of "<recording seconds>\t<label>".
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderMusic } from "./talk-music.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = "/opt/homebrew/bin/ffmpeg";
const FFPROBE = "/opt/homebrew/bin/ffprobe";
const WHISPER = "/opt/homebrew/bin/whisper-cli";
const WHISPER_MODEL = path.join(
  process.env.HOME,
  ".cache/whisper-cpp/ggml-large-v3-turbo.bin",
);
const FPS = 24;
const W = 1280;
const H = 720;
const INTRO = 9;
const SPONSORS = 4.5;
const OUTRO = 6;
// every cut between cards and the talk is the same diagonal wipe
const WIPE = 0.75;
// seconds of talk re-encoded together with the card next to it
const EDGE = 3;
// the talk audio fades out at the very end of the wipe, so a cut right after the last word keeps it whole
const TALK_FADE_OUT = 0.3;
// every video input goes through this so the filters can join them
const prep = "settb=AVTB,fps=24,format=yuv420p,setsar=1";
const CHUNK = 900;
// each body piece encodes in about 2.5 min, well under the 10-min limit of one call
const BODY_PIECE = 1000;
const TARGET_LUFS = -16;
const SPONSOR_TIERS = [
  { level: "or", label: "Or" },
  { level: "argent", label: "Argent" },
];

const [step = "all", ...rest] = process.argv.slice(2);
const opts = parseArgs(rest);
const SITE = path.resolve(opts.site ?? path.join(HERE, ".."));
const speakerFile = required("speaker");
const speaker = JSON.parse(fs.readFileSync(speakerFile, "utf8"));
const slug = opts.slug ?? path.basename(speakerFile, ".json");
// the language the talk is given in: transcript, subtitles file, outro card
const LANG = opts.lang ?? "fr";
if (!["fr", "en"].includes(LANG)) {
  throw new Error(`--lang must be fr or en, got "${LANG}"`);
}
const recording = path.resolve(required("recording"));
const OUTDIR = path.resolve(opts.outdir ?? path.dirname(recording));
const WORK = path.join(OUTDIR, "work");
fs.mkdirSync(WORK, { recursive: true });
const recordingDuration = probeDuration(recording);
// --camera-file: the speaker filmed on another device with its own sound (2026 EN track: a phone,
// Meet's sound is silent). --camera-offset: the recording's time at that file's start.
const cameraFile = opts["camera-file"]
  ? path.resolve(opts["camera-file"])
  : null;
const cameraOffset = Number(opts["camera-offset"] ?? 0);
// the file that holds the talk's sound and camera, and where a recording time falls in it
const source = cameraFile ?? recording;
// --audio-file: the talk's sound after cleanup (another room bleeding into the phone), on the same timeline as that file
const audioSource = opts["audio-file"]
  ? path.resolve(opts["audio-file"])
  : source;
const sourceTime = (recordingSeconds) =>
  snap(recordingSeconds - (cameraFile ? cameraOffset : 0));
const sourceEnd = cameraFile
  ? cameraOffset + probeDuration(cameraFile)
  : recordingDuration;
const trimIn = snap(Number(required("in")));
const trimOut = snap(
  Number(opts.out ?? Math.min(recordingDuration, sourceEnd)),
);
if (cameraFile && (trimIn < cameraOffset || trimOut > sourceEnd)) {
  throw new Error(
    `--camera-file covers ${cameraOffset}-${sourceEnd.toFixed(3)}s of the recording: --in and --out must fall inside`,
  );
}
// --slide-at "a-b=x,y,w,h;c-d=x,y,w,h" overrides --slide between recording seconds a and b, e.g. to
// crop a Keynote editor down to the slide but keep the whole screen during a live-coding demo
const slideChanges = (opts["slide-at"] ?? "")
  .split(";")
  .filter(Boolean)
  .map((entry) => {
    const [span, rect] = entry.split("=");
    const [from, to] = span.split("-").map((t) => snap(Number(t)));
    return { from, to, rect };
  });

// the kept spans of the recording, in order
const segments = keptSegments();
const talkDuration = segments.reduce((sum, [from, to]) => sum + to - from, 0);
// where the talk's first frame starts wiping in, on the final timeline
const TALK_AT = INTRO + SPONSORS - 2 * WIPE;
const OUTRO_AT = TALK_AT + talkDuration - WIPE;
const TOTAL = OUTRO_AT + OUTRO;
// a time inside a removed span lands on the join that replaces it
const toFinal = (recordingSeconds) =>
  TALK_AT +
  segments.reduce(
    (sum, [from, to]) =>
      sum + Math.min(Math.max(recordingSeconds - from, 0), to - from),
    0,
  );

const steps = {
  transcribe,
  cards,
  audio,
  video,
  docs,
  sync,
  all: async () => {
    await cards();
    await audio();
    await video();
    await docs();
  },
};
if (!steps[step]) {
  throw new Error(
    `Unknown step "${step}". Steps: ${Object.keys(steps).join(", ")}`,
  );
}
const started = Date.now();
await steps[step]();
console.log(`${step} done in ${Math.round((Date.now() - started) / 1000)}s`);

async function transcribe() {
  const dir = path.join(WORK, "whisper");
  fs.mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, "talk-16k.wav");
  // transcribed from --in to the end of the recording, so the out point can still move
  const origin = path.join(dir, "origin.json");
  if (!fs.existsSync(wav)) {
    ffmpeg([
      "-ss",
      sourceTime(trimIn),
      "-i",
      source,
      "-vn",
      "-ar",
      16000,
      "-ac",
      1,
      "-c:a",
      "pcm_s16le",
      wav,
    ]);
    fs.writeFileSync(origin, JSON.stringify({ in: trimIn }));
  }
  const transcribedFrom = JSON.parse(fs.readFileSync(origin, "utf8")).in;
  const chunks = Math.ceil((sourceEnd - transcribedFrom) / CHUNK);
  const todo =
    opts.chunk === undefined ? [...Array(chunks).keys()] : [Number(opts.chunk)];
  for (const k of todo) {
    const part = path.join(dir, `part-${k}`);
    ffmpeg([
      "-ss",
      k * CHUNK,
      "-t",
      CHUNK,
      "-i",
      wav,
      "-c",
      "copy",
      `${part}.wav`,
    ]);
    // no context carried between segments: a silent stretch otherwise sends whisper into a loop
    run(WHISPER, [
      "-m",
      WHISPER_MODEL,
      "-l",
      LANG,
      "-f",
      `${part}.wav`,
      "-mc",
      0,
      "-ml",
      80,
      "-sow",
      "--prompt",
      `${speaker.title}. ${speaker.name}, /dev/mtl.`,
      "-osrt",
      "-otxt",
      "-of",
      part,
      "-np",
    ]);
    console.log(`chunk ${k + 1}/${chunks} transcribed`);
  }
}

async function cards() {
  const { chromium } = createRequire(path.join(SITE, "package.json"))(
    "playwright",
  );
  const data = {
    year: speaker.time.slice(0, 4),
    title: speaker.title,
    name: speaker.name,
    lang: LANG,
    photo: fileUrl(
      path.resolve(opts.photo ?? path.join(SITE, "public", speaker.image)),
    ),
    logo: fileUrl(path.join(HERE, "logo-blanc.svg")),
    tiers: sponsorTiers(),
    // --photo-focus 0.52,0.56 --photo-zoom 3: crop a wide event photo around the speaker
    ...(opts["photo-focus"] && {
      photoFocus: opts["photo-focus"].split(",").map(Number),
    }),
    ...(opts["photo-zoom"] && { photoZoom: Number(opts["photo-zoom"]) }),
  };
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("requestfailed", (r) =>
    errors.push(`${r.url()} ${r.failure()?.errorText}`),
  );
  await page.goto(fileUrl(path.join(HERE, "talk-cards.html")));
  await page.evaluate((d) => window.setup(d), data);
  await page.waitForFunction(() => window.READY === true, null, {
    timeout: 30000,
  });
  const fonts = await page.evaluate(() => window.FONTS_OK);
  const density = await page.evaluate(() => window.PHOTO_DENSITY);
  console.log(`photo: ${density.toFixed(2)} photo pixels per screen pixel`);
  if (density < 1.5) {
    console.warn(
      "The photo is upscaled on the title card: it will look soft (zoom out or use a larger photo)",
    );
  }
  if (!fonts) {
    console.warn(
      "Archivo did not load (offline?): the cards fall back to a system font",
    );
  }
  if (errors.length) {
    throw new Error(`The card page has errors:\n${errors.join("\n")}`);
  }
  // --stills: only each card's last frame, in a few seconds, to check a layout before rendering
  if (opts.stills !== undefined) {
    for (const card of ["intro", "sponsors", "outro"]) {
      await page.evaluate((c) => window.show(c, 1e3), card);
      await page.screenshot({ path: path.join(WORK, `still-${card}.png`) });
    }
  } else {
    for (const [card, seconds] of [
      ["intro", INTRO],
      ["sponsors", SPONSORS],
      ["outro", OUTRO],
    ]) {
      await renderCard(page, card, seconds);
    }
    await page.evaluate(() => window.show("intro", 1e3));
    await page.screenshot({ path: path.join(OUTDIR, "thumbnail.png") });
  }
  await browser.close();
}

async function renderCard(page, card, seconds) {
  const out = path.join(WORK, `card-${card}.mp4`);
  const frames = Math.round(seconds * FPS);
  const tmp = path.join(WORK, `frames-${card}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  for (let i = 0; i < frames; i++) {
    await page.evaluate(([c, t]) => window.show(c, t), [card, i / FPS]);
    await page.screenshot({
      path: path.join(tmp, `${String(i).padStart(4, "0")}.png`),
    });
  }
  ffmpeg([
    "-framerate",
    FPS,
    "-i",
    path.join(tmp, "%04d.png"),
    "-vf",
    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    ...videoCodec(),
    out,
  ]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${card}: ${frames} frames → ${out}`);
}

function sponsorTiers() {
  const dir = path.join(SITE, "src/assets/sponsors");
  const sponsors = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
    .filter((s) => s.isEnabled);
  return SPONSOR_TIERS.map(({ level, label }) => ({
    label,
    sponsors: sponsors
      .filter((s) => s.level === level)
      // the site lists each tier by order of arrival
      .sort(
        (a, b) =>
          a.joinedAt.localeCompare(b.joinedAt) || a.name.localeCompare(b.name),
      )
      .map((s) => ({
        name: s.name,
        logo: fileUrl(path.join(SITE, "public", s.logo)),
      })),
  })).filter((tier) => tier.sponsors.length);
}

async function audio() {
  const headMusic = path.join(WORK, "music-head.wav");
  const outroMusic = path.join(WORK, "music-outro.wav");
  renderMusic(headMusic, {
    duration: TALK_AT + WIPE + 1.5,
    fadeOutAt: TALK_AT,
    fadeOut: WIPE + 1.2,
    ending: false,
  });
  renderMusic(outroMusic, {
    duration: OUTRO + WIPE,
    fadeInFor: WIPE,
    ending: true,
  });
  const mixed = path.join(WORK, "mix.wav");
  const talkMs = Math.round(TALK_AT * 1000);
  const outroMs = Math.round(OUTRO_AT * 1000);
  ffmpeg([
    "-i",
    headMusic,
    "-i",
    outroMusic,
    ...segments.flatMap(([from, to]) => [
      "-ss",
      sourceTime(from),
      "-t",
      to - from,
      "-i",
      audioSource,
    ]),
    "-filter_complex",
    [
      // the bed renders near -14 LUFS and the talks near -16: -6 dB keeps the music under the speech
      `[0:a]volume=-6dB[m0]`,
      // 20 ms fades on each side of a --cut, against clicks; the spans are joined end to end so the sync holds
      ...segments.map(
        ([from, to], i) =>
          `[${i + 2}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${to - from},afade=t=in:d=0.02,afade=t=out:st=${to - from - 0.02}:d=0.02[s${i}]`,
      ),
      `${segments.map((_, i) => `[s${i}]`).join("")}concat=n=${segments.length}:v=0:a=1,afade=t=in:d=0.4,afade=t=out:st=${talkDuration - TALK_FADE_OUT}:d=${TALK_FADE_OUT},adelay=${talkMs}|${talkMs}[talk]`,
      `[1:a]volume=-6dB,adelay=${outroMs}|${outroMs}[m1]`,
      `[m0][talk][m1]amix=inputs=3:normalize=0:duration=longest,atrim=0:${TOTAL}[a]`,
    ].join(";"),
    "-map",
    "[a]",
    "-c:a",
    "pcm_s24le",
    mixed,
  ]);
  const measured = loudness(mixed);
  const gain = TARGET_LUFS - measured.integrated;
  // a gain change alone keeps the talk's dynamics; the limiter only catches what the gain pushes over.
  // 0.79 (-2 dBFS) leaves room for the AAC encode, which overshoots by about 0.6 dB
  const limiter =
    measured.truePeak + gain > -1.5
      ? ",alimiter=limit=0.79:level=disabled:latency=1"
      : "";
  const final = path.join(WORK, "audio-final.wav");
  ffmpeg([
    "-i",
    mixed,
    "-af",
    `volume=${gain.toFixed(2)}dB${limiter}`,
    "-c:a",
    "pcm_s24le",
    final,
  ]);
  const after = loudness(final);
  console.log(
    `audio: ${measured.integrated} → ${after.integrated} LUFS, true peak ${after.truePeak} dBTP${limiter ? " (limited)" : ""}, ${probeDuration(final).toFixed(3)}s`,
  );
}

// Only the seconds around the cards go through the wipe filter: run over the whole talk, it
// slowed the encode from ~15× to ~3× real time. The talk itself is a plain re-encode, then
// every piece is joined without re-encoding and muxed with the one audio track.
async function video() {
  const out = path.join(OUTDIR, `${slug}-youtube.mp4`);
  const pieces = path.join(WORK, "pieces");
  fs.mkdirSync(pieces, { recursive: true });
  const frames = (seconds) => Math.round(seconds * FPS);
  // --only head,1-body encodes just those pieces, so a long talk splits over several calls;
  // the final file is joined once every piece exists
  const only = opts.only?.split(",");
  const piece = (name, args, seconds) => {
    const file = path.join(pieces, `${name}.mp4`);
    if (only && !only.some((o) => name.includes(o))) {
      return file;
    }
    ffmpeg([
      ...args,
      "-an",
      ...videoCodec(),
      "-frames:v",
      frames(seconds),
      file,
    ]);
    return file;
  };
  const head = piece(
    "0-head",
    [
      "-i",
      path.join(WORK, "card-intro.mp4"),
      "-i",
      path.join(WORK, "card-sponsors.mp4"),
      "-ss",
      segments[0][0],
      "-t",
      EDGE,
      "-i",
      recording,
      ...cameraInput(segments[0][0], EDGE),
      "-filter_complex",
      [
        `[0:v]${prep}[intro]`,
        `[1:v]${prep}[sponsors]`,
        talkLayout(
          "2:v",
          "talk",
          slideAt(segments[0][0], segments[0][0] + EDGE),
          "3:v",
        ),
        `[intro][sponsors]${wipe(INTRO - WIPE)}[v1]`,
        `[v1][talk]${wipe(TALK_AT)}[v]`,
      ].join(";"),
      "-map",
      "[v]",
    ],
    TALK_AT + EDGE,
  );
  // the talk minus the EDGE seconds the head and tail take, in pieces of at most BODY_PIECE seconds
  const bodySpans = segments
    .map(([from, to, hold], i) => [
      i === 0 ? from + EDGE : from,
      i === segments.length - 1 ? to - EDGE : to,
      hold,
    ])
    .flatMap(([from, to, hold]) => {
      const count = Math.ceil((to - from) / BODY_PIECE);
      return [...Array(count).keys()].map((k) => [
        snap(from + (k * (to - from)) / count),
        k === count - 1 ? to : snap(from + ((k + 1) * (to - from)) / count),
        k === count - 1 ? hold : 0,
      ]);
    })
    .flatMap(splitAtSlideChanges);
  const bodies = bodySpans.map(([from, to, hold], k) => {
    // the last `hold` seconds repeat the frame before them, so the picture cuts earlier than the sound
    const filter = hold
      ? `${talkLayout("0:v", "l", slideAt(from, to), "1:v")};[l]trim=end_frame=${Math.round((to - from - hold) * FPS)},tpad=stop_mode=clone:stop_duration=${hold}[v]`
      : talkLayout("0:v", "v", slideAt(from, to), "1:v");
    return piece(
      `${k + 1}-body`,
      [
        "-ss",
        from,
        "-i",
        recording,
        ...cameraInput(from),
        "-filter_complex",
        filter,
        "-map",
        "[v]",
      ],
      to - from,
    );
  });
  console.log(
    `body pieces: ${bodySpans.map(([from, to]) => `${from.toFixed(3)}-${to.toFixed(3)}`).join(", ")}`,
  );
  const tail = piece(
    `${bodySpans.length + 1}-tail`,
    [
      "-ss",
      trimOut - EDGE,
      "-t",
      EDGE,
      "-i",
      recording,
      "-i",
      path.join(WORK, "card-outro.mp4"),
      ...cameraInput(trimOut - EDGE, EDGE),
      "-filter_complex",
      [
        talkLayout("0:v", "talk", slideAt(trimOut - EDGE, trimOut), "2:v"),
        `[1:v]${prep}[outro]`,
        `[talk][outro]${wipe(EDGE - WIPE)}[v]`,
      ].join(";"),
      "-map",
      "[v]",
    ],
    EDGE - WIPE + OUTRO,
  );
  const missing = [head, ...bodies, tail].filter((f) => !fs.existsSync(f));
  if (missing.length) {
    console.log(
      `not joined yet, missing: ${missing.map((f) => path.basename(f)).join(", ")}`,
    );
    return;
  }
  const list = path.join(pieces, "list.txt");
  fs.writeFileSync(
    list,
    [head, ...bodies, tail]
      .map((f) => `file '${f.replace(/'/g, "'\\''")}'`)
      .join("\n"),
  );
  ffmpeg([
    "-f",
    "concat",
    "-safe",
    0,
    "-i",
    list,
    "-i",
    path.join(WORK, "audio-final.wav"),
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    48000,
    "-movflags",
    "+faststart",
    out,
  ]);
  console.log(
    `${out}: ${probeDuration(out).toFixed(3)}s (expected ${TOTAL.toFixed(3)}s)`,
  );
}

// the --camera-file input for a span of the recording, after the inputs the filter already numbers
function cameraInput(from, seconds) {
  if (!cameraFile) {
    return [];
  }
  return [
    "-ss",
    sourceTime(from),
    ...(seconds ? ["-t", seconds] : []),
    "-i",
    cameraFile,
  ];
}

function slideAt(from, to) {
  const crossed = slideChanges
    .flatMap((c) => [c.from, c.to])
    .find((t) => t > from && t < to);
  if (crossed !== undefined) {
    throw new Error(
      `--slide-at changes the crop at ${crossed}s, inside the card transition ${from}-${to}s`,
    );
  }
  return (
    slideChanges.find((c) => from >= c.from && to <= c.to)?.rect ?? opts.slide
  );
}

// a body piece never spans a --slide-at boundary: it is split there, so each piece has one crop
function splitAtSlideChanges([from, to, hold]) {
  const cuts = slideChanges
    .flatMap((c) => [c.from, c.to])
    .filter((t) => t > from && t < to)
    .sort((a, b) => a - b);
  const bounds = [from, ...cuts, to];
  return bounds
    .slice(0, -1)
    .map((start, k) => [start, bounds[k + 1], k === cuts.length ? hold : 0]);
}

// Meet records the shared slides letterboxed with the camera tile beside them. --slide x,y,w,h crops
// the slides to fill the frame (fit and padded with navy if they are not 16:9); --camera x,y,w,h puts
// the speaker in a small picture-in-picture, bottom right, with a thin coral border. --camera-crop x,y,w,h
// (inside the camera tile) zooms on the speaker; --pip-width (272, about 21% of the frame),
// --pip-margin (16) and --pip-border (2) tune it.
// Without --slide, the recording is used as is. With --camera-file, --camera is a rect of that file,
// read from the `cameraStream` input.
function talkLayout(input, output, slide = opts.slide, cameraStream) {
  if (!slide) {
    return `[${input}]${prep}[${output}]`;
  }
  const rect = (value) => {
    const [x, y, w, h] = value.split(",").map(Number);
    return `crop=${w}:${h}:${x}:${y}`;
  };
  const slides = `${rect(slide)},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x01055E`;
  if (!opts.camera) {
    return `[${input}]${slides},${prep}[${output}]`;
  }
  const camera = opts["camera-crop"]
    ? `${rect(opts.camera)},${rect(opts["camera-crop"])}`
    : rect(opts.camera);
  const { pipW, pipH, border, pipX, pipY } = pipBox();
  return [
    cameraFile
      ? `[${input}]null[${output}_s];[${cameraStream}]${prep}[${output}_c]`
      : `[${input}]split=2[${output}_s][${output}_c]`,
    `[${output}_s]${slides}[${output}_sl]`,
    `[${output}_c]${camera},scale=${pipW}:${pipH}:flags=lanczos,pad=${pipW + 2 * border}:${pipH + 2 * border}:${border}:${border}:color=0xff9b62[${output}_pip]`,
    `[${output}_sl][${output}_pip]overlay=${pipX}:${pipY},${prep}[${output}]`,
  ].join(";");
}

// A diagonal wipe with a thin coral edge, left to right, like the title card's navy panel.
// The coral is written as YUV values: the expression runs on each plane of the yuv420p frame.
function wipe(offset) {
  const band = 0.012;
  // X and Y are already per plane, so the chroma planes need no scaling; leaning like the title card's panel
  const d = "(X/W + Y/H*0.3)/1.3";
  const edge = `((1-P)*(1+2*${band})-${band})`;
  // #ff9b62 in BT.709 limited range
  const coral = "if(eq(PLANE,0),164,if(eq(PLANE,1),93,174))";
  const expr = `if(lt(${d},${edge}-${band}),B,if(lt(${d},${edge}),${coral},A))`;
  return `xfade=transition=custom:duration=${WIPE}:offset=${offset.toFixed(4)}:expr='${expr}'`;
}

async function docs() {
  const link = speakerLink();
  const md = [
    "# YouTube",
    "",
    "## Titre",
    "",
    `${speaker.title} − ${speaker.name}`,
    "",
    "## Description",
    "",
    "```",
    "/dev/mtl website - https://dev-mtl.ca",
    "",
    speaker.description.trim(),
    "",
    link ? `${speaker.name} - ${link}` : speaker.name,
    ...(speaker.bio ? [speaker.bio.trim()] : []),
    "",
    ...chapters().map(({ at, label }) => `${timestamp(at)} ${label}`),
    "```",
    "",
    // --notes: what a human should double-check before publishing
    ...(opts.notes ? [fs.readFileSync(opts.notes, "utf8").trim(), ""] : []),
  ];
  if (/[<>]/.test(md.join(""))) {
    console.warn(
      "YouTube rejects < and > in descriptions: remove them before pasting",
    );
  }
  fs.writeFileSync(path.join(OUTDIR, "youtube.md"), md.join("\n"));
  const srt = subtitles();
  if (srt) {
    fs.writeFileSync(path.join(OUTDIR, `${slug}.${LANG}.srt`), srt);
  }
  console.log(
    `youtube.md${srt ? ` and ${slug}.${LANG}.srt` : ""} written in ${OUTDIR}`,
  );
}

function speakerLink() {
  if (speaker.linkedin) {
    return speaker.linkedin;
  }
  if (speaker.website) {
    return speaker.website;
  }
  return speaker.github ? `https://github.com/${speaker.github}` : null;
}

function chapters() {
  if (!opts.chapters) {
    return [{ at: 0, label: "Introduction" }];
  }
  const rows = fs
    .readFileSync(opts.chapters, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => {
      const [at, label] = line.split("\t");
      // rounded up: a chapter that starts on a join must not open on the frames before it
      return {
        at: Math.max(0, Math.ceil(toFinal(parseTime(at)))),
        label: label.trim(),
      };
    });
  const list = [
    { at: 0, label: "Introduction" },
    ...rows.filter((r) => r.at > 0),
  ];
  list.forEach((c, i) => {
    const next = list[i + 1]?.at ?? TOTAL;
    if (next - c.at < 10) {
      throw new Error(
        `Chapter "${c.label}" lasts less than 10 s: YouTube would drop every chapter`,
      );
    }
  });
  if (list.length < 3) {
    throw new Error("YouTube needs at least 3 chapters");
  }
  return list;
}

function subtitles() {
  const dir = path.join(WORK, "whisper");
  const parts = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => /^part-\d+\.srt$/.test(f))
        .sort((a, b) => partIndex(a) - partIndex(b))
    : [];
  if (!parts.length) {
    return null;
  }
  const transcribedFrom = JSON.parse(
    fs.readFileSync(path.join(dir, "origin.json"), "utf8"),
  ).in;
  // cue times in recording seconds
  const shift = (f) => partIndex(f) * CHUNK + transcribedFrom;
  const cues = parts.flatMap((f) =>
    parseSrt(fs.readFileSync(path.join(dir, f), "utf8")).map((c) => ({
      ...c,
      start: c.start + shift(f),
      end: c.end + shift(f),
    })),
  );
  return (
    cues
      // whisper's stock hallucinations on silence, from its training subtitles
      .filter(
        (c) => c.text && !/sous-titr|radio-canada|amara\.org/i.test(c.text),
      )
      .flatMap((c) => {
        const kept = segments.find(
          ([from, to]) => c.start >= from && c.start < to - 0.2,
        );
        return kept
          ? [
              {
                ...c,
                start: toFinal(c.start),
                end: toFinal(Math.min(c.end, kept[1])),
              },
            ]
          : [];
      })
      .reduce(mergeFragments, [])
      .map(
        (c, i) =>
          `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`,
      )
      .join("\n")
  );
}

// whisper splits at 80 characters, which strands a word or two on a cue of its own
function mergeFragments(cues, cue) {
  const previous = cues.at(-1);
  const isFragment =
    cue.text.split(/\s+/).length <= 3 && cue.end - cue.start < 1.2;
  if (
    previous &&
    isFragment &&
    cue.start - previous.end < 0.3 &&
    previous.text.length + cue.text.length < 110
  ) {
    return [
      ...cues.slice(0, -1),
      { ...previous, end: cue.end, text: `${previous.text} ${cue.text}` },
    ];
  }
  return [...cues, cue];
}

function parseSrt(text) {
  return text
    .replace(/\r/g, "")
    .split(/\n\n+/)
    .map((block) => block.split("\n"))
    .filter((lines) => lines.length >= 3 && lines[1].includes("-->"))
    .map(([, times, ...lines]) => {
      const [start, end] = times
        .split("-->")
        .map((t) => parseTime(t.trim().replace(",", ".")));
      return { start, end, text: lines.join("\n").trim() };
    });
}

function pipBox() {
  const [, , cw, ch] = (opts["camera-crop"] ?? opts.camera)
    .split(",")
    .map(Number);
  const pipW = Number(opts["pip-width"] ?? 272);
  const pipH = 2 * Math.round((pipW * ch) / cw / 2);
  const border = Number(opts["pip-border"] ?? 2);
  const margin = Number(opts["pip-margin"] ?? 16);
  const pipX = W - margin - pipW - 2 * border;
  const pipY = H - margin - pipH - 2 * border;
  return { pipW, pipH, border, pipX, pipY };
}

// Audio lag and camera offset on both sides of every join, measured against the recording
function sync() {
  if (!opts.camera) {
    throw new Error(
      "sync compares the camera inset with the recording: it needs --camera",
    );
  }
  const [tx, ty, tw, th] = opts.camera.split(",").map(Number);
  const [cx, cy, cw, ch] = (opts["camera-crop"] ?? `0,0,${tw},${th}`)
    .split(",")
    .map(Number);
  const { pipW, pipH, border, pipX, pipY } = pipBox();
  const manifest = path.join(WORK, "joins.json");
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      ffmpeg: FFMPEG,
      // with --camera-file, sound and camera are checked against it: recording seconds minus shift
      recording: source,
      audio: audioSource,
      shift: cameraFile ? cameraOffset : 0,
      final: path.join(OUTDIR, `${slug}-youtube.mp4`),
      talkAt: TALK_AT,
      segments: segments.map(([from, to]) => [from, to]),
      camera: [tx + cx, ty + cy, cw, ch],
      pip: [pipX + border, pipY + border, pipW, pipH],
    }),
  );
  const result = spawnSync(
    "python3",
    ["-I", path.join(HERE, "check-sync.py"), manifest],
    { stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(`check-sync.py exited with ${result.status}`);
  }
}

function keptSegments() {
  const cuts = (opts.cut ?? "")
    .split(",")
    .filter(Boolean)
    .map((span) => {
      const [times, hold = 0] = span.split("/");
      const [from, to] = times.split("-").map((t) => snap(Number(t)));
      return { from, to, hold: snap(Number(hold)) };
    })
    .sort((a, b) => a.from - b.from);
  const bounds = [
    trimIn,
    ...cuts.flatMap(({ from, to }) => [from, to]),
    trimOut,
  ];
  const spans = [];
  for (let i = 0; i < bounds.length; i += 2) {
    // [from, to, seconds of picture frozen at the end]: see --cut a-b/hold
    spans.push([bounds[i], bounds[i + 1], cuts[i / 2]?.hold ?? 0]);
  }
  if (spans.some(([from, to]) => to - from <= EDGE)) {
    throw new Error(
      `Every span kept around a --cut must last more than ${EDGE} s`,
    );
  }
  return spans;
}

function partIndex(file) {
  return Number(file.match(/\d+/)[0]);
}

function parseTime(value) {
  return String(value)
    .split(":")
    .reduce((acc, part) => acc * 60 + Number(part), 0);
}

function timestamp(seconds) {
  const s = Math.floor(seconds);
  const hh = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

function srtTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

function videoCodec() {
  return [
    // constant quality: upscaled slide text stayed as crisp as a lossless encode at q 80 (about 2 Mb/s on
    // a dense slide), where a bitrate target undershot to ~1.4 Mb/s on static slides
    "-c:v",
    "h264_videotoolbox",
    "-q:v",
    80,
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    FPS,
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
  ];
}

// ebur128 rather than loudnorm's analysis: same EBU R128 measure, several times faster on a 50-min talk
function loudness(file) {
  const result = spawnSync(
    FFMPEG,
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-af",
      "ebur128=peak=true:framelog=quiet",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  const summary = result.stderr.slice(result.stderr.lastIndexOf("Summary:"));
  return {
    integrated: Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)[1]),
    truePeak: Number(summary.match(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/)[1]),
  };
}

function probeDuration(file) {
  const result = spawnSync(
    FFPROBE,
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" },
  );
  return Number(result.stdout.trim());
}

// cut on frame boundaries so the cards and the talk line up to the frame
function snap(seconds) {
  return Math.round(seconds * FPS) / FPS;
}

function ffmpeg(args) {
  run(FFMPEG, ["-y", "-hide_banner", "-loglevel", "error", ...args]);
}

function run(cmd, args) {
  const result = spawnSync(cmd, args.map(String), {
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (result.status !== 0) {
    throw new Error(`${path.basename(cmd)} exited with ${result.status}`);
  }
}

function fileUrl(file) {
  return pathToFileURL(file).href;
}

function parseArgs(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i += 2) {
    parsed[args[i].replace(/^--/, "")] = args[i + 1];
  }
  return parsed;
}

function required(name) {
  if (opts[name] === undefined) {
    throw new Error(`Missing --${name}`);
  }
  return opts[name];
}
