# Thomas's parameters, shared by every step: source this file, then node "$REPO/talks/make-talk-video.mjs" <step> "${ARGS[@]}"
ARGS=(--speaker "$REPO/src/assets/speakers-2026/thomas-salmon.json"
  --recording "_dev_mtl Track FR Le Context Engineering commence bien avant le prompt - 2026_11_27 09_48 EST - Recording.mp4"
  --in 369 --out 2336.25 --cut 626.75-636.625,1088.375-1095.125,1112.708-1123.083,2160.125-2163.5/0.167,2183.75-2195
  --photo IMG_7315.jpg --photo-focus 0.52,0.56 --photo-zoom 3
  --slide 0,90,960,540 --camera 962,270,318,180 --camera-crop 16,0,286,161
  --pip-width 200 --pip-margin 6 --pip-border 2
  --chapters chapters.tsv --notes work/notes.md)
