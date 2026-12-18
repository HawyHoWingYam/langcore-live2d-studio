import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CUE_VISEMES, speechSegments, buildStageMouthMarks, stageMouth } from '../src/engine/stageSpeech.ts';
import { StageObservations } from '../src/engine/stageCamera.ts';
import { FullBodyMocapTracker } from '../src/engine/fullBodyMocap.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';

function alignedSegment(startMs, count) {
  const visemes = Array.from({ length: count }, (_, i) => ({
    startMs: startMs + i * 10, endMs: startMs + (i + 1) * 10, viseme: i % 2 ? 'I' : 'A',
  }));
  return { lang: 'yue', text: '你好', startMs, endMs: startMs + count * 10, visemes };
}

test('a single Cantonese segment preserves all 1,025 aligned visemes', () => {
  const segment = alignedSegment(0, 1025);
  const marks = buildStageMouthMarks('', segment.endMs, [segment]);
  assert.deepEqual(marks, segment.visemes.map(m => ({ ...m, aligned: true })));
});

test('a single oversized segment stops at the host limit of 2,048 visemes', () => {
  assert.equal(MAX_CUE_VISEMES, 2048);
  const segment = alignedSegment(0, 2049);
  const marks = buildStageMouthMarks('', segment.endMs, [segment]);
  assert.equal(marks.length, 2048);
  assert.deepEqual(marks.at(-1), { ...segment.visemes[2047], aligned: true });
});

test('multiple segments share one 2,048-mark budget across language changes', () => {
  const first = alignedSegment(0, 1200);
  const second = { ...alignedSegment(first.endMs, 900), lang: 'ja', text: 'はい' };
  const marks = buildStageMouthMarks('', second.endMs, [first, second]);
  assert.equal(marks.length, 2048);
  assert.deepEqual(marks.at(-1), { ...second.visemes[847], aligned: true });
});

test('approximate syllables use only the cue budget left by aligned marks', () => {
  const first = alignedSegment(0, 2047);
  const marks = buildStageMouthMarks('', first.endMs + 200, [first, { lang: 'ja', text: 'あい' }]);
  assert.equal(marks.length, 2048);
  assert.equal(marks.at(-1).viseme, 'A');
});

test('blank-text winner-name segments with aligned visemes pass through speechSegments and buildStageMouthMarks', () => {
  const supplied = [
    {
      lang: 'yue',
      text: '',
      startMs: 0,
      endMs: 900,
      visemes: [
        { startMs: 80, endMs: 240, viseme: 'A' },
        { startMs: 240, endMs: 360, viseme: 'REST' },
        { startMs: 360, endMs: 560, viseme: 'O' },
        { startMs: 560, endMs: 740, viseme: 'I' },
      ],
    },
    { lang: 'yue', text: '   ', startMs: 900, endMs: 1000 }, // blank without visemes -> dropped
  ];

  const segs = speechSegments('', supplied);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, '');
  assert.equal(segs[0].visemes.length, 4);

  const marks = buildStageMouthMarks('', 900, supplied);
  assert.equal(marks.length, 4);
  assert.deepEqual(
    marks.map((m) => [m.startMs, m.endMs, m.viseme]),
    [
      [80, 240, 'A'],
      [240, 360, 'REST'],
      [360, 560, 'O'],
      [560, 740, 'I'],
    ]
  );

  // Vowel A opens wide
  const aPose = stageMouth(marks, 150, 0.72);
  assert.ok(aPose.ParamMouthOpenY > 0.75, `expected wide A opening, got ${aPose.ParamMouthOpenY}`);
  assert.equal(aPose.ParamMouthForm, 0.45);

  // Aligned REST cleanly suppresses mouth even with audible background energy (no envelope flapping)
  const restPose = stageMouth(marks, 300, 0.85);
  assert.equal(restPose.ParamMouthOpenY, 0);
  assert.equal(restPose.ParamMouthForm, 0.25);
  assert.equal(restPose.ParamMouthFunnel, 0);
  assert.equal(restPose.ParamMouthPucker, 0);

  // Vowel O funnels cleanly
  const oPose = stageMouth(marks, 450, 0.72);
  assert.ok(oPose.ParamMouthFunnel > 0.9);
  assert.ok(oPose.ParamMouthOpenY > 0.65);

  // Vowel I smiles wide
  const iPose = stageMouth(marks, 650, 0.72);
  assert.equal(iPose.ParamMouthForm, 1.0);
  assert.ok(iPose.ParamMouthOpenY > 0.35 && iPose.ParamMouthOpenY < 0.6);
});

test('guessed punctuation pauses still move on audible speech, while aligned REST stays closed', () => {
  const approxMarks = buildStageMouthMarks('恭喜，大家好！', 1200);
  const commaPause = approxMarks.find((m) => m.viseme === 'REST');
  assert.ok(commaPause, 'expected a guessed punctuation REST mark');
  const approxPose = stageMouth(approxMarks, (commaPause.startMs + commaPause.endMs) / 2, 0.64);
  assert.ok(approxPose.ParamMouthOpenY > 0.5, 'guessed pause should still follow audible energy');

  const alignedMarks = buildStageMouthMarks('', 1200, [
    {
      lang: 'yue',
      text: '',
      startMs: 0,
      endMs: 1200,
      visemes: [
        { startMs: 0, endMs: 400, viseme: 'E' },
        { startMs: 400, endMs: 800, viseme: 'REST' },
        { startMs: 800, endMs: 1200, viseme: 'U' },
      ],
    },
  ]);
  const alignedRestPose = stageMouth(alignedMarks, 600, 0.9);
  assert.equal(alignedRestPose.ParamMouthOpenY, 0);
  assert.equal(alignedRestPose.ParamMouthFunnel, 0);
});

test('aligned visemes clip cleanly against decoded audio duration and reject malformed timings', () => {
  const marks = buildStageMouthMarks('', 600, [
    {
      lang: 'yue',
      text: '',
      startMs: 0,
      endMs: 1000,
      visemes: [
        { startMs: -10, endMs: 100, viseme: 'A' }, // before start -> dropped
        { startMs: 100, endMs: 100, viseme: 'A' }, // zero duration -> dropped
        { startMs: 150, endMs: 250, viseme: 'INVALID' }, // unknown enum -> dropped
        { startMs: NaN, endMs: 300, viseme: 'A' }, // non-finite -> dropped
        { startMs: 200, endMs: 400, viseme: 'A' }, // valid
        { startMs: 450, endMs: 780, viseme: 'O' }, // clips to decoded duration 600
        { startMs: 650, endMs: 800, viseme: 'I' }, // starts past decoded duration -> dropped
      ],
    },
  ]);
  assert.deepEqual(
    marks.map((m) => [m.startMs, m.endMs, m.viseme]),
    [
      [200, 400, 'A'],
      [450, 600, 'O'],
    ]
  );
});

test('mixed-language cues keep public text spans and blank-text zero-PII name visemes aligned in one sequence', () => {
  const marks = buildStageMouthMarks('', 1600, [
    { lang: 'yue', text: '恭喜', jyutping: 'gung1 hei2', startMs: 0, endMs: 500 },
    {
      lang: 'yue',
      text: '',
      startMs: 550,
      endMs: 1100,
      visemes: [
        { startMs: 560, endMs: 760, viseme: 'A' },
        { startMs: 760, endMs: 840, viseme: 'REST' },
        { startMs: 840, endMs: 1060, viseme: 'E' },
      ],
    },
    { lang: 'en', text: 'Welcome', startMs: 1150, endMs: 1600 },
  ]);
  assert.equal(marks[0].viseme, 'U');
  assert.ok(marks.some((m) => m.startMs === 560 && m.endMs === 760 && m.viseme === 'A'));
  assert.equal(stageMouth(marks, 800, 0.7).ParamMouthOpenY, 0);
  assert.ok(stageMouth(marks, 950, 0.7).ParamMouthForm === 0.65);
  assert.ok(marks.some((m) => m.startMs >= 1150 && m.viseme === 'E'));
});

test('StageObservations and FullBodyMocapTracker report actual GPU vs CPU delegates per detector', () => {
  const obs = new StageObservations('upper', 0, false, 'GPU');
  assert.deepEqual(obs.status(10).delegates, { face: null, hand: null, pose: null });
  assert.equal(obs.status(10).requestedDelegate, 'GPU');

  // Parallel workers report each detector's actual delegate independently (including silent CPU fallback)
  obs.record(
    { detector: 'face', frameAt: 33, face: true, delegates: { face: 'GPU' }, params: { ParamAngleX: 2 } },
    30,
    33
  );
  obs.record(
    { detector: 'hand', frameAt: 33, face: false, hands: ['L'], delegates: { hand: 'CPU' }, params: {} },
    30,
    33
  );
  obs.record(
    { detector: 'pose', frameAt: 33, face: false, pose: true, delegates: { pose: 'GPU' }, params: { ParamBodyAngleZ: 1 } },
    30,
    33
  );
  assert.deepEqual(obs.status(40).delegates, { face: 'GPU', hand: 'CPU', pose: 'GPU' });

  // Direct tracker telemetry & measurements propagate active delegates and clear on dispose
  const tracker = new FullBodyMocapTracker();
  tracker.delegates = { face: 'GPU', hand: 'CPU', pose: 'GPU' };
  assert.deepEqual(tracker.getDelegates(), { face: 'GPU', hand: 'CPU', pose: 'GPU' });
  tracker.running = true;
  tracker.video = { readyState: 2, currentTime: 1, videoWidth: 640, videoHeight: 480 };
  tracker.faceLandmarker = { detectForVideo: () => ({ faceLandmarks: [] }), close() {} };
  const step = tracker.step(createDefaultTrackingConfig({ enableHandTracking: false, enablePoseTracking: false }), {
    manualProjection: true,
  });
  assert.deepEqual(step.telemetry.delegates, { face: 'GPU', hand: 'CPU', pose: 'GPU' });
  assert.deepEqual(step.measurements.delegates, { face: 'GPU', hand: 'CPU', pose: 'GPU' });

  tracker.dispose();
  assert.deepEqual(tracker.getDelegates(), { face: null, hand: null, pose: null });
});

test('quiet I and U open above the audible floor while silence and aligned REST close', () => {
  for (const viseme of ['I', 'U', 'REST']) {
    const marks = [{ startMs: 0, endMs: 50, viseme, aligned: true }];
    const open = level => stageMouth(marks, 10, level).ParamMouthOpenY;
    assert.equal(open(0.02499), 0);
    for (const level of [0.025, 0.72]) {
      const root = Math.sqrt(level);
      assert.equal(open(level), viseme === 'REST' ? 0 : root * open(1) + 0.075 * (1 - root));
    }
  }
});

test('approximation clips pronunciation, shares a cue budget and skips timed alignment', () => {
  const span = { lang: 'yue', text: '\u597d', jyutping: ' '.repeat(4096) + 'aa3' };
  assert.equal(buildStageMouthMarks('', 100, [span])[0].viseme, null);
  const huge = { ...span, text: span.text.repeat(2048) };
  // Two full spans exhaust the budget. Remaining spans each have fallback weight one.
  const marks = buildStageMouthMarks('', 4096 + 254, Array(256).fill(huge));
  assert.equal(marks.length, MAX_CUE_VISEMES);
  assert.equal(marks.at(-1).endMs, 2048);
  const timed = { ...huge, endMs: 10, visemes: alignedSegment(0, 1).visemes };
  const mixed = buildStageMouthMarks('', 4107, [timed, huge, huge, huge]);
  assert.equal(mixed[1].endMs, 11);
});

test('large mark lists match linear lookup across nested overlaps, ties, gaps and unsorted starts', () => {
  const span = alignedSegment(0, 80);
  span.visemes[2].endMs = 480;
  span.visemes[3].startMs = 20;
  span.visemes[6].viseme = 'REST';
  span.visemes[51].endMs = 513;
  for (const visemes of [span.visemes, [...span.visemes].reverse()]) {
    const marks = buildStageMouthMarks('', 800, [{ ...span, visemes }]);
    const linear = marks.slice();
    for (let ms = -1; ms <= 801; ms++) {
      assert.deepEqual(stageMouth(marks, ms, 0.72), stageMouth(linear, ms, 0.72));
    }
  }
});
