// Model library: catalog parsing, safe URL handling, and cached + checksum-verified downloads.

export type LibraryEntry = {
  id: string;
  label: string;
  url: string;
  icon?: string;
  character?: string;
  variant?: string;
  tags?: string[];
  sha?: string; // SHA-256 hex of the file, optional
};

// Only same-site paths and https URLs are accepted from a catalog.
const SAFE_URL = /^(https:\/\/|\/(?!\/))/;

// Joins a catalog path onto the base. Returns '' for anything suspicious (other schemes, "//host", "..").
function join(base: string, path: string) {
  if (SAFE_URL.test(path)) return path;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/') || path.startsWith('\\')) return '';
  const parts = path.split('/').map(decodeURIComponentSafe);
  if (parts.some((s) => s === '..' || s === '.' || s === '')) return '';
  return base + parts.map(encodeURIComponent).join('/');
}
function decodeURIComponentSafe(s: string) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * Accepts either the catalog format
 *   { "base": "/models/", "models": [{ "id", "name", "file" | "url", "icon", "character", "variant", "tags", "sha" }] }
 * or the older manifest format
 *   { "xbot": { "label": "Xbot", "url": "/models/Xbot.glb" } }
 * and returns validated entries. Entries with unsafe URLs are skipped.
 */
export function parseCatalog(json: unknown): LibraryEntry[] {
  const out: LibraryEntry[] = [];
  if (!json || typeof json !== 'object') return out;
  const obj = json as Record<string, unknown>;

  if (Array.isArray(obj.models)) {
    let base = typeof obj.base === 'string' ? obj.base : '/models/';
    if (!SAFE_URL.test(base)) base = '/models/';
    if (!base.endsWith('/')) base += '/';
    for (const m of obj.models as Record<string, unknown>[]) {
      if (!m || typeof m !== 'object') continue;
      const name = typeof m.name === 'string' ? m.name : typeof m.id === 'string' ? m.id : '';
      const id = typeof m.id === 'string' ? m.id : name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const path = typeof m.url === 'string' ? m.url : typeof m.file === 'string' ? m.file : '';
      if (!id || !name || !path) continue;
      const url = join(base, path);
      if (!url || !SAFE_URL.test(url)) continue;
      const icon = typeof m.icon === 'string' ? join(base, m.icon) : undefined; // '' (rejected) is dropped below
      out.push({
        id, label: name, url,
        icon: icon && SAFE_URL.test(icon) ? icon : undefined,
        character: typeof m.character === 'string' ? m.character : undefined,
        variant: typeof m.variant === 'string' ? m.variant : undefined,
        tags: Array.isArray(m.tags) ? (m.tags as unknown[]).filter((t): t is string => typeof t === 'string') : undefined,
        sha: typeof m.sha === 'string' && /^[0-9a-f]{64}$/i.test(m.sha) ? m.sha.toLowerCase() : undefined,
      });
    }
    return out;
  }

  for (const [id, v] of Object.entries(obj)) {
    const e = v as { label?: unknown; url?: unknown };
    if (e && typeof e.url === 'string' && SAFE_URL.test(e.url)) {
      out.push({ id, label: typeof e.label === 'string' ? e.label : id, url: e.url });
    }
  }
  return out;
}

/** Load /models/catalog.json, falling back to /models/manifest.json. Returns [] if neither exists. */
export async function loadCatalog(): Promise<LibraryEntry[]> {
  for (const file of ['/models/catalog.json', '/models/manifest.json']) {
    try {
      const res = await fetch(file);
      if (res.ok) {
        const entries = parseCatalog(await res.json());
        if (entries.length) return entries;
      }
    } catch { /* try the next file */ }
  }
  return [];
}

/** Does this entry match every word in the search text (name, character, variant, tags)? */
export function matchesSearch(e: LibraryEntry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [e.label, e.character, e.variant, ...(e.tags ?? [])].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

const CACHE_NAME = 'model-library-v1';

async function sha256Hex(buf: ArrayBuffer): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Download a model file, keeping a copy in the browser's cache so repeat visits are instant.
 * If a checksum is given, the file must match it or the download is rejected (and not cached).
 */
export async function fetchModel(url: string, sha?: string): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try { cache = await caches.open(CACHE_NAME); } catch { /* cache unavailable (private mode, http) */ }

  const verify = async (buf: ArrayBuffer) => {
    if (!sha) return;
    const got = await sha256Hex(buf);
    if (got && got !== sha.toLowerCase()) throw new Error('Checksum mismatch: the downloaded file is not the one the catalog expects');
  };

  const hit = cache ? await cache.match(url) : undefined;
  if (hit) {
    const buf = await hit.arrayBuffer();
    try { await verify(buf); return buf; } catch { await cache!.delete(url); /* stale: fetch again */ }
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download ${url.split('/').pop()} (${res.status})`);
  const copy = res.clone();
  const buf = await res.arrayBuffer();
  await verify(buf);
  if (cache) { try { await cache.put(url, copy); } catch { /* storage full: skip caching */ } }
  return buf;
}
