import * as THREE from 'three';

/**
 * Anime-style ("toon") look, written from scratch with standard techniques:
 *  - cel shading: lighting is quantised into a few flat bands (MeshToonMaterial + a stepped gradient map)
 *  - rim light: a soft glow along edges that face away from the camera
 *  - outline: an "inverted hull" copy of every mesh, drawn back-face-only and pushed outward on screen
 * Original textures and colours are kept. Works with skinned (animated) meshes.
 */
export interface ToonSettings {
  enabled: boolean;
  bands: number; // 2..5 light steps
  rim: number; // 0 = off
  outline: number; // outline width in screen units, 0 = off (about 0.002–0.01 looks good)
  outlineColor: string;
}

export const DEFAULT_TOON: ToonSettings = {
  enabled: true,
  bands: 3,
  rim: 0.35,
  outline: 0.004,
  outlineColor: '#1a1020',
};

const gradientCache = new Map<number, THREE.DataTexture>();
function gradientFor(bands: number): THREE.DataTexture {
  const n = Math.min(5, Math.max(2, Math.round(bands)));
  let tex = gradientCache.get(n);
  if (!tex) {
    const data = new Uint8Array(n);
    for (let i = 0; i < n; i++) data[i] = Math.round(255 * (0.42 + 0.58 * (i / (n - 1)))); // darkest band is never fully black
    tex = new THREE.DataTexture(data, n, 1, THREE.RedFormat, THREE.UnsignedByteType);
    tex.minFilter = tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    gradientCache.set(n, tex);
  }
  return tex;
}

interface Entry {
  mesh: THREE.Mesh;
  original: THREE.Material | THREE.Material[];
  toon: THREE.Material | THREE.Material[];
  outline: THREE.Mesh;
}

export class Toon {
  private entries: Entry[] = [];
  private rimUniform = { value: 0.35 };
  private outlineUniform = { value: 0.004 };
  private outlineMaterial: THREE.MeshBasicMaterial;
  private toonMaterials: THREE.MeshToonMaterial[] = [];

  constructor(root: THREE.Object3D) {
    this.outlineMaterial = this.makeOutlineMaterial();

    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !(o as THREE.Mesh).userData.isToonOutline) meshes.push(o as THREE.Mesh);
    });

    const cache = new Map<THREE.Material, THREE.MeshToonMaterial>();
    const toToon = (m: THREE.Material): THREE.MeshToonMaterial => {
      let t = cache.get(m);
      if (!t) {
        t = this.makeToonMaterial(m as THREE.MeshStandardMaterial);
        cache.set(m, t);
        this.toonMaterials.push(t);
      }
      return t;
    };

    for (const mesh of meshes) {
      const original = mesh.material;
      const toon = Array.isArray(original) ? original.map(toToon) : toToon(original);

      let outline: THREE.Mesh;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = mesh as THREE.SkinnedMesh;
        const skinned = new THREE.SkinnedMesh(mesh.geometry, this.outlineMaterial);
        skinned.bind(sm.skeleton, sm.bindMatrix);
        outline = skinned;
      } else {
        outline = new THREE.Mesh(mesh.geometry, this.outlineMaterial);
      }
      outline.position.copy(mesh.position);
      outline.quaternion.copy(mesh.quaternion);
      outline.scale.copy(mesh.scale);
      outline.frustumCulled = false;
      outline.userData.isToonOutline = true;
      outline.visible = false;
      mesh.parent?.add(outline);

      this.entries.push({ mesh, original, toon, outline });
    }
  }

  private makeToonMaterial(src: THREE.MeshStandardMaterial): THREE.MeshToonMaterial {
    const m = new THREE.MeshToonMaterial({
      color: src.color ? src.color.clone() : new THREE.Color(0xffffff),
      map: src.map ?? null,
      alphaMap: src.alphaMap ?? null,
      emissive: src.emissive ? src.emissive.clone() : new THREE.Color(0x000000),
      emissiveMap: src.emissiveMap ?? null,
      transparent: src.transparent,
      opacity: src.opacity,
      alphaTest: src.alphaTest,
      side: src.side,
      gradientMap: gradientFor(3),
    });
    const rim = this.rimUniform;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uRim = rim;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uRim;')
        .replace(
          '#include <opaque_fragment>',
          `
          float rimAmount = pow(1.0 - saturate(dot(normalize(vViewPosition), normal)), 3.0);
          outgoingLight += vec3(1.0, 0.95, 0.9) * smoothstep(0.55, 1.0, rimAmount) * uRim;
          #include <opaque_fragment>`,
        );
    };
    m.customProgramCacheKey = () => 'toon-rim';
    return m;
  }

  private makeOutlineMaterial(): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide });
    const width = this.outlineUniform;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uWidth = width;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uWidth;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          {
            // Push each vertex outward along its (skinned) normal by a constant amount on screen.
            vec3 vn = normalize(normalMatrix * objectNormal);
            vec2 dir = (projectionMatrix * vec4(vn, 0.0)).xy;
            if (length(dir) > 1e-5) gl_Position.xy += normalize(dir) * uWidth * gl_Position.w;
          }`,
        );
    };
    m.customProgramCacheKey = () => 'toon-outline';
    return m;
  }

  /** Apply settings; call whenever a slider changes. */
  apply(s: ToonSettings) {
    this.rimUniform.value = s.rim;
    this.outlineUniform.value = s.outline;
    (this.outlineMaterial.color as THREE.Color).set(s.outlineColor);
    const grad = gradientFor(s.bands);
    for (const t of this.toonMaterials) t.gradientMap = grad;

    for (const e of this.entries) {
      e.mesh.material = s.enabled ? e.toon : e.original;
      e.outline.visible = s.enabled && s.outline > 0;
    }
  }

  /** Put the original materials back and remove the outline meshes. */
  dispose() {
    for (const e of this.entries) {
      e.mesh.material = e.original;
      e.outline.removeFromParent();
    }
    for (const t of this.toonMaterials) t.dispose();
    this.outlineMaterial.dispose();
    this.entries = [];
    this.toonMaterials = [];
  }
}
