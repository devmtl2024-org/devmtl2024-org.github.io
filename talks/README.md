# Talk videos

Turns the raw Google Meet recording of a talk into a YouTube-ready video, in the channel's style:

- a title card with the speaker's photo;
- a card for the Gold and Silver sponsors;
- the talk, with the slides full frame and the speaker's camera inset bottom-right, flubs cut out,
  and no Q&A;
- an outro card.

It also writes the title, the description with YouTube chapters, and draft subtitles.

Recordings and outputs stay outside the repo, one folder per talk (`~/Downloads/dev-mtl/recordings/<n> - <name>/`).

```bash
brew install ffmpeg whisper-cpp # once, plus the model, see the skill
yarn playwright install chromium --only-shell
export REPO=~/Development/nicoespeon/dev-mtl/website
source work/args.sh # inside the talk's folder: that talk's in/out, cuts, layout
node "$REPO/talks/make-talk-video.mjs" transcribe --chunk 0 "${ARGS[@]}"
node "$REPO/talks/make-talk-video.mjs" all "${ARGS[@]}"
```

Each step stays under 10 minutes. Choosing the in/out points, the cuts, the layout and the chapters
takes judgment: the full recipe is in [`.claude/skills/talk-video/SKILL.md`](../.claude/skills/talk-video/SKILL.md).
