# Declarative video generation (`video-generation`)

`lib/video-generation/` implements the code-composed video capability from
`product-blueprints/video-generation.yaml` (story `us-vg-declarative-cut`):
storyboards, motion and captions are declared in a JSON project file, and the
cut is rendered to a real video file on local compute with no external
generation service.

## Run a project

```bash
node scripts/video-render.mjs examples/video-generation/declarative-cut/project.json --out /tmp/cut-demo
```

The output directory contains:

- `output.avi` — uncompressed 24-bit BGR AVI (`rawvideo`, readable by ffmpeg/ffprobe);
- `manifest.json` — canvas/timeline, per-scene `motionDigest` / `layerDigest` /
  `captionDigest`, and per-frame `baseDigest` / `captionDigest` / `digest`
  (SHA-256 of the RGB frame bytes).

Edit one caption text in `project.json` and render to a second directory: only
the frames covered by that caption change; other frames keep identical digests
and byte-identical AVI frame chunks, and every scene's motion digest is
unchanged.

## Declaration format (`video-generation/v1`)

```json
{
  "schema": "video-generation/v1",
  "name": "demo",
  "canvas": { "width": 320, "height": 180, "fps": 4 },
  "fonts": { "body": "assets/fonts/body.font.json" },
  "assets": { "badge": "assets/badge.ppm" },
  "scenes": [
    {
      "id": "open",
      "duration": 1,
      "background": "#0f1b2d",
      "motion": { "from": { "x": -0.15, "y": 0 }, "to": { "x": 0, "y": 0 }, "easing": "easeOut" },
      "layers": [{ "type": "image", "asset": "badge", "x": 24, "y": 24, "width": 72, "height": 72 }],
      "captions": [{ "text": "HELLO", "start": 0, "end": 1, "x": 24, "y": 130, "size": 2, "color": "#ffffff" }]
    }
  ]
}
```

- `motion` transforms layers per scene: `from`/`to` accept `x`/`y` (fractions of
  canvas width/height), `scale` (default 1) and `opacity` (0..1); `easing` is
  `linear`, `easeIn`, `easeOut` or `easeInOut`.
- `assets` are project-relative PNG (8-bit RGB/RGBA) or PPM (P3/P6) images.
- `fonts` are project-relative JSON bitmap fonts
  (`{ "schema": "video-generation/bitmap-font/v1", "height": 7, "glyphs": { "A": ["01110", ...] } }`).
  Captions without `font` use the built-in 5×7 ASCII font; glyphs missing from
  a custom font fall back to that font's `?` glyph (then the built-in `?`).
- `captions[].start`/`end` are scene-local seconds (`end` defaults to scene
  duration). Palette colours are `#rrggbb` (or `#rgb`).

## Missing resources (A2)

Every font/asset reference is resolved and preflighted before any output is
created. Missing resources abort with a message naming the resource and the
declaration line, e.g.:

```text
missing resource(s) in project.json:
  - font "body" at project.json:9 (/fonts/body): file not found: assets/fonts/missing.font.json
  - asset "logo" at project.json:12 (/assets/logo): file not found: assets/missing.ppm
```

The CLI exits with code `3` (invalid declaration: `2`, other error: `1`). Rendering
is staged in a temporary sibling directory and swapped in only after the video
and manifest are complete, so a failed render never produces a half-written cut
and never touches an existing output directory.

## Story evidence

```bash
node scripts/test-video-generation.mjs
node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A1
node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A2
```
