import { HeadGuide, type HeadRegion } from './projectionHead.ts';
import type { FaceTrackingConfig } from '../types/live2d.ts';
import type { FullBodyStepResult, ProjectionDetector } from './fullBodyMocap.ts';

type Observation = NonNullable<FullBodyStepResult['measurements']>;

// One outstanding transferred video frame, even across reconfiguration.
// The timestamps passed back to the page use the page's time origin.
export class ProjectionInference {
  private worker: Worker | null = null;
  private detector?: ProjectionDetector;
  private ready: Promise<void> | null = null;
  calibrationGen = 0;
  private inFlight: { calibrationGen: number; revision: number; at: number } | null = null;
  private configured = false;
  private pendingCalibration?: 'reset-calibration' | 'calibrate';
  private newSource = true;
  private revision = 0;
  private dropped = 0;
  private since = 0;
  private frames = 0;
  private fps = 0;
  private lastTime = -1;
  private onFailure: (reason: string) => void;
  private onSample: (sample: Observation, fps: number, missed: number) => void;
  private cancel: (() => void) | null = null;

  constructor(
    onFailure: (reason: string) => void,
    onSample: (sample: Observation, fps: number, missed: number) => void,
    detector?: ProjectionDetector,
  ) {
    this.detector = detector;
    this.onFailure = onFailure;
    this.onSample = onSample;
  }

  prepare(cpuOnly: boolean) {
    if (this.ready) return this.ready;
    const worker = this.worker = new Worker(new URL('./stageInference.worker.ts', import.meta.url),
      { type: 'module', name: 'onigiri-' + (this.detector ?? 'tracking') });
    const fail = (reason: string) => {
      if (worker !== this.worker) return;
      this.dispose();
      this.onFailure(reason);
    };
    const pending = this.ready = new Promise<void>((resolve, reject) => {
      this.cancel = () => reject(new Error('Tracking initialization cancelled'));
      worker.onerror = () => fail('tracking-error');
      worker.onmessageerror = () => fail('tracking-error');
      worker.onmessage = ({ data }) => {
        if (worker !== this.worker) return;
        if (data.type === 'ready') {
          this.cancel = null;
          resolve();
        } else if (data.type === 'error' || data.type === 'result') {
          // A previous mode can still own the permit. Duplicate replies must
          // never release a newer frame or disable the current mapping.
          const matches = this.inFlight && data.revision === this.inFlight.revision &&
            data.at === this.inFlight.at;
          const generation = this.inFlight?.calibrationGen;
          if (matches) this.inFlight = null;
          if (matches && (generation !== this.calibrationGen ||
              (data.calibrationGen ?? data.measurements?.calibrationGen ?? generation) !== generation)) return;
          if (data.revision !== undefined && data.revision !== this.revision) return;
          if (data.type === 'error') {
            if (data.at === undefined || matches) fail(data.reason);
            return;
          }
          if (!matches || !this.configured || !data.measurements) return;
          this.onSample({ ...data.measurements, frameAt: data.at, calibrationGen: generation }, this.fps, this.dropped);
          this.dropped = 0;
        }
      };
    });
    try {
      worker.postMessage({ type: 'prepare', base: document.baseURI, cpuOnly,
        ...(this.detector ? { detector: this.detector } : {}) });
    } catch {
      fail('tracking-error');
    }
    return pending;
  }

  configure(config: FaceTrackingConfig, newSource = this.newSource, generation?: number) {
    if (!this.worker || this.cancel) throw new Error('Tracking is not ready');
    this.configured = false;
    this.since = performance.now();
    this.frames = this.fps = this.dropped = 0;
    this.lastTime = -1;
    this.calibrationGen = generation ?? (this.calibrationGen + Number(newSource));
    this.worker.postMessage({ type: 'configure', config, revision: ++this.revision, newSource });
    if (this.pendingCalibration) {
      this.worker.postMessage({ type: this.pendingCalibration, revision: this.revision });
      this.pendingCalibration = undefined;
    }
    this.newSource = false;
    this.configured = true;
  }

  get prepared() { return !!this.worker && !this.cancel; }
  get acceptingFrames() { return this.configured; }
  get freeForFrame() { return this.configured && this.inFlight === null; }

  // Called only by a manual rearm or a deliberate mapping change. A
  // healthy detector can still own a frame from the previous revision.
  async reconfigure(config: FaceTrackingConfig, cpuOnly: boolean, expiredBefore: number,
    latest?: () => { config: FaceTrackingConfig; generation: number }) {
    const expired = this.inFlight && this.inFlight.at <= expiredBefore;
    if (expired) this.dispose();
    if (expired || this.cancel) {
      // A second mode request can share model loading. Only the latest
      // mapping on the same session may configure the replacement.
      const revision = ++this.revision;
      await this.prepare(cpuOnly);
      if (revision !== this.revision) return;
    }
    // A surviving peer can change mapping or calibration during compilation.
    const current = latest?.();
    this.configure(current?.config ?? config, this.newSource, current?.generation);
  }

  resetCalibration() {
    this.calibrationGen++;
    if (this.configured) this.worker?.postMessage({ type: 'reset-calibration', revision: this.revision });
    else this.pendingCalibration = 'reset-calibration';
  }

  calibrate(applyNeutral = true) {
    this.calibrationGen++;
    if (applyNeutral && this.configured) this.worker?.postMessage({ type: 'calibrate', revision: this.revision });
    else if (applyNeutral) this.pendingCalibration = 'calibrate';
  }

  process(video: HTMLVideoElement, missed: number, region?: HeadRegion | boolean, wantOverlayLandmarks = false) {
    const headRegion = typeof region === 'boolean' ? undefined : region;
    if (typeof region === 'boolean') wantOverlayLandmarks = region;
    if (!this.worker || !this.configured || video.readyState < 2 || video.currentTime === this.lastTime) return;
    this.lastTime = video.currentTime;
    const at = performance.now();
    this.frames++;
    this.dropped += Math.max(0, missed);
    if (at - this.since >= 1000) {
      this.fps = Math.round(1000 * this.frames / (at - this.since));
      this.frames = 0;
      this.since = at;
    }
    if (this.inFlight) {
      this.dropped++;
      return;
    }
    const frame = new VideoFrame(video, { timestamp: Math.round(at * 1000) });
    this.inFlight = { revision: this.revision, at, calibrationGen: this.calibrationGen };
    try {
      this.worker.postMessage({ type: 'frame', revision: this.revision, at, frame, headRegion,
        wantOverlayLandmarks, calibrationGen: this.calibrationGen }, [frame]);
    } catch (error) {
      frame.close();
      this.inFlight = null;
      throw error;
    }
  }

  stop() {
    ++this.revision;
    this.pendingCalibration = undefined;
    this.configured = false;
    this.newSource = true;
    // Reuse warm, idle models only. A stuck initialization or transferred
    // frame must not hold the next manual reconnect hostage.
    if (this.cancel || this.inFlight) this.releaseWorker();
  }

  private releaseWorker() {
    this.cancel?.();
    this.cancel = null;
    if (this.worker) {
      this.worker.onmessage = this.worker.onmessageerror = this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = this.ready = null;
    this.inFlight = null;
  }

  dispose() {
    this.stop();
    this.releaseWorker();
  }
}

// On the CPU path, a slow body detector must not delay the next blink.
// One detector owns each model and may hold at most one transferred frame.
// Face tries each camera tick and pose every other tick. An extra CPU
// hand worker on larger machines allows one inference every third tick
// without queuing behind a slow result or driving all models at 30 Hz.
export class ParallelProjectionInference {
  calibrationGen = 0;
  private mapping!: FaceTrackingConfig;
  private newSource = true;
  private face: ProjectionInference;
  private hand: ProjectionInference;
  private pose: ProjectionInference;
  private paired: ProjectionInference;
  private usePair = false;
  private handAt = -Infinity;
  private handDrops = 0;
  private body = false;
  private readonly headGuide = new HeadGuide();
  private guideFullBody = false;
  private preparation = 0;
  private turn = 0;
  private lastTime = -1;
  private fps = 0;

  constructor(
    onFailure: (reason: string) => void,
    onSample: (sample: Observation, fps: number, missed: number) => void,
  ) {
    const slot = (detector: ProjectionDetector) => new ProjectionInference(onFailure, (sample, fps, missed) => {
      if (sample.calibrationGen !== this.calibrationGen) return;
      if (detector === 'face') this.fps = fps;
      // Results from different hand graphs can complete in reverse order.
      // Carry the discarded permit to the next reportable detector result.
      // Never pass the older hand state to the projection, even as a miss.
      if (detector === 'hand') {
        if (this.handAt >= sample.frameAt) {
          this.handDrops += missed + 1;
          return;
        }
        this.handAt = sample.frameAt;
      }
      // Only the accepted, current-revision pose can guide the face worker.
      const { headRegion, ...measurements } = sample;
      if (this.guideFullBody && detector === 'pose') {
        this.headGuide.observe(sample.pose ? headRegion : undefined, sample.frameAt);
      }
      const dropped = missed + this.handDrops;
      this.handDrops = 0;
      onSample({ ...measurements, detector }, this.fps, dropped);
    }, detector);
    this.face = slot('face');
    this.hand = slot('hand');
    this.pose = slot('pose');
    this.paired = slot('hand');
  }

  private get detectors() {
    const slots = [this.face, this.hand, this.pose];
    if (this.usePair) slots.push(this.paired);
    return slots;
  }

  async prepare(cpuOnly: boolean) {
    // Stagger graph compilation so the live audio worker can keep up.
    this.usePair = cpuOnly && typeof navigator !== 'undefined' && navigator.hardwareConcurrency >= 8;
    const generation = this.preparation;
    for (const detector of this.detectors) {
      if (generation !== this.preparation) throw new Error('Tracking preparation cancelled');
      await detector.prepare(cpuOnly);
    }
    if (generation !== this.preparation) throw new Error('Tracking preparation cancelled');
  }

  configure(config: FaceTrackingConfig, newSource = this.newSource) {
    if (newSource) this.calibrationGen++;
    this.newSource = false;
    this.setMapping(config);
    for (const detector of this.detectors) {
      if (detector.prepared) detector.configure(this.mapping, newSource, this.calibrationGen);
    }
  }

  get acceptingFrames() {
    return this.face.acceptingFrames || (this.body &&
      (this.hand.acceptingFrames || this.pose.acceptingFrames || (this.usePair && this.paired.acceptingFrames)));
  }

  async reconfigure(config: FaceTrackingConfig, cpuOnly: boolean, expiredBefore: number) {
    this.setMapping(config);
    const latest = () => ({ config: this.mapping, generation: this.calibrationGen });
    await Promise.all(this.detectors.map(slot => slot.reconfigure(config, cpuOnly, expiredBefore, latest)));
  }

  private setMapping(config: FaceTrackingConfig) {
    this.mapping = { ...config };
    this.headGuide.reset();
    this.body = config.enablePoseTracking;
    this.guideFullBody = this.body && config.poseMode === 'full';
    this.turn = this.fps = 0;
    this.handAt = -Infinity;
    this.handDrops = 0;
    this.lastTime = -1;
  }

  resetCalibration() {
    this.calibrationGen++;
    this.headGuide.reset();
    for (const slot of this.detectors) slot.resetCalibration();
  }

  calibrate() {
    this.calibrationGen++;
    this.headGuide.reset();
    for (const slot of this.detectors) {
      slot.calibrate(slot === this.face || (this.body && slot === this.pose));
    }
  }

  process(video: HTMLVideoElement, missed: number, wantOverlayLandmarks = false) {
    if (video.readyState < 2 || video.currentTime === this.lastTime) return;
    this.lastTime = video.currentTime;
    this.face.process(video, missed, this.headGuide.current(performance.now()), wantOverlayLandmarks);
    if (!this.body) return;
    if (!this.usePair) {
      (this.turn++ % 2 ? this.hand : this.pose).process(video, 0, wantOverlayLandmarks);
    } else {
      const t = this.turn++ % 6;
      if (!(t % 2)) this.pose.process(video, 0, wantOverlayLandmarks);
      if (t === 1 || t === 4) {
        // Keep the same one-in-three cadence. Borrow the idle graph only
        // on a scheduled hand tick. Never enqueue a frame or send it twice.
        const preferred = t === 1 ? this.hand : this.paired;
        const alternate = t === 1 ? this.paired : this.hand;
        if (preferred.freeForFrame) preferred.process(video, 0, wantOverlayLandmarks);
        else if (alternate.freeForFrame) alternate.process(video, 0, wantOverlayLandmarks);
        else if (preferred.acceptingFrames || alternate.acceptingFrames) this.handDrops++;
      }
    }
  }

  stop() {
    this.newSource = true;
    ++this.preparation;
    this.headGuide.reset();
    this.face.stop();
    this.hand.stop();
    this.paired.stop();
    this.pose.stop();
    this.handDrops = 0;
    this.body = false;
  }

  dispose() {
    this.newSource = true;
    ++this.preparation;
    this.headGuide.reset();
    this.face.dispose();
    this.hand.dispose();
    this.paired.dispose();
    this.pose.dispose();
    this.body = false;
  }
}
