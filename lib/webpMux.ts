/**
 * Minimal animated-WebP muxer. Browsers can encode single-frame WebP (canvas.toBlob) but not animated WebP,
 * so we encode each frame as a normal WebP, then pack their image data into one animated file
 * (RIFF "WEBP" container with VP8X + ANIM + one ANMF chunk per frame).
 */
export interface WebPFrame {
  data: Uint8Array; // a complete single-frame .webp file
  durationMs: number;
}

const enc = new TextEncoder();
const u24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

function tag(s: string): number[] {
  return Array.from(enc.encode(s));
}

function chunk(fourcc: string, payload: Uint8Array | number[]): Uint8Array {
  const body = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const pad = body.length & 1;
  const out = new Uint8Array(8 + body.length + pad);
  out.set(tag(fourcc), 0);
  out.set(u32(body.length), 4);
  out.set(body, 8);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Pull the image-data chunks (ALPH / VP8 / VP8L) out of a single-frame WebP file. */
function imageChunks(file: Uint8Array): Uint8Array[] {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const fourcc = (o: number) => String.fromCharCode(file[o], file[o + 1], file[o + 2], file[o + 3]);
  if (fourcc(0) !== 'RIFF' || fourcc(8) !== 'WEBP') throw new Error('Not a WebP file');
  const keep: Uint8Array[] = [];
  let o = 12;
  while (o + 8 <= file.length) {
    const id = fourcc(o);
    const size = dv.getUint32(o + 4, true);
    const end = o + 8 + size + (size & 1);
    if (id === 'ALPH' || id === 'VP8 ' || id === 'VP8L') keep.push(file.slice(o, Math.min(end, file.length)));
    o = end;
  }
  if (!keep.length) throw new Error('WebP frame has no image data');
  return keep;
}

export function muxAnimatedWebP(frames: WebPFrame[], width: number, height: number, loopCount = 0): Uint8Array {
  if (!frames.length) throw new Error('No frames to mux');

  // Canvas header: animation + alpha flags.
  const vp8x = chunk('VP8X', [0x12, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]);
  // Animation header: transparent background, loop count (0 = forever).
  const anim = chunk('ANIM', [0, 0, 0, 0, loopCount & 255, (loopCount >> 8) & 255]);

  const anmf = frames.map((f) => {
    const data = concat(imageChunks(f.data));
    // x, y, width-1, height-1, duration, flags (bit 1 = do not blend: each frame fully replaces the last)
    const header = [0, 0, 0, 0, 0, 0, ...u24(width - 1), ...u24(height - 1), ...u24(Math.max(1, Math.round(f.durationMs))), 0b10];
    return chunk('ANMF', concat([Uint8Array.from(header), data]));
  });

  const payload = concat([Uint8Array.from(tag('WEBP')), vp8x, anim, ...anmf]);
  return concat([Uint8Array.from(tag('RIFF')), Uint8Array.from(u32(payload.length)), payload]);
}
