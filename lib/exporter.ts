import * as THREE from 'three';
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { muxAnimatedWebP, type WebPFrame } from './webpMux';

export type ExportFormat = 'png' | 'gif' | 'webp';

export interface ExportJob {
  format: ExportFormat;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  mixer: THREE.AnimationMixer | null;
  action: THREE.AnimationAction | null;
  clipDuration: number; // length of the selected animation, in seconds
  speed: number; // playback speed (0.25–2); the export plays at this speed
  fps: number;
  scale: number; // multiplier on the on-screen size
  transparent: boolean;
  onProgress: (message: string) => void;
}

const MAX_SIDE = 4096;
const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));

const canvasToBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error(`This browser could not encode ${type}`))), type, quality),
  );

/**
 * Render the current scene (or every frame of the current animation) at export size and encode it.
 * The viewer's own render loop must be paused while this runs. All renderer/scene state is restored afterwards.
 */
export async function exportAnimation(job: ExportJob): Promise<Blob> {
  const { renderer, scene, camera, mixer, action } = job;
  const el = renderer.domElement;

  // ---- remember everything we are about to change ----
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevPixelRatio = renderer.getPixelRatio();
  const prevBackground = scene.background;
  const prevAspect = camera.aspect;
  const prevClearColor = renderer.getClearColor(new THREE.Color());
  const prevClearAlpha = renderer.getClearAlpha();
  const prevTimeScale = mixer?.timeScale ?? 1;
  const prevActionTime = action?.time ?? 0;

  let w = Math.max(16, Math.round(prevSize.x * job.scale));
  let h = Math.max(16, Math.round(prevSize.y * job.scale));
  const over = Math.max(w, h) / MAX_SIDE;
  if (over > 1) {
    w = Math.round(w / over);
    h = Math.round(h / over);
  }

  try {
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (job.transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const grab = () => {
      renderer.render(scene, camera);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(el, 0, 0);
    };

    // ---- single image ----
    if (job.format === 'png') {
      job.onProgress('Rendering…');
      grab();
      return await canvasToBlob(canvas, 'image/png');
    }

    // ---- animation ----
    if (!mixer || !action) throw new Error('Nothing to export yet');
    const outSeconds = job.clipDuration / job.speed;
    const frames = Math.max(2, Math.round(outSeconds * job.fps));
    const frameMs = (outSeconds * 1000) / frames;

    mixer.timeScale = 1; // we drive time ourselves
    action.stopFading();
    action.setEffectiveWeight(1);

    const gif = job.format === 'gif' ? GIFEncoder() : null;
    const webpFrames: WebPFrame[] = [];
    // GIF only stores delays in 1/100 s, so snap to that to keep the speed right.
    const gifDelay = Math.max(20, Math.round(frameMs / 10) * 10);

    for (let k = 0; k < frames; k++) {
      mixer.setTime((k / frames) * job.clipDuration); // [0, duration): the last frame leads back into the first
      grab();

      if (gif) {
        const { data } = ctx.getImageData(0, 0, w, h);
        const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const palette = quantize(rgba, 256, { format: 'rgba4444', oneBitAlpha: true });
        const index = applyPalette(rgba, palette, 'rgba4444');
        const transparentIndex = job.transparent ? palette.findIndex((c: number[]) => c[3] === 0) : -1;
        gif.writeFrame(index, w, h, {
          palette,
          delay: gifDelay,
          repeat: 0,
          transparent: transparentIndex >= 0,
          transparentIndex: Math.max(0, transparentIndex),
          dispose: job.transparent ? 2 : -1, // clear between frames so transparent areas don't smear
        });
      } else {
        const blob = await canvasToBlob(canvas, 'image/webp', 0.92);
        if (blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP');
        webpFrames.push({ data: new Uint8Array(await blob.arrayBuffer()), durationMs: frameMs });
      }

      job.onProgress(`Frame ${k + 1} / ${frames}`);
      await nextTick(); // let the page breathe and repaint the progress text
    }

    if (gif) {
      gif.finish();
      return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
    }
    job.onProgress('Packing WebP…');
    return new Blob([muxAnimatedWebP(webpFrames, w, h) as BlobPart], { type: 'image/webp' });
  } finally {
    // ---- put everything back ----
    renderer.setPixelRatio(prevPixelRatio);
    renderer.setSize(prevSize.x, prevSize.y);
    camera.aspect = prevAspect;
    camera.updateProjectionMatrix();
    scene.background = prevBackground;
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    if (mixer) mixer.timeScale = prevTimeScale;
    if (action) action.time = prevActionTime;
  }
}
