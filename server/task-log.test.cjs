const test = require('node:test');
const assert = require('node:assert/strict');
const { createTaskLog } = require('./task-log.cjs');

test('task log reports useful milestones, stages and failures without leaking URLs', () => {
  const lines = []; let time = 0;
  const log = createTaskLog({ id: 'task-id', type: 'merge', seriesTitle: '剧集\n名称' }, { write: line => lines.push(line), now: () => time });
  log.start();
  log.progress(1);
  log.progress(10);
  log.progress(11);
  log.progress(12, { mergeStage: '统一视频编码', mergeEncoder: 'h264_vaapi' });
  log.progress(12, { mergeStage: '统一视频编码', mergeEncoder: 'libx264', mergeWarning: '硬件编码不可用，已完整切换软件编码；原文件保留' });
  time += 31000;
  log.progress(13, { mergeStage: '统一视频编码', mergeEncoder: 'libx264', mergeWarning: '硬件编码不可用，已完整切换软件编码；原文件保留' });
  log.failed(new Error('请求 https://example.com/file?token=secret 失败'));
  assert.equal(lines.length, 6);
  assert.match(lines[1], /10%/);
  assert.match(lines[2], /Intel核显编码/);
  assert.match(lines[3], /CPU编码.*硬件编码不可用/);
  assert.match(lines[5], /失败.*\[来源地址\]/);
  assert.ok(lines.every(line => !line.includes('secret') && !line.includes('\n')));
});

test('download events include episode, completion and cancellation', () => {
  const lines = [];
  const log = createTaskLog({ id: 'abc', type: 'download', seriesTitle: '测试', episodeIndex: 2 }, { write: line => lines.push(line) });
  log.start(); log.complete(); log.stopped('cancelled');
  assert.match(lines[0], /下载 测试 第2集.*开始/);
  assert.match(lines[1], /完成 · 100%/);
  assert.match(lines[2], /已取消/);
});

test('merge log reports hardware decode+encode, fallback, speed and ETA', () => {
  const lines = [];
  const log = createTaskLog({ id: 'm1', type: 'merge', seriesTitle: '遮天' }, { write: line => lines.push(line) });
  log.progress(15, { mergeStage: '统一视频编码', mergeEncoder: 'h264_vaapi', mergeDecoder: 'vaapi', mergeSpeed: 4.5, mergeEtaSeconds: 125 });
  log.progress(15, { mergeStage: '统一视频编码', mergeEncoder: 'h264_vaapi', mergeDecoder: 'software', mergeSpeed: 2.1, mergeEtaSeconds: 45, mergeWarning: '硬件解码不可用，已切换常规解码；仍使用硬件编码' });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Intel核显硬解\+编码 · 速度 4\.5x · 预计剩余 2分5秒/);
  assert.match(lines[1], /Intel核显编码\(软解\) · 速度 2\.1x · 预计剩余 45秒 · 硬件解码不可用/);
});
