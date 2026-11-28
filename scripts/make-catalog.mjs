#!/usr/bin/env node
// Builds a catalog.json from a folder of model files.
//
//   npm run catalog -- public/models
//   npm run catalog -- public/models --base https://cdn.jsdelivr.net/gh/you/my-models@main/
//
// For every .glb / .vrm it records the name, size and SHA-256. Names like "Airi (Band).glb" become
// character "Airi", variant "Band". If an image with the same name exists (Airi.png, or icons/Airi.png),
// it is used as the icon. Only use this on files you have the right to publish.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const base = flag('--base') ?? '/models/';
const out = flag('--out');
const dir = resolve(args[0] ?? 'public/models');

if (!/^(https:\/\/|\/)/.test(base)) { console.error('--base must start with "/" or "https://"'); process.exit(1); }

const MODEL_EXT = new Set(['.glb', '.vrm']);
const IMAGE_EXT = ['.png', '.webp', '.jpg', '.jpeg'];

function walk(d) {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
}

const files = walk(dir);
const images = new Map(); // lowercase base name -> relative path
for (const f of files) {
  if (IMAGE_EXT.includes(extname(f).toLowerCase())) images.set(basename(f, extname(f)).toLowerCase(), relative(dir, f).split('\\').join('/'));
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const used = new Set();
const models = [];
for (const f of files.filter((f) => MODEL_EXT.has(extname(f).toLowerCase())).sort()) {
  const rel = relative(dir, f).split('\\').join('/');
  const name = basename(f, extname(f));
  let id = slug(name) || 'model';
  for (let n = 2; used.has(id); n++) id = `${slug(name)}-${n}`;
  used.add(id);
  const m = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(name);
  const entry = { id, name, file: rel, size: statSync(f).size, sha: createHash('sha256').update(readFileSync(f)).digest('hex') };
  if (m) { entry.character = m[1]; entry.variant = m[2]; } else entry.character = name;
  const icon = images.get(name.toLowerCase()) ?? images.get((m?.[1] ?? '').toLowerCase());
  if (icon) entry.icon = icon;
  models.push(entry);
}

const target = out ? resolve(out) : join(dir, 'catalog.json');
writeFileSync(target, JSON.stringify({ base, models }, null, 2) + '\n');
console.log(`Wrote ${models.length} model(s) to ${target}`);
