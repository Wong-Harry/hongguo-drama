const { safeError } = require('./storage.cjs');
const clean = value => String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 120);
function formatEta(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 60) return `预计剩余 ${Math.ceil(n)}秒`;
  const mins = Math.floor(n / 60), secs = Math.round(n % 60);
  if (mins < 60) return `预计剩余 ${mins}分${secs ? `${secs}秒` : ''}`;
  const hours = Math.floor(mins / 60), rem = mins % 60;
  return `预计剩余 ${hours}小时${rem ? `${rem}分` : ''}`;
}
function describeCodec(encoder, decoder) {
  if (encoder === 'h264_vaapi') {
    if (decoder === 'vaapi') return 'Intel核显硬解+编码';
    if (decoder === 'software') return 'Intel核显编码(软解)';
    return 'Intel核显编码';
  }
  return ({ libx264: 'CPU编码', copy: '无需视频转码' })[encoder] || '';
}
function createTaskLog(task, { write = line => console.log(line), now = () => Date.now() } = {}) {
  const label = `${task.type === 'merge' ? '合并' : '下载'} ${clean(task.seriesTitle) || '未命名剧集'}${task.type === 'download' ? ` 第${task.episodeIndex}集` : ''} [${clean(task.id)}]`;
  let lastProgress = 0, lastLoggedAt = now(), lastStage = '', lastEncoder = '', lastDecoder = '', lastWarning = '';
  const emit = text => write(`${new Date(now()).toISOString()} ${label} ${text}`);
  return {
    start() { emit('开始'); },
    progress(value, details = {}) {
      const number = Number(value);
      const progress = Number.isFinite(number) ? Math.max(0, Math.min(99, Math.floor(number))) : 0;
      const stage = clean(details.mergeStage), encoder = clean(details.mergeEncoder), decoder = clean(details.mergeDecoder);
      const warning = clean(details.mergeWarning?.includes('不可用') ? details.mergeWarning : '');
      const changed = stage !== lastStage || encoder !== lastEncoder || decoder !== lastDecoder || warning !== lastWarning;
      if (!changed && progress < lastProgress + 10 && !(progress !== lastProgress && now() - lastLoggedAt >= 30000)) return;
      const method = describeCodec(encoder, decoder);
      const speedNum = Number(details.mergeSpeed);
      const speed = Number.isFinite(speedNum) && speedNum > 0 ? `速度 ${speedNum.toFixed(1)}x` : '';
      const eta = formatEta(details.mergeEtaSeconds);
      emit(['进度', `${progress}%`, stage, method, speed, eta, warning].filter(Boolean).join(' · '));
      lastProgress = progress; lastLoggedAt = now(); lastStage = stage; lastEncoder = encoder; lastDecoder = decoder; lastWarning = warning;
    },
    complete() { emit('完成 · 100%'); },
    failed(error) { emit(`失败 · ${clean(safeError(error))}`); },
    stopped(status) { emit(({ paused: '已暂停', cancelled: '已取消', interrupted: '已中断' })[status] || '已停止'); },
  };
}
module.exports = { createTaskLog };
