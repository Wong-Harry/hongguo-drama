const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runMerge } = require('../src/native/merge-runner');
const { canUseHardwareFrames } = require('../src/native/merge-plan');

test('VAAPI tries hwdecode+encode, falls back to swdecode+VAAPI, then restarts all inputs on CPU', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-gpu-control-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const executable = path.join(dir, 'fake-ffmpeg');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(executable, `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); if(a.includes('h264_vaapi')) process.exit(1); const p=a.indexOf('-progress'); fs.writeFileSync(a[p-1], 'control-flow-only');\n`, { mode: 0o755 });
  const video = { codec_name: 'hevc', width: 320, height: 240, r_frame_rate: '25/1', time_base: '1/90000', pix_fmt: 'yuv420p' };
  const info = { codec: 'hevc', w: 320, h: 240, duration: 2, audio: false, video, videoSignature: 'one', videoBitrate: 500000 };
  const task = { id: 'gpu-test', output: path.join(dir, 'result.mp4'), startTime: Date.now(), totalBytes: 100 };
  await runMerge({ task, ordered: [{ path: '/input-a', vid_index: 1 }, { path: '/input-b', vid_index: 2 }], outDir: dir, ffmpegPath: executable, precheckedInfos: [info, info], compatible: true, pickEncoder: async () => 'h264_vaapi', update() {} });
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const hwFull = calls.find(args => args.includes('-hwaccel') && args.includes('vaapi'));
  assert.ok(hwFull, 'should attempt full VAAPI hwdecode+encode first');
  assert.ok(hwFull.some(arg => arg.includes('scale_vaapi=format=nv12:mode=fast')));
  assert.ok(hwFull.includes('-quality') && hwFull.includes('-async_depth'));
  const hwSwDecode = calls.find(args => args.includes('-vaapi_device'));
  assert.ok(hwSwDecode, 'should fall back to software decode + VAAPI encode');
  assert.ok(hwSwDecode.some(arg => arg.includes('format=nv12,hwupload')));
  assert.equal(calls.filter(args => args.includes('libx264')).length, 2);
  assert.equal(task.encoder, 'libx264');
  assert.match(task.codecWarning, /硬件编码不可用/);
});

test('VAAPI hwdecode failure falls back cleanly to swdecode while keeping VAAPI encode', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-gpu-hwdec-fallback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const executable = path.join(dir, 'fake-ffmpeg');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(executable, `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); if(a.includes('-hwaccel')) process.exit(1); const p=a.indexOf('-progress'); fs.writeFileSync(a[p-1], 'ok');\n`, { mode: 0o755 });
  const video = { codec_name: 'hevc', width: 320, height: 240, r_frame_rate: '25/1', time_base: '1/90000', pix_fmt: 'yuv420p10le' };
  const info = { codec: 'hevc', w: 320, h: 240, duration: 2, audio: false, video, videoSignature: 'one', videoBitrate: 500000 };
  assert.equal(canUseHardwareFrames([info, info], 'h264_vaapi'), true);
  const task = { id: 'gpu-hwdec-test', output: path.join(dir, 'result.mp4'), startTime: Date.now(), totalBytes: 100 };
  await runMerge({ task, ordered: [{ path: '/input-a', vid_index: 1 }, { path: '/input-b', vid_index: 2 }], outDir: dir, ffmpegPath: executable, precheckedInfos: [info, info], compatible: true, pickEncoder: async () => 'h264_vaapi', update() {} });
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(task.encoder, 'h264_vaapi');
  assert.equal(task.decoder, 'software');
  assert.equal(calls.filter(args => args.includes('-vaapi_device')).length, 2);
  assert.match(task.codecWarning, /硬件解码不可用/);
});

test('fast lossless-first merge copies matching HEVC streams without invoking transcode', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-fast-hevc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const executable = path.join(dir, 'fake-ffmpeg');
  const log = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(executable, `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n'); const p=a.indexOf('-progress'); fs.writeFileSync(a[p-1], 'merged');\n`, { mode: 0o755 });
  const video = { codec_name: 'hevc', width: 1080, height: 1920, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p', extradata_hash: 'h1' };
  const audioStream = { codec_name: 'aac', sample_rate: '48000', channels: 2, time_base: '1/48000', extradata_hash: 'a1' };
  const info = { codec: 'hevc', w: 1080, h: 1920, duration: 60, audio: true, video, audioStream, videoSignature: 'v1', audioSignature: 'a1', videoBitrate: 1200000 };
  const task = { id: 'fast-hevc-test', output: path.join(dir, 'result.mp4'), startTime: Date.now(), totalBytes: 1000 };
  let encoderPicked = false;
  await runMerge({ task, ordered: [{ path: '/input-a', vid_index: 1 }, { path: '/input-b', vid_index: 2 }], outDir: dir, ffmpegPath: executable, precheckedInfos: [info, info], compatible: false, pickEncoder: async () => { encoderPicked = true; return 'h264_vaapi'; }, update() {} });
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(encoderPicked, false);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('concat') && calls[0].includes('copy'));
  assert.equal(task.method, '无损快速合并');
  assert.equal(task.encoder, 'copy');
  assert.equal(task.decoder, 'copy');
});

test('mixed-resolution HEVC falls back to transcode instead of broken remux', () => {
  const { buildMergePlan } = require('../src/native/merge-plan');
  const v1 = { codec_name: 'hevc', width: 1080, height: 1920, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p', extradata_hash: 'h1' };
  const v2 = { codec_name: 'hevc', width: 720, height: 1280, r_frame_rate: '30/1', time_base: '1/90000', pix_fmt: 'yuv420p', extradata_hash: 'h2' };
  const plan = buildMergePlan([
    { codec: 'hevc', w: 1080, h: 1920, duration: 60, audio: false, video: v1, videoSignature: 'v1', videoBitrate: 1200000 },
    { codec: 'hevc', w: 720, h: 1280, duration: 60, audio: false, video: v2, videoSignature: 'v2', videoBitrate: 800000 },
  ], { compatible: false });
  assert.equal(plan.videoMode, 'encode');
});
