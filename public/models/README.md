# Models

This folder is for your own model files. No models are bundled with the project.
Only use files you have the right to use and publish.

## Quick way: drag and drop
Drag a `.glb` or `.vrm` file onto the page. It loads in the browser and is never uploaded.

## Library (catalog)
To give the site a browsable library with search, icons and a random pick:

1. Put your `.glb` / `.vrm` files here (and icon images with the same names, e.g. `Airi.png`, or in an `icons/` folder).
2. Generate the catalog:
   ```
   npm run catalog -- public/models
   ```
   This writes `public/models/catalog.json` with each file's name, size and SHA-256 checksum.
   Names like `Airi (Band).glb` become character "Airi", variant "Band".
3. Reload the site. See `catalog.example.json` for the format; you can edit the file to add tags.

The older `manifest.json` format (see `manifest.example.json`) still works.

## Hosting models somewhere else
Large files are better kept on a storage host or CDN than in this repo.

```
npm run catalog -- ./my-models --base https://cdn.example.com/models/ --out public/models/catalog.json
```

Then allow that host in the site's security policy by setting an environment variable
(`.env.local` for development, your host's settings, e.g. Vercel, for production):

```
ASSET_HOSTS="https://cdn.example.com"
```

Catalogs may only point to `https://` addresses or this site's own paths. Downloaded files are cached in the
browser and, when the catalog includes a checksum, must match it or they are rejected.
