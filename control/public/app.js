const CHANNELS = [
  { key: 'brightness', name: '显示亮度', english: 'DISPLAY BRIGHTNESS', color: '#f1ead9', code: 'L' },
  { key: 'yellow', name: '黄色', english: 'YELLOW', color: '#dfbd56', code: 'Y' },
  { key: 'magenta', name: '品红', english: 'MAGENTA', color: '#e864b5', code: 'M' },
  { key: 'cyan', name: '青色', english: 'CYAN', color: '#5ccbc4', code: 'C' },
];
const config = { brightness: 70, yellow: 0, magenta: 0, cyan: 0 };
const rotationRawValues = { ...config };
const ALIGNMENT = window.DarkroomAlignment;
const ALIGNMENT_SETTLE_MS = 650;
const videoSource = { baseUrl: 'http://127.0.0.1:8787' };
let presets = [];
let status = { connected: false, lastSeen: null, model: null };
let videoStatus = { connected: false, streaming: false };
let videoStatusInFlight = false;
let videoCapabilitiesForUrl = '';
let videoCapabilities = { streamStart: false, streamStop: false };
let processingState = { invert: false };
let streamActionInFlight = false;
let videoPageInitialized = false;
let previewTouchedByUser = false;
let configTimer = null;
let lastConfigSaveAt = 0;
let presetSignature = '';
const controlsElement = document.getElementById('controls');
const previewFrame = document.querySelector('.preview-frame');
const previewVideo = document.getElementById('videoSource');
const previewSection = document.getElementById('previewSection');
const sampleSource = document.getElementById('sampleSource');
let selectedRegion = null;
let regionStart = null;
let selectionMode = false;
let samplingInFlight = false;
let sampleSequence = 0;
let sampleWorker = null;
let latestSample = null;
const sampleHistory = [];
let sampleRegionRevision = 0;
let samplingSourceRevision = 0;
let alignmentInProgress = false;
let sampleContainsVideo = false;
let samplingSourceWasVideo = false;
let pointerDrag = null;
let lastPointerPosition = null;
let nativeRotationGesture = null;
const heldRotationKeys = new Map();
let heldRotationSequence = 0;

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function clampValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.round(Math.min(100, Math.max(0, number)) * 10) / 10;
}
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
  return data;
}

function buildControls() {
  controlsElement.innerHTML = CHANNELS.map(channel => `
    <article class="channel-card" data-key="${channel.key}" style="--channel-color:${channel.color}">
      <div class="channel-index">${channel.code}<span> / 04</span></div>
      <div class="channel-info"><h3>${channel.name}</h3><span>${channel.english}</span></div>
      <div class="dial" role="slider" tabindex="0" aria-label="${channel.name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="dial-face"><span class="dial-center"></span><span class="dial-needle"></span></div>
        <span class="dial-tick tick-one"></span><span class="dial-tick tick-two"></span><span class="dial-tick tick-three"></span>
      </div>
      <label class="value-field"><input class="value-input" type="number" inputmode="decimal" min="0" max="100" step="0.1" aria-label="${channel.name} 数值"><span>%</span></label>
    </article>`).join('');
  for (const card of controlsElement.querySelectorAll('.channel-card')) {
    const key = card.dataset.key;
    const dial = card.querySelector('.dial');
    const input = card.querySelector('.value-input');
    dial.addEventListener('pointerdown', event => {
      if (alignmentInProgress || event.button !== 0 || pointerDrag) return;
      event.preventDefault();
      // Match the demo's single-input-session behavior. A mouse drag takes
      // ownership immediately if it begins during an active trackpad gesture.
      nativeRotationGesture = null;
      lastPointerPosition = { x: event.clientX, y: event.clientY };
      pointerDrag = { key, dial, pointerId: event.pointerId, lastAngle: pointerAngle(event, dial) };
      dial.setPointerCapture(event.pointerId);
      dial.dataset.dragging = 'true';
    });
    dial.addEventListener('pointermove', event => {
      if (!pointerDrag || pointerDrag.dial !== dial || pointerDrag.pointerId !== event.pointerId) return;
      const angle = pointerAngle(event, dial);
      const delta = shortestAngle(angle - pointerDrag.lastAngle);
      pointerDrag.lastAngle = angle;
      applyRotationDelta(key, delta, true);
    });
    const endDrag = event => {
      if (!pointerDrag || pointerDrag.dial !== dial || pointerDrag.pointerId !== event.pointerId) return;
      pointerDrag = null;
      dial.dataset.dragging = 'false';
    };
    dial.addEventListener('pointerup', endDrag);
    dial.addEventListener('pointercancel', endDrag);
    dial.addEventListener('lostpointercapture', endDrag);
    dial.addEventListener('keydown', event => {
      if (alignmentInProgress) return;
      if (!['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      let next = config[key];
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = 100;
      else next += (event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : -1);
      setValue(key, clampValue(next), true);
    });
    input.addEventListener('keydown', event => {
      if (alignmentInProgress) return;
      if (event.key === 'Enter') { event.preventDefault(); commitInput(key, input); input.blur(); }
      if (event.key === 'Escape') { input.value = config[key].toFixed(1); input.blur(); }
    });
    input.addEventListener('blur', () => commitInput(key, input));
  }
}
function pointerAngle(event, dial) {
  const rect = dial.getBoundingClientRect();
  return Math.atan2(event.clientY - (rect.top + rect.height / 2), event.clientX - (rect.left + rect.width / 2)) * 180 / Math.PI;
}
function shortestAngle(delta) {
  return ((delta + 180) % 360 + 360) % 360 - 180;
}
function applyRotationDelta(key, degrees, commit) {
  if (!Number.isFinite(degrees) || Math.abs(degrees) < 0.001) return;
  const raw = rotationRawValues[key] ?? config[key];
  const nextRaw = Math.max(0, Math.min(100, raw + degrees / 270 * 100));
  rotationRawValues[key] = nextRaw;
  const nextValue = clampValue(nextRaw);
  if (nextValue !== config[key]) setValue(key, nextValue, commit, true);
}
function paintValue(key) {
  const card = controlsElement.querySelector(`[data-key="${key}"]`);
  if (!card) return;
  const value = config[key];
  card.querySelector('.dial').style.setProperty('--angle', `${-135 + value * 2.7}deg`);
  card.querySelector('.dial').setAttribute('aria-valuenow', String(value));
  const input = card.querySelector('.value-input');
  if (document.activeElement !== input) input.value = value.toFixed(1);
}
function setValue(key, value, commit, preserveRotationRaw = false) {
  if (value === null) return;
  if (!preserveRotationRaw) rotationRawValues[key] = value;
  config[key] = value; paintValue(key);
  renderOutputColor();
  if (commit) queueConfigSave();
}
function commitInput(key, input) {
  const value = clampValue(input.value);
  if (value === null) { input.value = config[key].toFixed(1); return; }
  setValue(key, value, true);
}

const keyboardAdjustments = {
  KeyQ: ['yellow', 1], KeyA: ['yellow', -1],
  KeyW: ['magenta', 1], KeyS: ['magenta', -1],
  KeyE: ['cyan', 1], KeyD: ['cyan', -1],
  KeyR: ['brightness', 1], KeyF: ['brightness', -1],
};
const rotationDigitTargets = {
  Digit1: 'yellow', Numpad1: 'yellow',
  Digit2: 'magenta', Numpad2: 'magenta',
  Digit3: 'cyan', Numpad3: 'cyan',
  Digit4: 'brightness', Numpad4: 'brightness',
};
function isEditingTarget(target) {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
}
function channelAtPoint(x, y) {
  const element = document.elementFromPoint(x, y);
  return element instanceof Element ? element.closest('.channel-card')?.dataset.key || null : null;
}
function heldRotationTarget() {
  let latest = null;
  for (const value of heldRotationKeys.values()) {
    if (!latest || value.sequence > latest.sequence) latest = value;
  }
  return latest?.key || null;
}
function resolveGestureChannel(event) {
  const pointerChannel = lastPointerPosition
    ? channelAtPoint(lastPointerPosition.x, lastPointerPosition.y)
    : null;
  return pointerChannel || (event.target instanceof Element ? event.target.closest('.channel-card')?.dataset.key : null) || heldRotationTarget();
}
document.addEventListener('pointermove', event => {
  lastPointerPosition = { x: event.clientX, y: event.clientY };
}, { passive: true });
document.addEventListener('pointerout', event => {
  if (!event.relatedTarget) lastPointerPosition = null;
}, { passive: true });
document.addEventListener('keydown', event => {
  if (alignmentInProgress || !document.hasFocus() || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || isEditingTarget(event.target)) return;
  const key = rotationDigitTargets[event.code];
  if (!key) return;
  event.preventDefault();
  if (!heldRotationKeys.has(event.code)) {
    heldRotationKeys.set(event.code, { key, sequence: ++heldRotationSequence });
  }
});
document.addEventListener('keyup', event => { heldRotationKeys.delete(event.code); });
window.addEventListener('blur', () => {
  heldRotationKeys.clear();
  nativeRotationGesture = null;
  if (pointerDrag) {
    pointerDrag.dial.dataset.dragging = 'false';
    pointerDrag = null;
  }
});
document.addEventListener('gesturestart', event => {
  if (alignmentInProgress) return;
  if (pointerDrag || nativeRotationGesture) return;
  const key = resolveGestureChannel(event);
  if (!key) return;
  if (event.cancelable) event.preventDefault();
  nativeRotationGesture = { key, lastRotation: Number(event.rotation) || 0 };
}, { capture: true, passive: false });
document.addEventListener('gesturechange', event => {
  if (alignmentInProgress || !nativeRotationGesture) return;
  if (event.cancelable) event.preventDefault();
  const rotation = Number(event.rotation);
  if (!Number.isFinite(rotation)) return;
  const delta = rotation - nativeRotationGesture.lastRotation;
  nativeRotationGesture.lastRotation = rotation;
  applyRotationDelta(nativeRotationGesture.key, delta, true);
}, { capture: true, passive: false });
document.addEventListener('gestureend', event => {
  if (!nativeRotationGesture) return;
  if (event.cancelable) event.preventDefault();
  const rotation = Number(event.rotation);
  if (Number.isFinite(rotation)) {
    const delta = rotation - nativeRotationGesture.lastRotation;
    applyRotationDelta(nativeRotationGesture.key, delta, true);
  }
  nativeRotationGesture = null;
}, { capture: true, passive: false });
document.addEventListener('keydown', event => {
  if (alignmentInProgress) return;
  if (!document.hasFocus() || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (isEditingTarget(event.target)) return;
  const adjustment = keyboardAdjustments[event.code];
  if (!adjustment) return;
  event.preventDefault();
  const [key, direction] = adjustment;
  const step = event.shiftKey ? 5 : 1;
  setValue(key, clampValue(config[key] + direction * step), true);
});

function queueConfigSave() {
  clearTimeout(configTimer);
  const delay = Math.max(0, 100 - (Date.now() - lastConfigSaveAt));
  configTimer = setTimeout(async () => {
    lastConfigSaveAt = Date.now();
    try { await api('/api/config', { method: 'POST', body: JSON.stringify({ config: { ...config } }) }); }
    catch (error) { showToast(`同步失败：${error.message}`); }
  }, delay);
}

function applyState(state) {
  if (state.config) {
    for (const key of Object.keys(config)) {
      const value = clampValue(state.config[key]);
      if (value !== null) {
        if (value !== config[key]) rotationRawValues[key] = value;
        config[key] = value;
      }
      paintValue(key);
    }
    renderOutputColor();
  }
  if (state.presets) {
    const nextSignature = JSON.stringify(state.presets);
    presets = state.presets;
    if (nextSignature !== presetSignature) { presetSignature = nextSignature; renderPresets(); }
  }
  if (state.device) { status = state.device; renderDeviceStatus(); }
  if (state.videoSource?.baseUrl) {
    const nextBaseUrl = state.videoSource.baseUrl.replace(/\/+$/, '');
    if (nextBaseUrl !== videoSource.baseUrl) {
      videoSource.baseUrl = nextBaseUrl;
      document.getElementById('videoSourceAddress').value = nextBaseUrl;
      renderVideoStatus({ connected: false, streaming: false });
      videoCapabilitiesForUrl = '';
      videoCapabilities = { streamStart: false, streamStop: false };
      if (videoPageInitialized) refreshVideoStatus({ autoStart: true });
    }
  }
}

function videoEndpoint(pathname) {
  return `${videoSource.baseUrl.replace(/\/+$/, '')}${pathname}`;
}
function setVideoConnectionText(text) {
  document.getElementById('videoConnectionStatus').textContent = text;
}
async function fetchVideoJson(pathname, options = {}) {
  const { timeout = 2200, ...requestOptions } = options;
  const response = await fetch(videoEndpoint(pathname), {
    ...requestOptions,
    mode: 'cors',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}
function updateVideoControls() {
  const button = document.getElementById('videoLiveToggle');
  const streamWanted = typeof videoStatus.streamWanted === 'boolean' ? videoStatus.streamWanted : videoStatus.streaming;
  const action = streamWanted ? 'stop' : 'start';
  const available = action === 'start' ? videoCapabilities.streamStart : videoCapabilities.streamStop;
  button.disabled = alignmentInProgress || !videoStatus.connected || !available || streamActionInFlight;
  button.classList.toggle('active', streamWanted);
  button.setAttribute('aria-pressed', String(streamWanted));
  button.textContent = streamActionInFlight
    ? (action === 'start' ? '正在开启…' : '正在关闭…')
    : !videoStatus.connected ? 'EOS 未连接'
      : !available ? '实时画面接口不可用'
        : streamWanted ? '关闭实时画面' : '开启实时画面';
  updateAutoAlignButton();
}
async function inspectVideoCapabilities(statusBody) {
  let advertised = null;
  try {
    const payload = await fetchVideoJson('/api/capabilities');
    advertised = payload.capabilities || payload;
  } catch {
    // Older bridges can still advertise stream controls through streamWanted.
  }

  const stream = advertised?.stream;
  const statusAdvertisesStream = typeof statusBody.streamWanted === 'boolean';
  videoCapabilities.streamStart = typeof stream?.start === 'boolean' ? stream.start : statusAdvertisesStream;
  videoCapabilities.streamStop = typeof stream?.stop === 'boolean' ? stream.stop : statusAdvertisesStream;

  try {
    const payload = await fetchVideoJson('/api/processing');
    updateProcessingState(payload.processing || {});
  } catch {
    processingState.invert = false;
  }
  if (statusBody.processing) updateProcessingState(statusBody.processing);
  videoCapabilitiesForUrl = videoSource.baseUrl;
  updateVideoControls();
}
function updateProcessingState(nextProcessing) {
  if (typeof nextProcessing.invert === 'boolean') processingState.invert = nextProcessing.invert;
}
function renderVideoStatus(nextStatus) {
  const wasStreaming = videoStatus.streaming;
  videoStatus = { ...videoStatus, ...nextStatus, connected: !!nextStatus.connected, streaming: !!nextStatus.streaming };
  const framesThisStream = Number(videoStatus.framesThisStream);
  const totalFrames = Number(videoStatus.frameCount);
  let hasVideoFrames = true;
  if (Number.isFinite(framesThisStream)) hasVideoFrames = framesThisStream > 0;
  else if (Number.isFinite(totalFrames)) hasVideoFrames = totalFrames > 0;
  else if (videoStatus.lastFrameAt) hasVideoFrames = true;
  const streamWanted = typeof videoStatus.streamWanted === 'boolean' ? videoStatus.streamWanted : videoStatus.streaming;
  const badge = document.getElementById('videoSourceBadge');
  badge.innerHTML = `<i></i> ${videoStatus.connected ? 'EOS ONLINE' : 'EOS OFFLINE'}`;
  badge.classList.toggle('source-online', videoStatus.connected);
  const summaryState = document.getElementById('previewSectionState');
  summaryState.textContent = !videoStatus.connected
    ? '相机服务未连接'
    : streamWanted
      ? (videoStatus.streamStarting || videoStatus.streamRetryScheduled
        ? '实时取景请求中 · 等待相机帧'
        : videoStatus.streaming && hasVideoFrames ? '实时画面运行中' : '实时取景已启动 · 等待相机帧')
      : '服务在线 · 当前无画面';
  if (videoStatus.streaming) {
    const streamUrl = videoEndpoint('/stream.mjpg');
    const currentUrl = previewVideo.dataset.streamUrl;
    if (!currentUrl || !currentUrl.startsWith(streamUrl)) {
      previewVideo.crossOrigin = 'anonymous';
      previewVideo.dataset.streamUrl = `${streamUrl}?ts=${Date.now()}`;
      previewVideo.src = previewVideo.dataset.streamUrl;
    }
    previewVideo.classList.toggle('active', hasVideoFrames);
    const resolution = videoStatus.width && videoStatus.height ? `${videoStatus.width} × ${videoStatus.height} · LIVE` : 'VIDEO LIVE';
    document.querySelector('.frame-meta span:last-child').textContent = hasVideoFrames ? resolution : 'NO FRAME';
    document.getElementById('previewFrameMeta').textContent = hasVideoFrames ? resolution : '实时取景已启动 · 等待相机帧';
    document.getElementById('previewEmptyTitle').textContent = videoStatus.streamStarting ? '正在连接实时画面' : '等待相机视频帧';
    document.getElementById('previewEmptyCaption').textContent = hasVideoFrames
      ? 'EOS bridge 在线，画面到达后将在此显示'
      : 'EOS bridge 在线，但相机暂时没有输出视频帧';
    document.getElementById('sampleCaption').textContent = hasVideoFrames
      ? '对当前视频选区逐列取样并异步计算 RGB 波形，每 0.2 秒更新。'
      : '实时取景已启动，等待相机输出画面。选区当前取样来自预览底色。';
    setVideoConnectionText(videoStatus.streamStarting
      ? '视频流启动中…'
      : hasVideoFrames ? 'MJPEG 画面已连接' : '实时取景已启动，等待相机视频帧');
  } else {
    if (wasStreaming || previewVideo.dataset.streamUrl) {
      previewVideo.removeAttribute('src');
      delete previewVideo.dataset.streamUrl;
      previewVideo.classList.remove('active');
    }
    document.querySelector('.frame-meta span:last-child').textContent = 'NO SIGNAL';
    document.getElementById('previewFrameMeta').textContent = videoStatus.connected
      ? (streamWanted ? '实时取景已请求 · 等待相机帧' : 'EOS 在线 · 画面已关闭')
      : 'EOS 服务未连接';
    document.getElementById('previewEmptyTitle').textContent = videoStatus.connected
      ? (streamWanted ? '等待相机视频帧' : '实时画面已关闭')
      : 'EOS bridge 未连接';
    document.getElementById('previewEmptyCaption').textContent = videoStatus.connected
      ? (streamWanted ? 'EOS bridge 在线，但相机暂时没有输出视频帧' : '实时画面已关闭，可从上方重新开启')
      : '展开后可检查连接地址与服务状态';
    document.getElementById('sampleCaption').textContent = streamWanted
      ? '实时取景已请求，等待相机输出画面。选区当前取样来自预览底色。'
      : '当前未接入视频流，取样值来自预览底色。接入画面后每 0.2 秒异步更新。';
    const errorSummary = String(videoStatus.lastError || '').trim().split('\n')[0].slice(0, 90);
    setVideoConnectionText(videoStatus.connected
      ? (streamWanted ? '实时取景已请求，等待相机视频帧' : errorSummary ? `服务在线 · ${errorSummary}` : 'EOS bridge 已连接，实时画面已关闭')
      : '无法连接 EOS bridge');
  }
  if (videoStatus.processing) updateProcessingState(videoStatus.processing);
  updateVideoControls();
}
async function refreshVideoStatus({ autoStart = false } = {}) {
  if (videoStatusInFlight || !videoSource.baseUrl) return;
  videoStatusInFlight = true;
  try {
    const body = await fetchVideoJson('/api/status', { timeout: 1600 });
    renderVideoStatus({ connected: true, ...body });
    if (videoCapabilitiesForUrl !== videoSource.baseUrl) await inspectVideoCapabilities(body);
    const firstCheck = !videoPageInitialized;
    if (firstCheck) {
      videoPageInitialized = true;
      if (!previewTouchedByUser) previewSection.open = true;
    }
    const streamWanted = typeof videoStatus.streamWanted === 'boolean' ? videoStatus.streamWanted : videoStatus.streaming;
    if ((firstCheck || autoStart) && videoCapabilities.streamStart && !streamWanted) {
      await performStreamAction('start', { silent: true });
    }
  } catch (error) {
    renderVideoStatus({ connected: false, streaming: false });
    setVideoConnectionText(`连接失败 · ${error.message}`);
    if (!videoPageInitialized) {
      videoPageInitialized = true;
      if (!previewTouchedByUser) previewSection.open = false;
      document.getElementById('previewSectionState').textContent = '默认折叠 · 服务未连接';
    }
  } finally {
    videoStatusInFlight = false;
  }
}
async function saveVideoSource() {
  const address = document.getElementById('videoSourceAddress').value.trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(address); } catch { showToast('请输入有效的视频源地址'); return; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    showToast('视频源地址需为 HTTP 或 HTTPS 基础地址');
    return;
  }
  try {
    const result = await api('/api/video-source', { method: 'POST', body: JSON.stringify({ baseUrl: parsed.href.replace(/\/+$/, '') }) });
    const wasStreaming = videoStatus.streaming;
    videoSource.baseUrl = result.videoSource.baseUrl;
    document.getElementById('videoSourceAddress').value = videoSource.baseUrl;
    if (wasStreaming) {
      previewVideo.removeAttribute('src');
      delete previewVideo.dataset.streamUrl;
    }
    renderVideoStatus({ connected: false, streaming: false });
    videoCapabilitiesForUrl = '';
    videoCapabilities = { streamStart: false, streamStop: false };
    setVideoConnectionText('地址已保存，正在连接…');
    await refreshVideoStatus({ autoStart: true });
  } catch (error) {
    setVideoConnectionText(`保存失败 · ${error.message}`);
    showToast(`保存视频源失败：${error.message}`);
  }
}
async function performStreamAction(action, { silent = false } = {}) {
  if (!videoStatus.connected || streamActionInFlight) return false;
  streamActionInFlight = true;
  updateVideoControls();
  try {
    const response = await fetch(videoEndpoint(`/api/stream/${action}`), { method: 'POST', mode: 'cors', cache: 'no-store', signal: AbortSignal.timeout(30000) });
    const body = await response.json().catch(() => ({}));
    if (response.status === 404 || response.status === 405) {
      videoCapabilities[action === 'start' ? 'streamStart' : 'streamStop'] = false;
      updateVideoControls();
      setVideoConnectionText(`${action === 'start' ? '启动' : '停止'}实时画面的接口不存在`);
      if (!silent) showToast('EOS bridge 未提供对应的实时画面接口');
      return false;
    }
    if (body.status) renderVideoStatus({ connected: true, ...body.status });
    if (!response.ok) {
      const message = body.error || `HTTP ${response.status}`;
      setVideoConnectionText(`实时画面${action === 'start' ? '启动' : '关闭'}未完成 · ${message}`);
      if (!silent) showToast(`实时画面操作失败：${message}`);
      return false;
    }
    videoCapabilities[action === 'start' ? 'streamStart' : 'streamStop'] = true;
    return true;
  } catch (error) {
    setVideoConnectionText(`实时画面开关失败 · ${error.message}`);
    if (!silent) showToast(`视频画面切换失败：${error.message}`);
    return false;
  } finally {
    streamActionInFlight = false;
    updateVideoControls();
  }
}
async function toggleVideoLiveView() {
  const streamWanted = typeof videoStatus.streamWanted === 'boolean' ? videoStatus.streamWanted : videoStatus.streaming;
  const action = streamWanted ? 'stop' : 'start';
  const available = action === 'start' ? videoCapabilities.streamStart : videoCapabilities.streamStop;
  if (!videoStatus.connected || !available) return;
  await performStreamAction(action);
}
function composeOutputRgb(source = config) {
  return {
    r: Math.round(255 * (1 - clampValue(source.cyan ?? 0) / 100)),
    g: Math.round(255 * (1 - clampValue(source.magenta ?? 0) / 100)),
    b: Math.round(255 * (1 - clampValue(source.yellow ?? 0) / 100)),
  };
}
function rgbHex(rgb) {
  return `#${[rgb.r, rgb.g, rgb.b].map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
function renderOutputColor() {
  const rgb = composeOutputRgb();
  const hex = rgbHex(rgb);
  document.getElementById('outputSwatch').style.backgroundColor = hex;
  document.getElementById('outputHex').textContent = hex;
  document.getElementById('outputRgb').textContent = `R ${rgb.r}　G ${rgb.g}　B ${rgb.b}`;
  drawWaveform(document.getElementById('outputWaveform'), rgb);
}
function drawWaveform(canvas, rgb, traces = null) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const scale = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * scale));
  const height = Math.max(1, Math.round(rect.height * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d');
  context.setTransform(scale, 0, 0, scale, 0, 0);
  const w = rect.width;
  const h = rect.height;
  context.clearRect(0, 0, w, h);
  context.fillStyle = '#101311';
  context.fillRect(0, 0, w, h);

  const left = 24;
  const right = w - 7;
  const top = 7;
  const bottom = h - 8;
  context.lineWidth = 1;
  context.strokeStyle = 'rgba(151,164,153,.14)';
  context.fillStyle = '#647067';
  context.font = '7px monospace';
  context.textAlign = 'left';
  for (const value of [0, 64, 128, 192, 255]) {
    const y = bottom - value / 255 * (bottom - top);
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    if (value === 0 || value === 128 || value === 255) context.fillText(String(value), 3, Math.min(h - 2, y + 3));
  }
  for (let i = 1; i < 8; i++) {
    const x = left + (right - left) * i / 8;
    context.beginPath();
    context.moveTo(x, top);
    context.lineTo(x, bottom);
    context.stroke();
  }
  for (const [key, color] of [['r', '#fa6565'], ['g', '#76d994'], ['b', '#6da8ff']]) {
    context.strokeStyle = color;
    context.lineWidth = 1.4;
    const values = traces?.[key]?.length ? traces[key] : [rgb[key], rgb[key]];
    context.beginPath();
    values.forEach((value, index) => {
      const x = left + (right - left) * index / Math.max(1, values.length - 1);
      const y = bottom - value / 255 * (bottom - top);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();
  }
}

function normalizedPoint(event) {
  const bounds = previewFrame.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  };
}
function updateRegionRectangle() {
  const rectangle = document.getElementById('samplingRectangle');
  if (!selectedRegion || selectedRegion.width <= 0 || selectedRegion.height <= 0) {
    rectangle.style.display = 'none';
    return;
  }
  rectangle.style.display = 'block';
  rectangle.style.left = `${selectedRegion.x * 100}%`;
  rectangle.style.top = `${selectedRegion.y * 100}%`;
  rectangle.style.width = `${selectedRegion.width * 100}%`;
  rectangle.style.height = `${selectedRegion.height * 100}%`;
}
function setSelectionMode(active) {
  selectionMode = active;
  const button = document.getElementById('sampleRegionButton');
  button.classList.toggle('active', active);
  button.textContent = active ? '拖动绘制区域' : (selectedRegion ? '重新选择区域' : '添加采样区域');
  previewFrame.classList.toggle('selecting', active);
  if (active) document.getElementById('sampleStatus').textContent = '拖动鼠标框选区域';
  updateAutoAlignButton();
}
function drawPreviewSampleSource() {
  const width = 128;
  const height = 128;
  if (sampleSource.width !== width) sampleSource.width = width;
  if (sampleSource.height !== height) sampleSource.height = height;
  const context = sampleSource.getContext('2d', { willReadFrequently: false });
  context.fillStyle = '#090b0a';
  context.fillRect(0, 0, width, height);
  sampleContainsVideo = false;
  if (selectedRegion && videoStatus.streaming && previewVideo.complete && previewVideo.naturalWidth > 0) {
    const frameWidth = Math.max(1, previewFrame.clientWidth);
    const frameHeight = Math.max(1, previewFrame.clientHeight);
    const regionLeft = selectedRegion.x * frameWidth;
    const regionTop = selectedRegion.y * frameHeight;
    const regionWidth = Math.max(1, selectedRegion.width * frameWidth);
    const regionHeight = Math.max(1, selectedRegion.height * frameHeight);
    const scale = Math.min(frameWidth / previewVideo.naturalWidth, frameHeight / previewVideo.naturalHeight);
    const displayedWidth = previewVideo.naturalWidth * scale;
    const displayedHeight = previewVideo.naturalHeight * scale;
    const videoLeft = (frameWidth - displayedWidth) / 2;
    const videoTop = (frameHeight - displayedHeight) / 2;
    const clipLeft = Math.max(regionLeft, videoLeft);
    const clipTop = Math.max(regionTop, videoTop);
    const clipRight = Math.min(regionLeft + regionWidth, videoLeft + displayedWidth);
    const clipBottom = Math.min(regionTop + regionHeight, videoTop + displayedHeight);
    if (clipRight > clipLeft && clipBottom > clipTop) {
      const sourceX = (clipLeft - videoLeft) / scale;
      const sourceY = (clipTop - videoTop) / scale;
      const sourceWidth = (clipRight - clipLeft) / scale;
      const sourceHeight = (clipBottom - clipTop) / scale;
      context.drawImage(previewVideo, sourceX, sourceY, sourceWidth, sourceHeight,
        0, 0, width, height);
      sampleContainsVideo = true;
    }
    previewVideo.classList.add('active');
    document.querySelector('.frame-meta span:last-child').textContent = 'VIDEO LIVE';
  } else {
    previewVideo.classList.remove('active');
    document.querySelector('.frame-meta span:last-child').textContent = 'NO SIGNAL';
  }
}
function renderSampleColor(rgb, fromVideo, traces, sequence) {
  const sample = { ...rgb, fromVideo: !!fromVideo, sequence, timestamp: performance.now() };
  latestSample = sample;
  sampleHistory.push(sample);
  if (sampleHistory.length > 30) sampleHistory.splice(0, sampleHistory.length - 30);
  const hex = rgbHex(rgb);
  document.getElementById('sampleSwatch').style.backgroundColor = hex;
  document.getElementById('sampleHex').textContent = hex;
  document.getElementById('sampleRgb').textContent = `R ${rgb.r}　G ${rgb.g}　B ${rgb.b}`;
  document.getElementById('sampleStatus').textContent = fromVideo ? '视频取样 · 5Hz' : '背景取样 · 5Hz';
  drawWaveform(document.getElementById('sampleWaveform'), rgb, traces);
  updateAutoAlignButton();
}
function updateAutoAlignButton() {
  const button = document.getElementById('autoAlignButton');
  if (!button) return;
  const freshVideoSample = latestSample?.fromVideo && performance.now() - latestSample.timestamp < 1400;
  let reason = '';
  if (alignmentInProgress) reason = '正在自动对齐';
  else if (!previewSection.open) reason = '请先展开实时画面';
  else if (selectionMode) reason = '请先完成采样区域选择';
  else if (!selectedRegion) reason = '请先添加采样区域';
  else if (!sampleWorker) reason = '当前浏览器不支持后台采样';
  else if (!status.connected) reason = '请先连接 Android 设备';
  else if (!videoStatus.streaming || !previewVideo.complete || previewVideo.naturalWidth < 1) reason = '请先开启并等待真实视频画面';
  else if (processingState.invert) reason = '请先关闭相机反相模式';
  else if (!freshVideoSample) reason = '正在等待新鲜的视频采样';
  button.disabled = !!reason;
  button.title = reason || '按视频采样自动校准 Y/M/C 与 Android 显示亮度';
  button.textContent = alignmentInProgress ? '正在对齐…' : '自动对齐光源';
}
function setAlignmentControlsLocked(locked) {
  controlsElement.classList.toggle('aligning', locked);
  for (const card of controlsElement.querySelectorAll('.channel-card')) {
    card.querySelector('.dial').tabIndex = locked ? -1 : 0;
    card.querySelector('.value-input').disabled = locked;
  }
  const actionElements = [
    document.getElementById('sampleRegionButton'),
    document.getElementById('videoLiveToggle'),
    document.getElementById('addPreset'),
    ...document.querySelectorAll('.presets-panel input, .presets-panel button'),
  ];
  for (const element of actionElements) {
    if (!element) continue;
    if (locked) {
      if (element.dataset.autoAlignWasDisabled === undefined) {
        element.dataset.autoAlignWasDisabled = String(element.disabled);
      }
      element.disabled = true;
    } else if (element.dataset.autoAlignWasDisabled !== undefined) {
      element.disabled = element.dataset.autoAlignWasDisabled === 'true';
      delete element.dataset.autoAlignWasDisabled;
    }
  }
}
function sleep(milliseconds) {
  return new Promise(resolve => window.setTimeout(resolve, milliseconds));
}
async function waitForFreshSample(afterTimestamp, count = 3, timeout = 12000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (!previewSection.open) throw new Error('实时画面面板已折叠');
    if (!status.connected) throw new Error('Android 设备已断开');
    if (processingState.invert) throw new Error('相机反相模式已开启');
    const fresh = sampleHistory.filter(sample => sample.fromVideo && sample.timestamp >= afterTimestamp);
    if (fresh.length >= count) return ALIGNMENT.medianRgb(fresh.slice(-count));
    await sleep(100);
  }
  throw new Error(videoStatus.streaming ? '等待新的视频采样超时' : '相机画面断开，等待恢复超时');
}
async function applyAlignmentConfig(patch) {
  const next = {};
  for (const key of Object.keys(config)) next[key] = clampValue(patch[key] ?? config[key]);
  clearTimeout(configTimer);
  configTimer = null;
  for (const key of Object.keys(config)) setValue(key, next[key], false);
  await api('/api/config', { method: 'POST', body: JSON.stringify({ config: next }) });
  return next;
}
async function applyAndMeasureAlignment(patch) {
  await applyAlignmentConfig(patch);
  return waitForFreshSample(performance.now() + ALIGNMENT_SETTLE_MS, 3);
}
function baselineIsUsable(rgb) {
  return Math.min(rgb.r, rgb.g, rgb.b) > 5 && Math.max(rgb.r, rgb.g, rgb.b) <= 245;
}
async function findBrightestUsableBaseline(sample) {
  if (baselineIsUsable(sample)) return { brightness: config.brightness, rgb: sample };
  if (Math.min(sample.r, sample.g, sample.b) <= 5) throw new Error('采样画面过暗，无法可靠校准');

  // The brightness range can contain both a too-dark and an overexposed end.
  // Bisect toward the highest measurable value, treating dark candidates as
  // the lower bound and clipped candidates as the upper bound.
  let lowerBrightness = 0;
  let upperBrightness = 100;
  let safeBrightness = null;
  let safeSample = null;
  for (let iteration = 0; iteration < 11; iteration += 1) {
    const candidateBrightness = Math.round((lowerBrightness + upperBrightness) * 5) / 10;
    if (candidateBrightness <= lowerBrightness || candidateBrightness >= upperBrightness) break;
    const candidate = await applyAndMeasureAlignment({ brightness: candidateBrightness, yellow: 0, magenta: 0, cyan: 0 });
    if (Math.max(candidate.r, candidate.g, candidate.b) > 245) {
      upperBrightness = candidateBrightness;
    } else {
      lowerBrightness = candidateBrightness;
      if (baselineIsUsable(candidate)) {
        safeBrightness = candidateBrightness;
        safeSample = candidate;
      }
    }
    if (upperBrightness - lowerBrightness <= 0.1) break;
  }
  if (safeBrightness === null || !safeSample) throw new Error('无法找到不过暗且未过曝的采样亮度');
  return { brightness: safeBrightness, rgb: safeSample };
}
async function runAutomaticAlignment() {
  if (alignmentInProgress) return;
  updateAutoAlignButton();
  if (document.getElementById('autoAlignButton').disabled) {
    showToast('请开启实时画面并选择有效采样区域');
    return;
  }

  const originalConfig = { ...config };
  let bestConfig = null;
  let bestRgb = null;
  const statusElement = document.getElementById('autoAlignStatus');
  alignmentInProgress = true;
  nativeRotationGesture = null;
  setAlignmentControlsLocked(true);
  updateAutoAlignButton();
  document.activeElement?.blur?.();
  clearTimeout(configTimer);
  configTimer = null;

  try {
    statusElement.textContent = '正在设定白光基准并稳定采样…';
    let baseline = await applyAndMeasureAlignment({ brightness: 100, yellow: 0, magenta: 0, cyan: 0 });
    const brightnessResult = await findBrightestUsableBaseline(baseline);
    baseline = brightnessResult.rgb;
    const solution = ALIGNMENT.deriveFilters(baseline);
    if (!solution) throw new Error('无法从采样值计算滤色参数');

    bestConfig = {
      ...config,
      brightness: brightnessResult.brightness,
      yellow: 0,
      magenta: 0,
      cyan: 0,
    };
    bestRgb = baseline;
    let candidateConfig = { ...bestConfig, ...solution.filters };
    statusElement.textContent = `基准 RGB ${baseline.r}/${baseline.g}/${baseline.b}，正在按最小 YMC 解校准…`;

    let measured = await applyAndMeasureAlignment(candidateConfig);
    if (ALIGNMENT.isBetterCandidate(measured, candidateConfig, bestRgb, bestConfig)) {
      bestConfig = { ...candidateConfig };
      bestRgb = measured;
    }
    let aligned = ALIGNMENT.isAligned(measured);

    for (let attempt = 1; !aligned && attempt <= 10; attempt += 1) {
      statusElement.textContent = `正在校正 ${attempt}/10 · RGB ${measured.r}/${measured.g}/${measured.b}`;
      const nextFilters = ALIGNMENT.correctFilters(measured, candidateConfig, solution.filterTarget);
      if (nextFilters.yellow === candidateConfig.yellow
        && nextFilters.magenta === candidateConfig.magenta
        && nextFilters.cyan === candidateConfig.cyan) break;
      candidateConfig = { ...candidateConfig, ...nextFilters };
      measured = await applyAndMeasureAlignment(candidateConfig);
      if (ALIGNMENT.isBetterCandidate(measured, candidateConfig, bestRgb, bestConfig)) {
        bestConfig = { ...candidateConfig };
        bestRgb = measured;
      }
      aligned = ALIGNMENT.isAligned(measured);
    }

    if (!aligned && bestConfig) {
      candidateConfig = await applyAlignmentConfig(bestConfig);
      measured = await waitForFreshSample(performance.now() + ALIGNMENT_SETTLE_MS, 3);
      aligned = ALIGNMENT.isAligned(measured);
    }
    if (aligned) {
      const filters = `Y ${config.yellow.toFixed(1)} · M ${config.magenta.toFixed(1)} · C ${config.cyan.toFixed(1)}`;
      statusElement.textContent = `已对齐 ±1 · RGB ${measured.r}/${measured.g}/${measured.b} · ${filters} · 亮度 ${config.brightness.toFixed(1)}%`;
      showToast('自动对齐完成，配置已同步至 Android');
    } else {
      statusElement.textContent = `未达到 ±1 容差，保留最近结果 RGB ${measured.r}/${measured.g}/${measured.b}`;
      showToast('采样仍有偏差，已保留最接近的算法结果');
    }
  } catch (error) {
    try {
      await applyAlignmentConfig(originalConfig);
    } catch (restoreError) {
      console.error('Unable to restore light config after alignment failure', restoreError);
    }
    statusElement.textContent = `自动对齐失败 · ${error.message}`;
    showToast(`自动对齐失败：${error.message}`);
  } finally {
    alignmentInProgress = false;
    setAlignmentControlsLocked(false);
    updateVideoControls();
    updateAutoAlignButton();
  }
}
function startRegionSampling() {
  if (!previewSection.open || !selectedRegion || samplingInFlight || !sampleWorker) return;
  samplingInFlight = true;
  try {
    drawPreviewSampleSource();
    samplingSourceWasVideo = sampleContainsVideo;
    samplingSourceRevision = sampleRegionRevision;
    const sequence = ++sampleSequence;
    createImageBitmap(sampleSource).then(bitmap => {
      sampleWorker.postMessage({ bitmap, region: { x: 0, y: 0, width: 1, height: 1 }, sequence }, [bitmap]);
    }).catch(error => {
      samplingInFlight = false;
      console.error('Unable to capture preview sample', error);
    });
  } catch (error) {
    samplingInFlight = false;
    console.error('Unable to prepare preview sample', error);
  }
}
function setupRegionSampling() {
  document.getElementById('sampleRegionButton').addEventListener('click', () => setSelectionMode(!selectionMode));
  document.getElementById('autoAlignButton').addEventListener('click', runAutomaticAlignment);
  previewFrame.addEventListener('pointerdown', event => {
    if (!selectionMode || event.button !== 0) return;
    event.preventDefault();
    regionStart = normalizedPoint(event);
    selectedRegion = { x: regionStart.x, y: regionStart.y, width: 0, height: 0 };
    previewFrame.setPointerCapture(event.pointerId);
    updateRegionRectangle();
  });
  previewFrame.addEventListener('pointermove', event => {
    if (!selectionMode || !regionStart) return;
    const point = normalizedPoint(event);
    selectedRegion = {
      x: Math.min(regionStart.x, point.x),
      y: Math.min(regionStart.y, point.y),
      width: Math.abs(point.x - regionStart.x),
      height: Math.abs(point.y - regionStart.y),
    };
    updateRegionRectangle();
  });
  const finishSelection = () => {
    if (!regionStart) return;
    regionStart = null;
    sampleRegionRevision += 1;
    latestSample = null;
    sampleHistory.length = 0;
    if (!selectedRegion || selectedRegion.width < .005 || selectedRegion.height < .005) {
      selectedRegion = null;
      updateRegionRectangle();
      document.getElementById('sampleStatus').textContent = '区域太小，请重新框选';
      setSelectionMode(true);
      updateAutoAlignButton();
      return;
    }
    updateRegionRectangle();
    document.getElementById('sampleStatus').textContent = '正在取样';
    setSelectionMode(false);
    updateAutoAlignButton();
  };
  previewFrame.addEventListener('pointerup', finishSelection);
  previewFrame.addEventListener('pointercancel', finishSelection);
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    sampleWorker = new Worker('/sample-worker.js');
    sampleWorker.onmessage = event => {
      samplingInFlight = false;
      if (samplingSourceRevision !== sampleRegionRevision) return;
      if (event.data.error) {
        document.getElementById('sampleStatus').textContent = '取样失败';
        return;
      }
      const fromVideo = samplingSourceWasVideo && videoStatus.streaming && previewVideo.complete && previewVideo.naturalWidth > 0;
      renderSampleColor({ r: event.data.r, g: event.data.g, b: event.data.b }, fromVideo, event.data.traces, event.data.sequence);
    };
    sampleWorker.onerror = error => {
      samplingInFlight = false;
      document.getElementById('sampleStatus').textContent = '后台采样不可用';
      console.error('Preview sample worker failed', error);
    };
    window.setInterval(startRegionSampling, 200);
  } else {
    document.getElementById('sampleStatus').textContent = '浏览器不支持后台采样';
  }
  updateAutoAlignButton();
  const resizeObserver = new ResizeObserver(() => {
    drawPreviewSampleSource();
    samplingSourceWasVideo = sampleContainsVideo;
    samplingSourceRevision = sampleRegionRevision;
    updateRegionRectangle();
    renderOutputColor();
  });
  resizeObserver.observe(previewFrame);
  previewVideo.addEventListener('load', drawPreviewSampleSource);
  previewVideo.addEventListener('error', () => {
    if (videoStatus.streaming) setVideoConnectionText('MJPEG 连接中断，正在检查实时画面…');
  });
}

function renderPresets() {
  const list = document.getElementById('presets');
  document.getElementById('presetCount').textContent = String(presets.length).padStart(2, '0');
  document.getElementById('noPresets').hidden = presets.length > 0;
  list.innerHTML = presets.map((preset, index) => `
    <article class="preset-row" data-id="${escapeHtml(preset.id)}">
      <span class="preset-number">${String(index + 1).padStart(2, '0')}</span>
      <input class="preset-name" aria-label="预设名称" value="${escapeHtml(preset.name)}" title="修改名称后按回车或移开焦点保存">
      <span class="preset-colors">${[['yellow', '#dfbd56'], ['magenta', '#e864b5'], ['cyan', '#5ccbc4']].map(([key, color]) => `<i style="--dot:${color}" title="${preset.config[key].toFixed(1)}%"></i>`).join('')}</span>
      <button class="load-button" type="button">加载</button>
      <button class="delete-button" type="button" aria-label="删除预设 ${escapeHtml(preset.name)}" title="删除预设">×</button>
    </article>`).join('');
  if (alignmentInProgress) {
    for (const element of list.querySelectorAll('input, button')) {
      element.dataset.autoAlignWasDisabled = 'false';
      element.disabled = true;
    }
  }
  for (const row of list.querySelectorAll('.preset-row')) {
    const id = row.dataset.id;
    const input = row.querySelector('.preset-name');
    const rename = async () => {
      if (alignmentInProgress) return;
      const preset = presets.find(item => item.id === id);
      const name = input.value.trim() || preset?.name || '新增预设';
      if (!preset || name === preset.name) { input.value = preset?.name || name; return; }
      try { await api(`/api/presets/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) }); showToast('预设名称已保存'); }
      catch (error) { showToast(`保存失败：${error.message}`); input.value = preset.name; }
    };
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); rename(); input.blur(); }
      if (event.key === 'Escape') { input.value = presets.find(p => p.id === id)?.name || ''; input.blur(); }
    });
    input.addEventListener('blur', rename);
    row.querySelector('.load-button').addEventListener('click', async () => {
      if (alignmentInProgress) return;
      try { await api(`/api/presets/${encodeURIComponent(id)}/load`, { method: 'POST' }); showToast('预设已加载并同步'); }
      catch (error) { showToast(`加载失败：${error.message}`); }
    });
    row.querySelector('.delete-button').addEventListener('click', async () => {
      if (alignmentInProgress) return;
      const preset = presets.find(p => p.id === id);
      if (!preset || !window.confirm(`确定删除预设“${preset.name}”吗？此操作无法撤销。`)) return;
      try { await api(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' }); showToast('预设已删除'); }
      catch (error) { showToast(`删除失败：${error.message}`); }
    });
  }
}

function renderDeviceStatus() {
  const element = document.getElementById('deviceStatus');
  element.classList.toggle('online', !!status.connected);
  element.classList.toggle('offline', !status.connected);
  document.getElementById('deviceLabel').textContent = status.connected ? 'Android 已连接' : 'Android 未连接';
  const lastSeen = status.lastSeen ? new Date(status.lastSeen).toLocaleTimeString('zh-CN', { hour12: false }) : null;
  document.getElementById('deviceDetail').textContent = status.connected
    ? `${status.model || '设备在线'}${lastSeen ? ` · ${lastSeen}` : ''}`
    : (lastSeen ? `上次心跳 ${lastSeen}` : '等待设备心跳');
}
let toastTimer;
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message; toast.classList.add('visible');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('visible'), 2300);
}

document.getElementById('addPreset').addEventListener('click', async () => {
  if (alignmentInProgress) return;
  const numbers = presets.map(p => Number((p.name.match(/^新增预设\s*(\d+)$/) || [])[1])).filter(Number.isFinite);
  const defaultName = `新增预设${Math.max(0, ...numbers) + 1}`;
  const requested = window.prompt('为当前参数设置预设名称', defaultName);
  if (requested === null) return;
  const name = requested.trim() || defaultName;
  try {
    await api('/api/presets', { method: 'POST', body: JSON.stringify({ name, config: { ...config } }) });
    showToast('当前参数已保存为预设');
  } catch (error) { showToast(`添加失败：${error.message}`); }
});
document.getElementById('videoSourceSettingsButton').addEventListener('click', () => {
  const panel = document.getElementById('videoSourceSettings');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) document.getElementById('videoSourceAddress').focus();
});
document.getElementById('saveVideoSource').addEventListener('click', saveVideoSource);
document.getElementById('videoSourceAddress').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); saveVideoSource(); }
});
document.getElementById('videoLiveToggle').addEventListener('click', toggleVideoLiveView);
previewSection.querySelector('summary').addEventListener('click', () => { previewTouchedByUser = true; });
previewSection.addEventListener('toggle', () => {
  updateAutoAlignButton();
  if (previewSection.open) {
    requestAnimationFrame(() => {
      drawPreviewSampleSource();
      updateRegionRectangle();
      renderOutputColor();
    });
  } else {
    regionStart = null;
    if (selectionMode) setSelectionMode(false);
  }
});
function updateClock() { document.getElementById('clock').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false }); }
buildControls(); renderOutputColor(); setupRegionSampling();
document.getElementById('videoSourceAddress').value = videoSource.baseUrl;
updateClock(); setInterval(updateClock, 1000);
const events = new EventSource('/api/events');
events.addEventListener('state', event => {
  try { applyState(JSON.parse(event.data)); } catch (error) { console.error('Invalid state event', error); }
});
events.onerror = () => { document.getElementById('deviceDetail').textContent = '正在重新连接控制服务'; };
async function bootstrapPage() {
  try {
    applyState(await api('/api/state'));
  } catch (error) {
    showToast(`无法连接控制服务：${error.message}`);
  }
  document.getElementById('videoSourceAddress').value = videoSource.baseUrl;
  await refreshVideoStatus();
  setInterval(() => refreshVideoStatus(), 1500);
}
bootstrapPage();
