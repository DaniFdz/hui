# Demo videos

`record.ts` records HUI's demo clips and the overview from this checkout:

```sh
node e2e/demo/record.ts                 # every clip, then overview.mp4
node e2e/demo/record.ts bots phone      # only these clips, and their overview
node e2e/demo/record.ts --out ~/Movies/hui-demo
node e2e/demo/record.ts bots --keep     # keep frames, logs and the demo HUI's folders
node e2e/demo/record.ts --accept-vscode-license   # every clip, including the VS Code one
node e2e/demo/record.ts --voice pi-speech/supertonic-F4 --music ~/Music/bed.mp3 voice   # the local speech clip
```

Filming a release's video is a procedure of its own:
[hui-release-video](../../.agents/skills/hui-release-video/SKILL.md).

Needs ffmpeg with libx264 and a Chromium-family browser (the same one the agent
browser tool finds). Output goes to `$TMPDIR/hui-demo-videos` unless `--out`
says otherwise: one 3840×2160, 30 fps MP4 per clip (the 1920×1080 stage drawn
at 2×, so text stays sharp) and, when two or more clips were recorded,
`overview.mp4`: the clips crossfaded, for sharing outside GitHub. On GitHub each
feature gets its own player instead. GitHub takes videos up to 100 MB on paid
plans and 10 MB on free ones. Clips open straight
on the app with a chapter tag and a caption per step; there are no title slides.
Videos never go into Git.

- The `workpane` clip opens VS Code through Microsoft's `code serve-web`, which
  HUI runs only after the VS Code Server license was accepted:
  `--accept-vscode-license` accepts it for the demo HUI. Its server download
  (about 220 MB) is kept in `<out>/.cache`.
- The `voice` clip plays a spoken question into Chromium's fake microphone and
  shows the real local speech flow: a live call on the utility model, then a
  dictated draft (`voice` in `scenes.ts`). It needs
  `pi-speech`'s models and executable in HUI's cache (`~/.cache/hui/pi-speech`,
  accepted once in Settings → Voice; `PI_SPEECH_MODELS` and `PI_SPEECH_BIN`
  override the paths). The recorder starts one `pi-speech` server (`speech.ts`)
  for narration, the fake microphone and the spoken answers' audio, and the
  demo HUI runs its own local `pi-speech` from the same cache. The clip's audio
  is mixed in at the times the call says each sentence (`watchVoice`).
- The `phone` clip shows HUI at 390×844 in a phone frame, with touch input and
  `pointer: coarse` / `hover: none`, as a phone browser over Tailscale would.
- Demo terminals run a plain zsh with a short prompt, not your own shell setup.

## Captions

Clips carry no audio stream at all. A caption is a few words plus one line, and
the picture tells the rest. Nothing speaks for a beat, so a silent beat must end
with an explicit hold: a `pause` of at least 3000 ms, which is about two seconds
on screen because `pause` sleeps its input times `PACE` (0.7), or a `cut` that
lands on the framed picture. `say` and `quiet` do nothing without a voice.

The `--voice <model>/<voice>` and `--music <file>` flags still exist as unused
optional paths, not as part of a clip.

## How it works

- Each clip launches a fresh `e2e/visual-verification.mjs launch --demo`: real
  HUI, Pi Durable and tools, isolated state, the fake GitHub and Datadog CLIs, and
  a scripted model (`provider.ts`) instead of a real one. `seed.ts` creates the
  demo world: small Git repositories under `/tmp/acme-*`, sessions of an
  imaginary team, GitHub pull requests and Acme's Datadog org.
- The Rich chat clip's Datadog card needs a graph: before recording, its scene
  draws one on the stage (Chrome renders the SVG) and uploads it to the scripted
  model's server, which serves it as the fake pup's snapshot.
- Headless Chrome opens `stage.html` (served by the verification server at
  `/__demo/stage`, so HUI's widgets accept their ancestors) with HUI in an
  iframe, and `record.ts` drives it with real mouse and keyboard input through
  CDP while a synthetic cursor, captions and camera zoom are drawn on the stage.
  Screencast frames are encoded with ffmpeg.
- `scenes.ts` holds the clips. A scene's prompts must match a script's `when`
  in `provider.ts`; scripts run tools for real, so file paths and commands must
  work in the seeded repositories.

## Changing a clip

Edit the scene and its script, then record only that clip. A failed step saves
`<scene>-failed.png` in the output directory; `HUI_DEMO_DEBUG=1` logs each wait
and slow CDP call. Waits synchronize on visible text or elements; `pause` is
pacing for the viewer and `cut` skips a wait the viewer should not sit through.
`node --test e2e/demo/provider.test.ts` checks the scripted model.
