export function getMonitorMode(status, imageReady) {
  if (!status.connected) return 'offline';
  if (status.streaming && imageReady) return 'live';
  if (status.streaming || status.streamWanted || status.streamStarting || status.streamRetryScheduled) return 'waiting';
  return 'stopped';
}

export const MONITOR_LABELS = {
  offline: { title: 'EOS bridge 未连接', note: '相机服务未连接', signal: 'NO SIGNAL' },
  stopped: { title: '实时画面已关闭', note: '服务在线 · 实时画面已关闭', signal: 'NO SIGNAL' },
  waiting: { title: '等待相机视频帧', note: '实时取景已请求 · 等待相机帧', signal: 'NO FRAME' },
  live: { title: '实时画面已连接', note: '实时画面运行中', signal: 'VIDEO LIVE' },
};
