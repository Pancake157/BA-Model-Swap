'use client';

import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { retargetClips, matchBones, humanoidMap } from '@/lib/retarget';
import { Toon, DEFAULT_TOON, type ToonSettings } from '@/lib/toon';
import { exportAnimation, type ExportFormat } from '@/lib/exporter';
import { loadCatalog, fetchModel, type LibraryEntry } from '@/lib/library';
import { Library } from '@/components/Library';

// ---- Model registry ----
// Starts empty. Models listed in public/models/catalog.json (or manifest.json) are added on load,
// and models the user drops in are added at runtime.
type ModelEntry = { label: string; url: string; sha?: string; icon?: string; character?: string; variant?: string; tags?: string[] };
const MODELS: Record<string, ModelEntry> = {};
const MAX_LOCAL_BYTES = 300 * 1024 * 1024;
let localCount = 0;

const loader = new GLTFLoader();
const cache = new Map<string, Promise<GLTF>>();
const loadGLB = (key: string) => {
  if (!cache.has(key)) {
    const entry = MODELS[key];
    // Files from the user's computer are read directly; catalog files are downloaded once, cached and checksum-verified.
    const p = entry.url.startsWith('blob:')
      ? loader.loadAsync(entry.url)
      : fetchModel(entry.url, entry.sha).then((buf) => loader.parseAsync(buf, ''));
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return cache.get(key)!;
};

// Some rigs are authored facing +Z and others -Z. Turn the model around so it always faces the camera (+Z).
function faceCamera(obj: THREE.Object3D) {
  obj.updateMatrixWorld(true);
  const map = humanoidMap(obj);
  const left = map.get('LeftUpLeg'), right = map.get('RightUpLeg');
  if (!left || !right) return;
  const lateral = new THREE.Vector3().setFromMatrixPosition(right.matrixWorld)
    .sub(new THREE.Vector3().setFromMatrixPosition(left.matrixWorld));
  // A model facing +Z has its right leg on the -X side.
  if (lateral.x > 0) {
    obj.rotation.y += Math.PI;
    obj.updateMatrixWorld(true);
  }
}

// Point the camera at an object and back off far enough to fit it, whatever its scale.
function frameObject(obj: THREE.Object3D, camera: THREE.PerspectiveCamera, controls: OrbitControls) {
  obj.updateWorldMatrix(true, true);
  // Box3.setFromObject mis-measures skinned meshes (it ignores the skeleton's scale), so measure the bones instead.
  const box = new THREE.Box3();
  obj.traverse((o) => {
    if ((o as THREE.Bone).isBone) box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld));
  });
  if (box.isEmpty()) box.setFromObject(obj);
  if (box.isEmpty()) return;
  // Bones are joint centres, so pad the box to cover the head, hands and feet.
  box.expandByVector(box.getSize(new THREE.Vector3()).multiplyScalar(0.12));
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = Math.max(size.y, size.x, size.z);
  const dist = (height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.4;
  camera.near = dist / 100;
  camera.far = dist * 100;
  camera.updateProjectionMatrix();
  camera.position.set(center.x, center.y + size.y * 0.1, center.z + dist);
  controls.target.copy(center);
  controls.update();
}

// A collapsible group of controls for the side panel.
function Section({ title, open = false, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open} style={{ borderTop: '1px solid #343b50', paddingTop: 10 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14, marginBottom: 10, userSelect: 'none' }}>{title}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>{children}</div>
    </details>
  );
}

export default function Viewer() {
  const hostRef = useRef<HTMLDivElement>(null);
  const three = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    mixer: THREE.AnimationMixer | null;
    action: THREE.AnimationAction | null;
    current: THREE.Object3D | null;
    clips: THREE.AnimationClip[];
  } | null>(null);
  const initialAnim = useRef<string | null>(null);

  const [ready, setReady] = useState(false);
  const [model, setModel] = useState('');
  const [motion, setMotion] = useState('');
  const [, setRegistryVersion] = useState(0); // bump to re-render dropdowns after adding a local model
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const keys = Object.keys(MODELS);
  const [animNames, setAnimNames] = useState<string[]>([]);
  const [anim, setAnim] = useState('');
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const [bg, setBg] = useState('#1b1f2a');
  const [status, setStatus] = useState('Loading…');
  const [toonSettings, setToonSettings] = useState<ToonSettings>(DEFAULT_TOON);
  const toonRef = useRef<Toon | null>(null);
  const toonSettingsRef = useRef(toonSettings);
  toonSettingsRef.current = toonSettings;
  const setToon = (patch: Partial<ToonSettings>) => setToonSettings((s) => ({ ...s, ...patch }));

  // Export (PNG / GIF / animated WebP)
  const exportingRef = useRef(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png');
  const [exportScale, setExportScale] = useState(1);
  const [exportFps, setExportFps] = useState(24);
  const [exportTransparent, setExportTransparent] = useState(true);
  const [exportMsg, setExportMsg] = useState('');
  const [exporting, setExporting] = useState(false);

  // Playback controls (pause, scrub, frame step)
  const pausedRef = useRef(false);
  const syncRef = useRef<() => void>(() => {});
  const scrubbingRef = useRef(false);
  const scrubRef = useRef<HTMLInputElement>(null);
  const timeLabelRef = useRef<HTMLSpanElement>(null);
  const [paused, setPausedState] = useState(false);
  const [duration, setDuration] = useState(1);
  const FRAME = 1 / 30; // one step of the frame buttons / arrow keys

  const setPaused = (p: boolean) => {
    pausedRef.current = p;
    setPausedState(p);
  };
  const syncScrubber = () => {
    const a = three.current?.action;
    if (!a || !scrubRef.current) return;
    const dur = a.getClip().duration;
    if (!scrubbingRef.current) scrubRef.current.value = String(a.time);
    if (timeLabelRef.current) timeLabelRef.current.textContent = `${a.time.toFixed(2)} / ${dur.toFixed(2)} s`;
  };
  const seek = (time: number) => {
    const t = three.current;
    if (!t?.mixer || !t.action) return;
    const dur = t.action.getClip().duration;
    t.action.stopFading();
    t.action.setEffectiveWeight(1);
    t.action.time = Math.min(Math.max(time, 0), dur);
    t.mixer.update(0); // apply the pose at that time without advancing
    syncScrubber();
  };
  const togglePause = () => setPaused(!pausedRef.current);
  const stepFrame = (dir: 1 | -1) => {
    const a = three.current?.action;
    if (!a) return;
    setPaused(true);
    const dur = a.getClip().duration;
    let next = a.time + dir * FRAME;
    if (next > dur) next -= dur; // wrap around like the loop does
    if (next < 0) next += dur;
    seek(next);
  };
  const restart = () => seek(0);
  syncRef.current = syncScrubber;
  // Keep the newest handlers reachable from the (once-registered) keyboard listener.
  const keyActions = useRef({ togglePause, stepFrame, restart });
  keyActions.current = { togglePause, stepFrame, restart };

  const doExport = async () => {
    const t = three.current;
    const clip = t?.clips.find((c) => c.name === anim);
    if (!t || !clip || exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const blob = await exportAnimation({
        format: exportFormat,
        renderer: t.renderer,
        scene: t.scene,
        camera: t.camera,
        mixer: t.mixer,
        action: t.action,
        clipDuration: clip.duration,
        speed,
        fps: exportFps,
        scale: exportScale,
        transparent: exportTransparent,
        onProgress: setExportMsg,
      });
      const ext = exportFormat === 'png' ? 'png' : exportFormat;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const nice = (k: string) => (MODELS[k]?.label ?? k).replace(/ \(local\)$/, '');
      const parts = model === motion ? [nice(model), anim] : [nice(model), 'with', nice(motion), anim];
      a.download = `${parts.join('_')}.${ext}`.replace(/[^\w.-]+/g, '_');
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setExportMsg(`Saved ${a.download} (${(blob.size / 1024).toFixed(0)} KB)`);
    } catch (e) {
      setExportMsg('Export failed: ' + (e as Error).message);
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  };

  // Load model files from the user's computer. They never leave the browser.
  const addFiles = (files: FileList | File[]) => {
    let last: string | null = null, hasAnims = false;
    const bad: string[] = [];
    const list = Array.from(files);
    for (const f of list) {
      if (!/\.(glb|vrm)$/i.test(f.name)) { bad.push(f.name); continue; }
      if (f.size > MAX_LOCAL_BYTES) { bad.push(f.name + ' (too large)'); continue; }
      const key = `local${++localCount}`;
      MODELS[key] = { label: f.name.replace(/\.(glb|vrm)$/i, '') + ' (local)', url: URL.createObjectURL(f) };
      last = key;
    }
    setRegistryVersion((v) => v + 1);
    if (!last) { setStatus(bad.length ? `Can't load: ${bad.join(', ')} — use .glb or .vrm files` : 'No files'); return; }
    const key = last;
    loadGLB(key).then((g) => {
      hasAnims = g.animations.length > 0;
      setModel(key);
      setMotion((prev) => (hasAnims || !MODELS[prev] ? key : prev));
    }).catch((e) => setStatus('Failed to load: ' + (e as Error).message));
  };

  // Read initial state from the URL (client only).
  useEffect(() => {
    (async () => {
      try {
        for (const e of await loadCatalog()) {
          MODELS[e.id] = { label: e.label, url: e.url, sha: e.sha, icon: e.icon, character: e.character, variant: e.variant, tags: e.tags };
        }
      } catch { /* no catalog: start empty */ }
      setRegistryVersion((v) => v + 1);
      const q = new URLSearchParams(location.search);
      const m = q.get('model');
      const mo = q.get('motion');
      const first = Object.keys(MODELS)[0] ?? '';
      const mm = m && MODELS[m] ? m : first;
      setModel(mm);
      setMotion(mo && MODELS[mo] ? mo : mm);
      initialAnim.current = q.get('animation');
      setReady(true);
    })();
  }, []);

  // One-time scene setup.
  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#1b1f2a');
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(0, 1.2, 4);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.9, 0);
    controls.update();

    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(3, 5, 4);
    scene.add(sun);

    three.current = { renderer, scene, camera, controls, mixer: null, action: null, current: null, clips: [] };

    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      const dt = clock.getDelta();
      if (exportingRef.current) return; // the exporter is driving the renderer
      if (!pausedRef.current) three.current?.mixer?.update(dt);
      syncRef.current();
      controls.update();
      renderer.render(scene, camera);
    });

    return () => {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      three.current = null;
    };
  }, []);

  // (Re)build the character whenever model or motion source changes.
  useEffect(() => {
    if (!ready) return;
    if (!model || !motion) { setStatus('No models yet. Click "Add model file…" or drag a .glb / .vrm file onto the page.'); return; }
    let cancelled = false;
    setStatus('Loading…');
    (async () => {
      try {
        const [modelGltf, motionGltf] = await Promise.all([loadGLB(model), loadGLB(motion)]);
        const t = three.current;
        if (cancelled || !t) return;
        let matchNote = '';

        toonRef.current?.dispose();
        if (t.current) t.scene.remove(t.current);
        const obj = cloneSkinned(modelGltf.scene);
        t.current = obj;
        t.scene.add(obj);
        faceCamera(obj);
        toonRef.current = new Toon(obj);
        toonRef.current.apply(toonSettingsRef.current);
        frameObject(obj, t.camera, t.controls);
        t.action = null;
        t.mixer = new THREE.AnimationMixer(obj);
        if (model === motion) {
          t.clips = modelGltf.animations;
        } else {
          // Retarget the motion rig's clips onto this model (see lib/retarget.ts).
          // Use a fresh clone of the motion rig: it gets posed while the clips are sampled.
          const src = cloneSkinned(motionGltf.scene);
          t.clips = retargetClips(obj, src, motionGltf.animations);
          const m = matchBones(obj, src);
          matchNote = ` · matched ${m.matched}/${m.targetBones} bones` + (m.matched < m.targetBones * 0.5 ? ' (low: rig naming differs)' : '');
        }

        const names = t.clips.map((c) => c.name);
        setAnimNames(names);
        setAnim((prev) => {
          const want = initialAnim.current ?? prev;
          initialAnim.current = null;
          return names.includes(want) ? want : names[0] ?? '';
        });
        setStatus(`${names.length} animation(s) from ${MODELS[motion].label}${matchNote}`);
      } catch (e) {
        setStatus('Failed to load: ' + (e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, model, motion]);

  // Play the selected clip (re-run on loop toggle or when the clip list changes).
  useEffect(() => {
    const t = three.current;
    if (!t?.mixer || !anim) return;
    const clip = t.clips.find((c) => c.name === anim);
    if (!clip) return;
    const a = t.mixer.clipAction(clip);
    a.reset().setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    a.clampWhenFinished = true;
    if (pausedRef.current) {
      // While paused, switch instantly (a cross-fade would never progress) and show the first pose.
      if (t.action && t.action !== a) t.action.stop();
      a.play();
      a.setEffectiveWeight(1);
      t.action = a;
      t.mixer.update(0);
    } else {
      t.action?.fadeOut(0.2);
      a.fadeIn(0.2).play();
      t.action = a;
    }
    setDuration(clip.duration);
    syncScrubber();
  }, [anim, loop, animNames]);

  // Keyboard shortcuts: Space = play/pause, ←/→ = step a frame, Home = restart.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
      const k = keyActions.current;
      if (e.code === 'Space') { e.preventDefault(); k.togglePause(); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); k.stepFrame(-1); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); k.stepFrame(1); }
      else if (e.code === 'Home') { e.preventDefault(); k.restart(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (three.current?.mixer) three.current.mixer.timeScale = speed;
  }, [speed, animNames]);

  useEffect(() => {
    (three.current?.scene.background as THREE.Color | undefined)?.set(bg);
  }, [bg]);

  // Toon look: re-apply whenever a toon control changes, and clean up on unmount.
  useEffect(() => {
    toonRef.current?.apply(toonSettings);
  }, [toonSettings]);
  useEffect(() => () => { toonRef.current?.dispose(); toonRef.current = null; }, []);

  // Shareable URL state.
  useEffect(() => {
    if (!ready || !anim) return;
    // Models loaded from the user's computer only exist in this browser, so they can't go in a shareable link.
    if (model.startsWith('local') || motion.startsWith('local')) { history.replaceState(null, '', location.pathname); return; }
    const p = new URLSearchParams({ model, motion, animation: anim });
    history.replaceState(null, '', '?' + p.toString());
  }, [ready, model, motion, anim]);

  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#9aa4b8' };
  const select: React.CSSProperties = { padding: 6, background: '#1b1f2a', color: 'inherit', border: '1px solid #3a4157', borderRadius: 6 };

  return (
    <div
      style={{ display: 'flex', height: '100%', position: 'relative' }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}
    >
      {dragging && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(20,24,36,0.8)', border: '3px dashed #6c8cff', color: '#dfe6ff', fontSize: 20, pointerEvents: 'none' }}>
          Drop .glb / .vrm model files to load them
        </div>
      )}
      <div style={{ width: 260, padding: 16, boxSizing: 'border-box', background: '#232838', display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto' }}>
        <h3 style={{ margin: 0 }}>Motion Swap Viewer</h3>
        <input ref={fileInput} type="file" accept=".glb,.vrm" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
        <button style={{ ...select, cursor: 'pointer' }} onClick={() => fileInput.current?.click()}>Add model file… (or drag &amp; drop)</button>
        <Section title="Library" open>
          <Library
            entries={Object.entries(MODELS).map(([id, m]): LibraryEntry => ({ id, label: m.label, url: m.url, icon: m.icon, character: m.character, variant: m.variant, tags: m.tags }))}
            model={model}
            motion={motion}
            onPick={(id, target) => {
              // Until both slots are filled, a pick fills the empty one too so the viewer can start.
              if (target !== 'motion' || !MODELS[model]) setModel(id);
              if (target !== 'model' || !MODELS[motion]) setMotion(id);
            }}
          />
        </Section>

        <Section title="Character" open>
        <label style={label}>Model
          <select style={select} value={model} onChange={(e) => setModel(e.target.value)}>
            {keys.map((k) => <option key={k} value={k}>{MODELS[k].label}</option>)}
          </select>
        </label>
        <label style={label}>Motion from
          <select style={select} value={motion} onChange={(e) => setMotion(e.target.value)}>
            {keys.map((k) => <option key={k} value={k}>{MODELS[k].label}</option>)}
          </select>
        </label>
        <label style={label}>Animation
          <select style={select} value={anim} onChange={(e) => setAnim(e.target.value)}>
            {animNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        </Section>

        <Section title="Playback &amp; scene" open>
        <label style={label}>Speed: {speed}×
          <input type="range" min={0.25} max={2} step={0.25} value={speed} onChange={(e) => setSpeed(parseFloat(e.target.value))} />
        </label>
        <label style={{ ...label, flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 13, color: 'inherit' }}>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop
        </label>
        <label style={label}>Background
          <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} />
        </label>
        </Section>

        <Section title="Toon look">
        <label style={{ ...label, flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 13, color: 'inherit' }}>
          <input type="checkbox" checked={toonSettings.enabled} onChange={(e) => setToon({ enabled: e.target.checked })} /> Toon shading
        </label>
        <label style={label}>Light steps: {toonSettings.bands}
          <input type="range" min={2} max={5} step={1} value={toonSettings.bands} disabled={!toonSettings.enabled}
            onChange={(e) => setToon({ bands: parseInt(e.target.value, 10) })} />
        </label>
        <label style={label}>Rim light: {toonSettings.rim.toFixed(2)}
          <input type="range" min={0} max={1.5} step={0.05} value={toonSettings.rim} disabled={!toonSettings.enabled}
            onChange={(e) => setToon({ rim: parseFloat(e.target.value) })} />
        </label>
        <label style={label}>Outline: {(toonSettings.outline * 1000).toFixed(0)}
          <input type="range" min={0} max={0.01} step={0.0005} value={toonSettings.outline} disabled={!toonSettings.enabled}
            onChange={(e) => setToon({ outline: parseFloat(e.target.value) })} />
        </label>
        <label style={label}>Outline color
          <input type="color" value={toonSettings.outlineColor} disabled={!toonSettings.enabled}
            onChange={(e) => setToon({ outlineColor: e.target.value })} />
        </label>
        </Section>

        <Section title="Export">
        <label style={label}>Format
          <select style={select} value={exportFormat} disabled={exporting} onChange={(e) => setExportFormat(e.target.value as ExportFormat)}>
            <option value="png">PNG (current frame)</option>
            <option value="gif">GIF (animated)</option>
            <option value="webp">WebP (animated)</option>
          </select>
        </label>
        <label style={label}>Size
          <select style={select} value={exportScale} disabled={exporting} onChange={(e) => setExportScale(parseFloat(e.target.value))}>
            <option value={0.5}>0.5× view size</option>
            <option value={1}>1× view size</option>
            <option value={2}>2× view size</option>
          </select>
        </label>
        {exportFormat !== 'png' && (
          <label style={label}>Frame rate
            <select style={select} value={exportFps} disabled={exporting} onChange={(e) => setExportFps(parseInt(e.target.value, 10))}>
              <option value={12}>12 fps</option>
              <option value={20}>20 fps</option>
              <option value={24}>24 fps</option>
              <option value={30}>30 fps</option>
            </select>
          </label>
        )}
        <label style={{ ...label, flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 13, color: 'inherit' }}>
          <input type="checkbox" checked={exportTransparent} disabled={exporting} onChange={(e) => setExportTransparent(e.target.checked)} /> Transparent background
        </label>
        <button
          onClick={doExport}
          disabled={exporting || !anim}
          style={{ padding: '8px 10px', borderRadius: 6, border: 0, background: exporting ? '#3a4157' : '#3b82f6', color: 'white', fontWeight: 600, cursor: exporting ? 'default' : 'pointer' }}
        >
          {exporting ? 'Exporting…' : 'Export'}
        </button>
        {exportMsg && <div style={{ fontSize: 12, color: '#9aa4b8' }}>{exportMsg}</div>}
        </Section>
      </div>
      <div style={{ flex: 1, position: 'relative' }}>
        <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />
        <div
          style={{
            position: 'absolute', left: 12, right: 12, bottom: 34, display: 'flex', alignItems: 'center', gap: 8,
            padding: '6px 10px', background: 'rgba(35,40,56,0.85)', borderRadius: 8, fontSize: 12,
          }}
        >
          {([
            ['⏮', 'Restart (Home)', restart],
            ['◀', 'Previous frame (←)', () => stepFrame(-1)],
            [paused ? '▶' : '⏸', paused ? 'Play (Space)' : 'Pause (Space)', togglePause],
            ['▶|', 'Next frame (→)', () => stepFrame(1)],
          ] as [string, string, () => void][]).map(([label, title, onClick]) => (
            <button key={title} title={title} aria-label={title} onClick={onClick} disabled={exporting || !anim}
              style={{ minWidth: 34, padding: '4px 8px', borderRadius: 6, border: 0, background: '#3a4157', color: 'white', cursor: 'pointer' }}>
              {label}
            </button>
          ))}
          <input
            ref={scrubRef}
            type="range"
            min={0}
            max={duration}
            step={0.001}
            defaultValue={0}
            disabled={exporting || !anim}
            aria-label="Timeline"
            style={{ flex: 1 }}
            onPointerDown={() => { scrubbingRef.current = true; setPaused(true); }}
            onPointerUp={() => { scrubbingRef.current = false; }}
            onInput={(e) => seek(parseFloat((e.target as HTMLInputElement).value))}
          />
          <span ref={timeLabelRef} style={{ minWidth: 96, textAlign: 'right', color: '#9aa4b8' }}>0.00 / 0.00 s</span>
        </div>
        <div style={{ position: 'absolute', left: 12, bottom: 10, fontSize: 12, color: '#9aa4b8' }}>{status}</div>
      </div>
    </div>
  );
}
