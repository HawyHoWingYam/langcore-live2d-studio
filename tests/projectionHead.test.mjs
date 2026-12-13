import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeadGuide, FaceWindow, locateHead, toSourcePoint } from '../src/engine/projectionHead.ts';
import { FullBodyMocapTracker } from '../src/engine/fullBodyMocap.ts';
import { createDefaultTrackingConfig } from '../src/types/live2d.ts';

const point = (x, y) => ({ x:x/1280, y:y/720, z:0, visibility:.99 });
function person(x=640, y=95) {
  const p = Array.from({length:33}, () => point(x,y));
  p[2] = point(x+12,y-12);
  p[5] = point(x-12,y-12);
  p[7] = point(x+31,y);
  p[8] = point(x-31,y);
  p[11] = point(x+72,y+85);
  p[12] = point(x-72,y+85);
  return p;
}
const locate = p => locateHead(p,1280,720);

test('square head search is bounded including near the top and lateral edges', () => {
  for (const x of [80,640,1200]) {
    const box = locate(person(x,35));
    assert(box && box.size > 170 && box.size < 280);
    assert(box.x >= 0 && box.y === 0 && box.x + box.size <= 1280);
    assert(box.x <= x-31 && x+31 <= box.x+box.size);
  }
  assert.equal(locateHead(person(),0,720),undefined);
  assert.equal(locateHead(person(),1280,NaN),undefined);
  assert.equal(locate(person().slice(0,12)),undefined);
  const horizontal = person(), tilted = person();
  tilted[11] = point(640+57.6,95+85+43.2);
  tilted[12] = point(640-57.6,95+85-43.2);
  assert.equal(locate(tilted).size,locate(horizontal).size,'distance is in pixels, not normalized units');
});

test('a visible pair of shoulders alone never establishes a face location', () => {
  for (const hidden of [[0],[11],[12],[2,5,7,8]]) {
    const p=person();
    for (const i of hidden) p[i].visibility = .25;
    assert.equal(locate(p),undefined);
  }
  for (const x of [NaN,-1,1.03,Infinity]) {
    const p=person(); p[0].x=x;
    assert.equal(locate(p),undefined);
  }
  const inconsistent=person();
  inconsistent[0]=point(45,380);
  assert.equal(locate(inconsistent),undefined);
  const repeated=person();
  repeated[11]=repeated[12];
  assert.equal(locate(repeated),undefined);
});

test('small tremors are suppressed, larger head movements track and stale guidance is never applied', () => {
  const guide=new HeadGuide();
  const first=locate(person());
  guide.observe(first,100);
  assert.equal(guide.current(50),undefined);
  assert.deepEqual(guide.current(100),first);
  guide.observe(locate(person(642)),160);
  assert.deepEqual(guide.current(190),first);
  const moved=locate(person(670));
  guide.observe(moved,220);
  assert(guide.current(230).x>first.x && guide.current(230).x<moved.x);
  const fast=locate(person(740));
  guide.observe(fast,280);
  guide.observe(first,279);
  assert.deepEqual(guide.current(341),fast);
  assert.equal(guide.current(471),undefined);
  guide.observe(first,510);
  guide.observe(undefined,570);
  assert.equal(guide.current(575),undefined);
  guide.observe(fast,640);
  guide.reset();
  assert.equal(guide.current(640),undefined);
  guide.observe({...first, x:NaN},750);
  assert.equal(guide.current(751),undefined);
});

function canvas(t) {
  const old=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  const draws=[], clears=[];
  class Surface {
    constructor(w,h) { this.width=w; this.height=h; }
    getContext() {
      return { canvas:this, drawImage:(...args)=>draws.push(args), clearRect:(...args)=>clears.push(args) };
    }
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{value:Surface,configurable:true});
  t.after(()=>{
    if (old) Object.defineProperty(globalThis,'OffscreenCanvas',old);
    else delete globalThis.OffscreenCanvas;
  });
  return {draws,clears,Surface};
}

test('no stretch, mirror, extra camera read or reuse of a box from another resolution', t => {
  const {draws,clears}=canvas(t);
  const window=new FaceWindow(), box=locate(person());
  const frame={displayWidth:1280,displayHeight:720};
  assert.equal(window.sample({...frame,displayWidth:1920},box),undefined);
  assert.equal(window.sample(frame,{...box,x:1280}),undefined);
  assert.equal(window.sample(frame,undefined),undefined);
  assert.equal(draws.length,0);
  const result=window.sample(frame,box);
  window.clear();
  assert.equal(result,window.sample({videoWidth:1280,videoHeight:720},box));
  window.clear();
  assert.deepEqual(draws[0],[frame,box.x,box.y,box.size,box.size,0,0,256,256]);
  assert.deepEqual(clears,[[0,0,256,256],[0,0,256,256]]);
  window.reset();
  assert.notEqual(window.sample(frame,box),result);
  const source=toSourcePoint({x:.4,y:.2,z:-.2,visibility:1},box);
  assert.deepEqual(source,{x:(box.x+.4*box.size)/1280,y:(box.y+.2*box.size)/720,z:-.2*box.size/1280,visibility:1});
});

test('one live inference per frame and no fabricated face from a body, even on a detector error', t => {
  const {draws,clears,Surface}=canvas(t);
  const tracker=new FullBodyMocapTracker();
  const calls=[];
  const box=locate(person());
  tracker.running=true;
  tracker.detector='face';
  tracker.faceLandmarker={detectForVideo(input,ts) {
    calls.push([input,ts]);
    if (calls.length===2) throw Error('bad frame');
    if (calls.length===3) return {faceLandmarks:[[{x:.5,y:.5,z:.1}]]};
    return {faceLandmarks:[]};
  }};
  const config=createDefaultTrackingConfig({poseMode:'full',enablePoseTracking:true});
  const run=(cfg=config, manualProjection=true)=>tracker.step(cfg,{manualProjection,headRegion:box,
    frame:{timestamp:1_000_000 + calls.length*33333,displayWidth:1280,displayHeight:720}});
  assert.equal(run().measurements.face,false);
  assert.equal(run().measurements.face,false);
  assert.equal(run().measurements.face,true);
  assert.deepEqual(tracker.getLandmarks(),[toSourcePoint({x:.5,y:.5,z:.1},box)]);
  assert.equal(run({...config,poseMode:'upper'}).measurements.focused,undefined);
  assert.equal(run({...config,enablePoseTracking:false}).measurements.focused,undefined);
  assert.equal(run(config,false).measurements,undefined);
  assert.equal(calls.length,6);
  assert.equal(draws.length,3);
  assert.equal(clears.length,3);
  assert.deepEqual(calls.map(([img])=>img instanceof Surface),[true,true,true,false,false,false]);
  assert(calls.every(([,time],i)=>i===0 || time>calls[i-1][1]));
});
