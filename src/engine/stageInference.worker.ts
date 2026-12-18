import { FullBodyMocapTracker } from './fullBodyMocap.ts';
import type { FaceTrackingConfig } from '../types/live2d.ts';

// The projection alone owns the webcam. Work is bounded by the caller's
// one-frame permit. No backlog survives a mode change, stop or reconnect.
const tracker = new FullBodyMocapTracker();
let config: FaceTrackingConfig | undefined;
let revision = 0;
const respond = (payload: object) => self.postMessage(payload);
self.onmessage = async ({ data }) => {
  try {
    switch (data.type) {
      case 'prepare':
        await tracker.prepareFrameAnalysis(data.base, data.cpuOnly, data.detector);
        respond({ type: 'ready' });
        break;
      case 'configure':
        if (data.revision <= revision) break;
        config = data.config as FaceTrackingConfig;
        revision = data.revision;
        if (!tracker.resetProjectionMode(config.poseMode, config.enablePoseTracking, data.newSource === true)) {
          config = undefined;
          respond({ type: 'error', reason: 'body-model-unavailable', revision });
        }
        break;
      case 'reset-calibration':
        if (config && data.revision === revision) tracker.invalidateCalibration(true);
        break;
      case 'calibrate':
        if (config && data.revision === revision) tracker.calibrateNeutral();
        break;
      case 'frame': {
        const frame = data.frame as VideoFrame;
        try {
          if (config && data.revision === revision) {
            const result = tracker.step(config, { manualProjection: true, wantOverlayLandmarks: data.wantOverlayLandmarks === true,
              calibrationGen: data.calibrationGen, petEyeCompensation: true,
              frame, headRegion: data.headRegion });
            respond({ type: 'result', revision, at: data.at, calibrationGen: data.calibrationGen, measurements: result.measurements });
          } else respond({ type: 'result', revision: data.revision, at: data.at, calibrationGen: data.calibrationGen });
        } finally { frame.close(); }
        break;
      }
    }
  } catch (error) {
    console.error('Stage tracking', error);
    respond({ type: 'error', reason: 'tracking-error', revision: data.revision, at: data.at, calibrationGen: data.calibrationGen });
  }
};
