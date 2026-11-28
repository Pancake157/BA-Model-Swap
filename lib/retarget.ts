import * as THREE from 'three';

/**
 * Rest-pose-relative retargeting between two humanoid rigs.
 *
 * For every bone we measure how far the source bone rotated away from its own rest pose (in world space),
 * express that rotation in the target's facing direction, and apply it on top of the target's rest pose.
 * This works even when the two rigs use different local bone axes, different facing directions
 * or different scales/units, as long as both are authored in a similar rest pose (e.g. a T-pose).
 *
 * Bones are paired by exact name first (rigs that share a skeleton), then by a standard humanoid name
 * (so "mixamorig:LeftUpLeg", "Bip001 L Thigh" and VRM's "J_Bip_L_UpperLeg" all count as the same bone).
 *
 * Both roots must be at their rest pose when this is called (a fresh clone of the loaded glTF scene is).
 * The returned clips use plain "<bone>.quaternion" / "<bone>.position" tracks, so they play on the target
 * root with an ordinary AnimationMixer.
 */
export interface RetargetOptions {
  fps?: number;
}

// ---------------------------------------------------------------------------------------------
// Humanoid bone naming
// ---------------------------------------------------------------------------------------------

const NOISE = new Set(['j', 'bip', 'bip001', 'bip01', 'c', 'armature', 'def', 'deform', 'jnt', 'joint', 'bone']);

const STEMS: Record<string, string> = {
  hips: 'Hips', pelvis: 'Hips', hip: 'Hips',
  spine: 'Spine', spine0: 'Spine', spine1: 'Spine1', chest: 'Spine1', spine2: 'Spine2', upperchest: 'Spine2', chest2: 'Spine2',
  neck: 'Neck', neck1: 'Neck', head: 'Head',
  shoulder: 'Shoulder', clavicle: 'Shoulder',
  arm: 'Arm', upperarm: 'Arm', forearm: 'ForeArm', lowerarm: 'ForeArm', hand: 'Hand',
  upleg: 'UpLeg', upperleg: 'UpLeg', thigh: 'UpLeg',
  leg: 'Leg', lowerleg: 'Leg', calf: 'Leg', shin: 'Leg',
  foot: 'Foot', toebase: 'ToeBase', toes: 'ToeBase', toe: 'ToeBase', toe0: 'ToeBase',
};

const FINGER = /^(?:hand)?(thumb|index|middle|ring|pinky|little)([1-4])$/;

/** Standard humanoid name for a bone ("LeftUpLeg", "Spine1", "RightHandThumb2", …), or null if not recognised. */
export function humanoidName(boneName: string): string | null {
  const tokens = boneName
    .toLowerCase()
    .replace(/^mixamorig:?/, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let side: 'Left' | 'Right' | '' = '';
  const rest: string[] = [];
  for (const t of tokens) {
    if (t === 'left' || t === 'l') side = 'Left';
    else if (t === 'right' || t === 'r') side = 'Right';
    else if (!NOISE.has(t)) rest.push(t);
  }
  let base = rest.join('');
  if (!side) {
    const m = base.match(/^(left|right)(.+)$/); // e.g. "lefthand" (side glued to the name)
    if (m) {
      side = m[1] === 'left' ? 'Left' : 'Right';
      base = m[2];
    }
  }
  if (!base) return null;
  const finger = base.match(FINGER);
  if (finger) {
    const name = finger[1] === 'little' ? 'Pinky' : finger[1][0].toUpperCase() + finger[1].slice(1);
    return `${side}Hand${name}${finger[2]}`;
  }
  const stem = STEMS[base];
  return stem ? side + stem : null;
}

function bonesOf(root: THREE.Object3D): THREE.Bone[] {
  const out: THREE.Bone[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) out.push(o as THREE.Bone);
  });
  return out; // traversal is parent-first
}

/** Map of standard humanoid name -> bone, for one rig. */
export function humanoidMap(root: THREE.Object3D): Map<string, THREE.Bone> {
  const map = new Map<string, THREE.Bone>();
  for (const b of bonesOf(root)) {
    const n = humanoidName(b.name);
    if (n && !map.has(n)) map.set(n, b);
  }
  return map;
}

export interface BoneMatch {
  pairs: Map<THREE.Bone, THREE.Bone>; // target bone -> source bone
  matched: number;
  targetBones: number;
  hasHips: boolean;
}

/** Pair the bones of two rigs: identical names first, then matching humanoid names. */
export function matchBones(targetRoot: THREE.Object3D, sourceRoot: THREE.Object3D): BoneMatch {
  const tBones = bonesOf(targetRoot);
  const sByName = new Map(bonesOf(sourceRoot).map((b) => [b.name, b]));
  const sCanon = humanoidMap(sourceRoot);
  const pairs = new Map<THREE.Bone, THREE.Bone>();
  const used = new Set<THREE.Bone>();
  const take = (t: THREE.Bone, s: THREE.Bone | undefined) => {
    if (s && !used.has(s)) {
      pairs.set(t, s);
      used.add(s);
    }
  };
  for (const t of tBones) take(t, sByName.get(t.name));
  for (const t of tBones) {
    if (pairs.has(t)) continue;
    const n = humanoidName(t.name);
    if (n) take(t, sCanon.get(n));
  }
  const tHips = humanoidMap(targetRoot).get('Hips');
  return { pairs, matched: pairs.size, targetBones: tBones.length, hasHips: !!tHips && pairs.has(tHips) };
}

// ---------------------------------------------------------------------------------------------
// Retargeting
// ---------------------------------------------------------------------------------------------

const Y_AXIS = new THREE.Vector3(0, 1, 0);

function worldQuat(o: THREE.Object3D): THREE.Quaternion {
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const q = new THREE.Quaternion();
  o.matrixWorld.decompose(p, q, s);
  return q;
}

function worldPos(o: THREE.Object3D): THREE.Vector3 {
  return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
}

/** Horizontal vector from the left leg to the right leg, in world space. */
function lateral(left: THREE.Bone, right: THREE.Bone): THREE.Vector3 {
  const v = worldPos(right).sub(worldPos(left));
  v.y = 0;
  return v.normalize();
}

/** Rotation about +Y that turns the horizontal direction `from` into `to`. */
function yawBetween(from: THREE.Vector3, to: THREE.Vector3): THREE.Quaternion {
  let angle = Math.atan2(from.z * to.x - from.x * to.z, from.x * to.x + from.z * to.z);
  let q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, angle);
  // Pick the sign convention that actually maps `from` onto `to`.
  if (from.clone().applyQuaternion(q).distanceTo(to) > 1e-3) {
    angle = -angle;
    q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, angle);
  }
  return q;
}

export function retargetClips(
  targetRoot: THREE.Object3D,
  sourceRoot: THREE.Object3D,
  clips: THREE.AnimationClip[],
  opts: RetargetOptions = {},
): THREE.AnimationClip[] {
  const fps = opts.fps ?? 30;

  targetRoot.updateMatrixWorld(true);
  sourceRoot.updateMatrixWorld(true);

  const tBones = bonesOf(targetRoot);
  const match = matchBones(targetRoot, sourceRoot);
  const { pairs } = match;
  if (!match.hasHips) {
    throw new Error("Couldn't find matching hip bones, so these two skeletons can't be matched. Both need a humanoid skeleton.");
  }

  const tCanon = humanoidMap(targetRoot);
  const tHips = tCanon.get('Hips')!;
  const sHips = pairs.get(tHips)!;

  // ---- Rest pose data (captured before anything is animated) ----
  const tRestLocal = new Map(tBones.map((b) => [b, b.quaternion.clone()]));
  const tRestWorld = new Map(tBones.map((b) => [b, worldQuat(b)]));
  const sRestWorldInv = new Map<THREE.Bone, THREE.Quaternion>();
  for (const s of pairs.values()) sRestWorldInv.set(s, worldQuat(s).invert());
  // For bones whose parent is not a bone (the root of the skeleton), the parent never animates.
  const tStaticParentQ = new Map<THREE.Bone, THREE.Quaternion>();
  for (const b of tBones) {
    if (!(b.parent as THREE.Bone | null)?.isBone) tStaticParentQ.set(b, b.parent ? worldQuat(b.parent) : new THREE.Quaternion());
  }

  // Facing difference between the two rigs (rotation about the vertical axis).
  const tl = tCanon.get('LeftUpLeg'), tr = tCanon.get('RightUpLeg');
  const sl = tl && pairs.get(tl), sr = tr && pairs.get(tr);
  const C = tl && tr && sl && sr ? yawBetween(lateral(sl, sr), lateral(tl, tr)) : new THREE.Quaternion();
  const Cinv = C.clone().invert();

  // Hip translation: source movement, turned to the target's facing and scaled by relative hip height.
  const tHipsRestPos = worldPos(tHips);
  const sHipsRestPos = worldPos(sHips);
  const hipScale = tHipsRestPos.y / (sHipsRestPos.y || 1);
  const parentInv = tHips.parent ? tHips.parent.matrixWorld.clone().invert() : new THREE.Matrix4();

  const mixer = new THREE.AnimationMixer(sourceRoot);
  const result: THREE.AnimationClip[] = [];

  for (const clip of clips) {
    const frames = Math.max(2, Math.ceil(clip.duration * fps) + 1);
    const times = new Float32Array(frames);
    const quatValues = new Map<THREE.Bone, Float32Array>();
    for (const b of tBones) if (pairs.has(b)) quatValues.set(b, new Float32Array(frames * 4));
    const hipPos = new Float32Array(frames * 3);

    const action = mixer.clipAction(clip);
    action.play();

    const prev = new Map<THREE.Bone, THREE.Quaternion>();
    for (let k = 0; k < frames; k++) {
      const t = (k / (frames - 1)) * clip.duration;
      times[k] = t;
      mixer.setTime(t);
      sourceRoot.updateMatrixWorld(true);

      const worldQ = new Map<THREE.Bone, THREE.Quaternion>();
      for (const b of tBones) {
        const parentQ = (b.parent as THREE.Bone | null)?.isBone
          ? worldQ.get(b.parent as THREE.Bone)!
          : tStaticParentQ.get(b)!;
        const s = pairs.get(b);
        let rw: THREE.Quaternion;
        if (s) {
          const delta = worldQuat(s).multiply(sRestWorldInv.get(s)!); // world-space rotation since rest
          rw = C.clone().multiply(delta).multiply(Cinv).multiply(tRestWorld.get(b)!);
        } else {
          rw = parentQ.clone().multiply(tRestLocal.get(b)!);
        }
        worldQ.set(b, rw);

        const out = quatValues.get(b);
        if (out) {
          const local = parentQ.clone().invert().multiply(rw);
          const p = prev.get(b);
          if (p && p.dot(local) < 0) local.set(-local.x, -local.y, -local.z, -local.w); // keep sign continuous
          prev.set(b, local);
          local.toArray(out, k * 4);
        }
      }

      const move = worldPos(sHips).sub(sHipsRestPos).applyQuaternion(C).multiplyScalar(hipScale);
      tHipsRestPos.clone().add(move).applyMatrix4(parentInv).toArray(hipPos, k * 3);
    }

    action.stop();
    mixer.uncacheClip(clip);

    const tracks: THREE.KeyframeTrack[] = [];
    for (const [b, values] of quatValues) tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, values));
    tracks.push(new THREE.VectorKeyframeTrack(`${tHips.name}.position`, times, hipPos));
    result.push(new THREE.AnimationClip(clip.name, clip.duration, tracks));
  }

  mixer.uncacheRoot(sourceRoot);
  return result;
}
