/**
 * The second library of clips Emma's moves are taken from: Quaternius's
 * Universal Animation Library 2 (CC0), cut down to the few clips used here
 * (public/animations/ual2.glb, made by monet's scripts/extract-animations.mjs
 * from the pack's UAL2_Standard.glb). Its rig is Unreal's mannequin's.
 */
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;

/** monet's joint names → this library's bones. */
export const UAL2_BONES: Record<string, string> = {
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => FINGERS.flatMap((f) => ([1, 2, 3] as const).map((k) => [`${f}${k}${s}`, `${f}_0${k}_${s.toLowerCase()}`])))),
  hips: 'pelvis', spine: 'spine_01', chest: 'spine_03', neck: 'neck_01', head: 'Head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => {
    const x = s.toLowerCase();
    return [
      [`shoulder${s}`, `clavicle_${x}`], [`upperArm${s}`, `upperarm_${x}`], [`lowerArm${s}`, `lowerarm_${x}`], [`hand${s}`, `hand_${x}`],
      [`upperLeg${s}`, `thigh_${x}`], [`lowerLeg${s}`, `calf_${x}`], [`foot${s}`, `foot_${x}`], [`toe${s}`, `ball_${x}`],
    ];
  })),
};
