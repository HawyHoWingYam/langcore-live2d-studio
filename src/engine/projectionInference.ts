import type { FaceTrackingConfig } from '../types/live2d.ts';
import type { FullBodyStepResult } from './fullBodyMocap.ts';

type Observation = NonNullable<FullBodyStepResult['measurements']>;

// One outstanding transferred video frame, even across reconfiguration.
// The timestamps passed back to the page use the page's time origin.
export class ProjectionInference {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private inFlight: { revision: number; at: number } | null = null;
  private configured = false;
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
  ) {
    this.onFailure = onFailure;
    this.onSample = onSample;
  }

  prepare(cpuOnly: boolean) {
    if (this.ready) return this.ready;
    const worker = this.worker = new Worker(new URL('./stageInference.worker.ts', import.meta.url),
      { type: 'module', name: 'onigiri-tracking' });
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
          if (matches) this.inFlight = null;
          if (data.revision !== undefined && data.revision !== this.revision) return;
          if (data.type === 'error') {
            if (data.at === undefined || matches) fail(data.reason);
            return;
          }
          if (!matches || !this.configured || !data.measurements) return;
          this.onSample({ ...data.measurements, frameAt: data.at }, this.fps, this.dropped);
          this.dropped = 0;
        }
      };
    });
    try {
      worker.postMessage({ type: 'prepare', base: document.baseURI, cpuOnly });
    } catch {
      fail('tracking-error');
    }
    return pending;
  }

  configure(config: FaceTrackingConfig) {
    if (!this.worker || this.cancel) throw new Error('Tracking is not ready');
    this.configured = false;
    this.since = performance.now();
    this.frames = this.fps = this.dropped = 0;
    this.lastTime = -1;
    this.worker.postMessage({ type: 'configure', config, revision: ++this.revision, newSource: this.newSource });
    this.newSource = false;
    this.configured = true;
  }

  calibrate() {
    if (this.configured) this.worker?.postMessage({ type: 'calibrate', revision: this.revision });
  }

  process(video: HTMLVideoElement, missed: number) {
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
    this.inFlight = { revision: this.revision, at };
    try {
      this.worker.postMessage({ type: 'frame', revision: this.revision, at, frame }, [frame]);
    } catch (error) {
      frame.close();
      this.inFlight = null;
      throw error;
    }
  }

  stop() {
    ++this.revision;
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
