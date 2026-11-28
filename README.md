# Motion Swap Viewer

A browser-based 3D character viewer. Load humanoid models (`.glb` / `.vrm`), play one model's animations on another
("motion swap"), apply an anime-style toon look, and export PNG / GIF / animated WebP. Everything runs in your browser.

## Run it

Requires Node.js 20+.

```
npm install
npm run dev        # http://localhost:3000
```

Production: `npm run build && npm start`.

## Add models

Drag a `.glb` or `.vrm` file onto the page (it stays on your computer), or build a library with
search, icons and a random pick using `npm run catalog`. See `public/models/README.md`. No models are bundled.

## Features

- Motion swap between rigs with different bone naming (Mixamo, Bip001, VRM, Blender-style names)
- Toon shading, rim light, outlines
- Play / pause / frame step / scrub; Space, arrow keys, Home
- Model library: search, icon grid, random pick, cached and checksum-verified downloads
- Shareable link (`?model=…&motion=…&animation=…`) for models listed in the manifest
- Export PNG, GIF, animated WebP, optionally with transparent background

## Limitations

Retargeting assumes the rigs have similar rest poses. Only self-contained `.glb` / `.vrm` files are read.

## License

MIT. See LICENSE and CREDITS.md.
