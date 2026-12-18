import type { CharacterPropSpec, ParsedRigManifest } from '../characters/types';
import type { PetPartStateMap } from '../types/petBridge';
import type { PhysicsConfig, RenderOptions, ParamValues } from '../types/live2d';
import { resolvePartVisibilityWithRules } from './gestureStateMachine.ts';

export const stagePhysics: PhysicsConfig = {
  enabled: true, hairStiffness: 1, hairDamping: 0.72, eyeJellyIntensity: 1.08,
  clothIntensity: 1, earBounce: 1.1, bustIntensity: 1, bustSoftness: 1,
  breathEnabled: true, breathSpeed: 0.95, breathAmp: 0.85,
  autoBlink: true, blinkInterval: 3.4, ledPulse: true,
};
export const stageView: RenderOptions = {
  showMeshWireframe: false, showPivots: false, showBounds: false,
  backgroundStyle: 'transparent', zoom: 0.96, panX: 0, panY: -0.075,
};

type Patch = Record<string, boolean>;
type Range = readonly [number, number, number];
const free: Range = [0, 1, 1];

// Each hand is painted in a different rest pose. The WebGL renderer enforces
// hard pose-aware inward/outward clamps for all callers; armTravel shapes
// StageApp's ergonomic curve within those safe bounds.
export function armTravel(poseTag?: string, carrying = false): Range {
  if (poseTag === 'mic') return [0, 0.78, 0.34];
  if (poseTag === 'chopsticks') return [0, 0.72, 0.92];
  if (carrying) return poseTag === 'cheer' ? [0.08, 0.72, 0.78] : [0.05, 0.72, 0.80];
  if (poseTag === 'wave') return [0, 0.85, 0.92];
  if (poseTag === 'mini_heart' || poseTag === 'finger_heart') return [0.04, 0.75, 0.85];
  if (poseTag === 'thumbsup') return [0, 0.85, 0.88];
  if (poseTag === 'cheer') return [0, 0.82, 0.88];
  if (poseTag === 'idle') return [0, 0.75, 0.86];
  return free;
}

export function armPosition(value: number, range: Range) {
  const [rest, down, up] = range;
  return rest + Math.max(-1, Math.min(value, 1)) * (value < 0 ? down : up);
}

/** Contact shadow follows the ground, not the lifted foot. The same model fit
 * as the vertex shader keeps the shadow under the soles in a wide viewport. */
export function footShadow(rig: ParsedRigManifest, aspect: number, view = stageView) {
  if (!rig.necklessMascot) return;
  const shoes = rig.parts.filter(p => p.id.startsWith('shoe_')).map(p => p.bounds);
  if (!shoes.length) return;
  const left = Math.min(...shoes.map(b => b.x));
  const right = Math.max(...shoes.map(b => b.x + b.w));
  const bottom = Math.max(...shoes.map(b => b.y + b.h * 0.95));
  const model = rig.canvasWidth / rig.canvasHeight;
  const sx = Math.min(1, model / aspect) * view.zoom;
  const sy = Math.min(1, aspect / model) * view.zoom;
  return {
    x: 50 + 50 * view.panX + 50 * sx * ((left + right) / rig.canvasWidth - 1),
    y: 50 - 50 * view.panY + 100 * sy * (bottom / rig.canvasHeight - 0.5),
    width: 139 * sx * (right - left) / rig.canvasWidth,
    height: 15 * sy * (right - left) / rig.canvasHeight,
  };
}

/** Shared by the silent stage and the offline rehearsal. Keeps all part
 * changes atomic and facial expression swaps separate from props. */
export class StageAppearance {
  parts: PetPartStateMap = {};
  private defaults: PetPartStateMap = {};
  private hidden = new Set<string>();
  private expression?: Patch;
  private manifest?: ParsedRigManifest;
  private props: readonly CharacterPropSpec[];
  private update: (parts: PetPartStateMap) => void;
  private shadow: HTMLElement;
  private aspect = 0;
  private left: Range = free;
  private right: Range = free;
  private elevation = -1;
  private suspendedHandProps = new Set<string>();
  private trackHands = false;
  private trackEyes = false;

  constructor(props: readonly CharacterPropSpec[], shadow: HTMLElement, update: (p: PetPartStateMap) => void) {
    this.props = props;
    this.update = update;
    this.shadow = shadow;
    shadow.style.cssText = 'pointer-events:none;position:absolute;transform:translate(-50%,-50%);' +
      'background:radial-gradient(ellipse 19% 31% at 28% 49%,#20150853,transparent),' +
      'radial-gradient(ellipse 19% 31% at 72% 49%,#20150853,transparent),' +
      'radial-gradient(ellipse 50% 49%,#40280538,transparent)';
  }

  load(rig: ParsedRigManifest) {
    this.defaults = Object.fromEntries(rig.parts.map((p) => [p.id, { visible: p.visible, opacity: p.opacity }]));
    if (!this.manifest) this.parts = structuredClone(this.defaults);
    this.manifest = rig;
    this.aspect = 0;
    this.apply();
  }

  track(eyes: boolean, hands: boolean) {
    if (eyes === this.trackEyes && hands === this.trackHands) return;
    const enteringEyes = eyes && !this.trackEyes;
    const enteringHands = hands && !this.trackHands;
    this.trackEyes = eyes;
    this.trackHands = hands;
    if (enteringHands || enteringEyes) {
      const release: Patch = {};
      if (enteringHands) for (const id of this.pairedArmIds()) release[id] = false;
      this.show(release);
    }
  }

  private pairedArmIds() {
    return Object.values(this.manifest?.variantGroups ?? {})
      .filter(g => g.exclusiveWith?.includes('arm_L') && g.exclusiveWith.includes('arm_R'))
      .flatMap(g => g.partIds);
  }

  private isPairedArmActive() {
    return this.pairedArmIds().some(id => this.parts[id]?.visible);
  }

  show(patch: Patch | null) {
    if (!this.manifest) return;
    if (!patch) {
      this.hidden.clear();
      this.suspendedHandProps.clear();
      this.expression = undefined;
      this.parts = structuredClone(this.defaults);
    } else {
      const allowed: Patch = {};
      for (const [id, value] of Object.entries(patch)) {
        if (value === false) this.suspendedHandProps.delete(id);
        if (typeof value === 'boolean' && !/^(mouth_|eye_[LR]_(alt_|closed$))/.test(id)) allowed[id] = value;
      }
      this.parts = resolvePartVisibilityWithRules(this.parts, allowed, this.manifest, this.props,
        { autoHiddenParts: this.hidden });
    }
    if (this.isPairedArmActive()) {
      for (const { id, attach } of this.props) {
        if ((attach === 'hand_L' || attach === 'hand_R') && this.parts[id]?.visible) {
          this.suspendedHandProps.add(id);
          this.parts[id].visible = false;
        }
      }
    } else if (this.suspendedHandProps.size) {
      const restore: Patch = Object.fromEntries([...this.suspendedHandProps].map(id => [id, true]));
      // Explicit arm choices in the release take priority over prop auto-arms.
      for (const [id, value] of Object.entries(patch ?? {})) {
        if (typeof value === 'boolean' && /^arm_[LR]/.test(id)) restore[id] = value;
      }
      this.parts = resolvePartVisibilityWithRules(this.parts, restore, this.manifest, this.props,
        { autoHiddenParts: this.hidden });
      this.suspendedHandProps.clear();
    }
    const clear: Patch = {};
    if (this.trackEyes) {
      for (const p of this.props) {
        if (p.attach === 'head' && /shades|sunglasses/.test(p.id) && this.parts[p.id]?.visible) clear[p.id] = false;
      }
    }
    if (Object.keys(clear).length) {
      this.parts = resolvePartVisibilityWithRules(this.parts, clear, this.manifest, this.props,
        { autoHiddenParts: this.hidden });
    }
    this.apply();
  }

  private apply() {
    const rig = this.manifest;
    if (this.isPairedArmActive()) {
      this.left = this.right = [0, 0, 0];
    } else if (rig?.necklessMascot) {
      const travel = (side: string) => {
        const arm = rig.parts.find(p => p.id.startsWith('arm_' + side) && this.parts[p.id]?.visible);
        const held = this.props.some(p => p.attach === 'hand_' + side && this.parts[p.id]?.visible);
        return armTravel(arm?.poseTag, held);
      };
      this.left = travel('L');
      this.right = travel('R');
    }
    // Keep the selected eye treatment intact behind opaque sunglasses.
    // Its painted edges must not leak out underneath the lenses as we tilt.
    if (rig?.necklessMascot && this.props.some(p => p.attach === 'head' &&
        /shades|sunglasses/.test(p.id) && this.parts[p.id]?.visible)) {
      const covered = { ...this.parts };
      for (const id of Object.keys(covered)) {
        if (/^eye_[LR]_/.test(id)) covered[id] = { ...covered[id], visible: false };
      }
      this.update(covered);
    } else this.update(this.parts);
  }

  private applyExpression(next?: Patch) {
    if (this.expression === next || !this.manifest) return;
    const patch: Patch = {};
    for (const key of Object.keys(this.expression ?? {})) {
      if (/^(eye_[LR]_alt_|mouth_alt_)/.test(key)) patch[key] = false;
    }
    for (const [key, value] of Object.entries(next ?? {})) {
      if (/^(eye_[LR]_alt_|mouth_alt_)/.test(key)) patch[key] = value;
    }
    this.expression = next;
    if (Object.keys(patch).length) {
      this.parts = resolvePartVisibilityWithRules(this.parts, patch, this.manifest, this.props);
      this.apply();
    }
  }

  // Only modify the disposable physics output. Keep the actor and manual
  // tracking values intact across prop changes and camera dropouts.
  prepare(frame: ParamValues, aspect: number, expression?: Patch) {
    this.applyExpression(expression);
    if (!this.manifest?.necklessMascot) return;
    frame.ParamArmL = armPosition(frame.ParamArmL, this.left);
    frame.ParamArmR = armPosition(frame.ParamArmR, this.right);
    frame.ParamHatTilt *= 0.67;
    frame.ParamHatOffsetX *= 0.76;
    if (aspect > 0 && this.aspect !== aspect) {
      this.aspect = aspect;
      const ground = footShadow(this.manifest, aspect);
      if (ground) {
        Object.assign(this.shadow.style, {
          left: ground.x + '%', top: ground.y + '%', width: ground.width + '%', height: ground.height + '%',
        });
      }
    }
    const level = Math.round(Math.min(1, Math.max(0, frame.ParamBodyY) +
      (frame.ParamLegL + frame.ParamLegR) * 0.24) * 36);
    if (level !== this.elevation) {
      this.elevation = level;
      this.shadow.style.opacity = String(1 - level / 51);
      this.shadow.style.transform = 'translate(-50%,-50%) scale(' + (1 - level / 205) + ')';
    }
  }
}
