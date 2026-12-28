<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { correctFilters, deriveFilters, isAligned, isBetterCandidate, medianRgb } from './alignment.js';
import {
  CHANNELS, DEFAULT_CONFIG, KEY_ADJUSTMENTS, ROTATION_DIGIT_TARGETS,
  channelForRotation, clampValue, composeOutputRgb, nextDefaultPresetName,
  normalizeConfig, rgbHex, sampleSelectionToImageRect,
} from './model.js';
import './style.css';

const config = reactive({ ...DEFAULT_CONFIG });
const draftValues = reactive({ ...DEFAULT_CONFIG });
const presets = ref([]);
const device = ref({ connected: false, lastSeen: null, model: null });
const videoSource = ref({ baseUrl: 'http://127.0.0.1:8787' });
const videoAddress = ref(videoSource.value.baseUrl);
const videoStatus = reactive({ connected: false, streaming: false, streamWanted: false });
const videoCapabilities = reactive({ streamStart: false, streamStop: false });
const connectionText = ref('等待检查 EOS bridge');
const previewOpen = ref(false);
const previewTouched = ref(false);
const previewInitialized = ref(false);
const selectionMode = ref(false);
const selectedRegion = ref(null);
const regionStart = ref(null);
const sample = reactive({ rgb: { r: 24, g: 26, b: 25 }, fromVideo: false, timestamp: 0, traces: null });
const sampleStatus = ref('未选择区域');
const sampleCaption = ref('开启实时画面并选择区域后，每 0.2 秒在后台计算取样色值与 RGB 波形。');
const sampleHistory = [];
const alignmentStatus = ref('自动对齐只使用实时视频取样，不会修改已保存的预设。');
const alignmentInProgress = ref(false);
const streamActionInFlight = ref(false);
const videoSettingsOpen = ref(false);
const toastMessage = ref('');
const clock = ref(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
const presetDialogOpen = ref(false);
const presetNameDraft = ref('');
const previewFrame = ref(null);
const previewVideo = ref(null);
const sampleCanvas = ref(null);
const outputWaveform = ref(null);
const sampleWaveform = ref(null);
const knobElements = new Map();

const outputRgb = computed(() => composeOutputRgb(config));
const outputHex = computed(() => rgbHex(outputRgb.value));
const sampleHex = computed(() => rgbHex(sample.rgb));
const hasVideoFrames = computed(() => {
  const frames = Number(videoStatus.framesThisStream);
  const total = Number(videoStatus.frameCount);
  if (Number.isFinite(frames)) return frames > 0;
  if (Number.isFinite(total)) return total > 0;
  return !!videoStatus.lastFrameAt;
});
const streamWanted = computed(() => typeof videoStatus.streamWanted === 'boolean' ? videoStatus.streamWanted : !!videoStatus.streaming);
const streamAction = computed(() => streamWanted.value ? 'stop' : 'start');
const streamAvailable = computed(() => streamAction.value === 'start' ? videoCapabilities.streamStart : videoCapabilities.streamStop);
const videoButtonLabel = computed(() => streamActionInFlight.value
  ? (streamAction.value === 'start' ? '正在开启…' : '正在关闭…')
  : !videoStatus.connected ? 'EOS 未连接'
    : !streamAvailable.value ? '实时画面接口不可用'
      : streamWanted.value ? '关闭实时画面' : '开启实时画面');
const videoSummary = computed(() => !videoStatus.connected
  ? '相机服务未连接'
  : streamWanted.value
    ? (videoStatus.streamStarting || videoStatus.streamRetryScheduled
      ? '实时取景请求中 · 等待相机帧'
      : videoStatus.streaming && hasVideoFrames.value ? '实时画面运行中' : '实时取景已启动 · 等待相机帧')
    : '服务在线 · 当前无画面');
const autoAlignReason = computed(() => {
  if (alignmentInProgress.value) return '正在自动对齐';
  if (!previewOpen.value) return '请先展开实时画面';
  if (selectionMode.value) return '请先完成采样区域选择';
  if (!selectedRegion.value) return '请先添加采样区域';
  if (!device.value.connected) return '请先连接 Android 设备';
  if (!videoStatus.streaming || !previewVideo.value?.complete || !previewVideo.value?.naturalWidth) return '请先开启并等待真实视频画面';
  if (!sample.fromVideo || performance.now() - sample.timestamp > 1400) return '正在等待新鲜的视频采样';
  return '';
});

let configTimer = 0;
let lastConfigSaveAt = 0;
let statusTimer = 0;
let sampleTimer = 0;
let clockTimer = 0;
let toastTimer = 0;
let videoRequest = false;
let videoCapabilitiesFor = '';
let sampleWorker = null;
let sampleInFlight = false;
let sampleSequence = 0;
let sampleRevision = 0;
let sampleSourceRevision = 0;
let sampleWasVideo = false;
let drag = null;
let pointerPosition = null;
let nativeRotation = null;
let heldRotationKeys = new Map();
let heldRotationSequence = 0;
let eventSource = null;

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail || body.error || `请求失败 (${response.status})`);
  return body;
}

function applyState(state) {
  if (state.config) {
    const incoming = normalizeConfig(state.config);
    for (const channel of CHANNELS) {
      if (incoming[channel.key] !== config[channel.key]) {
        config[channel.key] = incoming[channel.key];
        const input = document.querySelector(`[data-key="${channel.key}"] .value-input`);
        if (document.activeElement !== input) draftValues[channel.key] = incoming[channel.key];
      }
    }
  }
  if (Array.isArray(state.presets)) presets.value = state.presets;
  if (state.device) device.value = { ...state.device };
  if (state.videoSource?.baseUrl) {
    const next = state.videoSource.baseUrl.replace(/\/+$/, '');
    if (next !== videoSource.value.baseUrl) {
      videoSource.value = { baseUrl: next };
      videoAddress.value = next;
      videoCapabilitiesFor = '';
      videoStatus.connected = false;
      videoStatus.streaming = false;
      void refreshVideoStatus({ autoStart: true });
    }
  }
}

function queueConfigSave() {
  window.clearTimeout(configTimer);
  const delay = Math.max(0, 100 - (Date.now() - lastConfigSaveAt));
  configTimer = window.setTimeout(async () => {
    lastConfigSaveAt = Date.now();
    try {
      await api('/api/config', { method: 'POST', body: JSON.stringify({ config: { ...config } }) });
    } catch (error) {
      showToast(`同步失败：${error.message}`);
    }
  }, delay);
}

function setValue(key, rawValue, save = true) {
  const value = clampValue(rawValue);
  if (value === null || !Object.hasOwn(config, key)) return;
  config[key] = value;
  draftValues[key] = value;
  if (save) queueConfigSave();
}

function commitInput(key) {
  const value = clampValue(draftValues[key]);
  if (value === null) {
    draftValues[key] = config[key];
    return;
  }
  setValue(key, value);
}

function adjust(key, amount) {
  setValue(key, clampValue(config[key] + amount));
}

function pointerAngle(event, element) {
  const bounds = element.getBoundingClientRect();
  return Math.atan2(event.clientY - (bounds.top + bounds.height / 2), event.clientX - (bounds.left + bounds.width / 2)) * 180 / Math.PI;
}

function shortestAngle(delta) {
  return ((delta + 180) % 360 + 360) % 360 - 180;
}

function applyRotationDelta(key, degrees) {
  if (!Number.isFinite(degrees) || Math.abs(degrees) < 0.001) return;
  const card = knobElements.get(key);
  const raw = Number(card?.dataset.raw ?? config[key]);
  const next = Math.max(0, Math.min(100, raw + degrees / 270 * 100));
  if (card) card.dataset.raw = String(next);
  setValue(key, next);
}

function beginKnobDrag(key, event) {
  if (alignmentInProgress.value || event.button !== 0 || drag) return;
  event.preventDefault();
  nativeRotation = null;
  const element = knobElements.get(key);
  if (!element) return;
  element.dataset.raw = String(config[key]);
  drag = { key, element, pointerId: event.pointerId, angle: pointerAngle(event, element) };
  element.setPointerCapture?.(event.pointerId);
  element.dataset.dragging = 'true';
}

function moveKnobDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const angle = pointerAngle(event, drag.element);
  applyRotationDelta(drag.key, shortestAngle(angle - drag.angle));
  drag.angle = angle;
}

function endKnobDrag(event) {
  if (!drag || (event?.pointerId !== undefined && drag.pointerId !== event.pointerId)) return;
  drag.element.dataset.dragging = 'false';
  drag = null;
}

function editingTarget(target) {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

function pointChannel(x, y) {
  const element = document.elementFromPoint(x, y);
  return element instanceof Element ? element.closest('.channel-card')?.dataset.key || null : null;
}

function rotationTarget(event) {
  return channelForRotation({
    pointerChannel: pointerPosition ? pointChannel(pointerPosition.x, pointerPosition.y) : null,
    targetChannel: event.target instanceof Element ? event.target.closest('.channel-card')?.dataset.key || null : null,
    heldKeys: heldRotationKeys,
  });
}

function handleKeyDown(event) {
  if (alignmentInProgress.value || !document.hasFocus() || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || editingTarget(event.target)) return;
  const digitTarget = ROTATION_DIGIT_TARGETS[event.code];
  if (digitTarget) {
    event.preventDefault();
    if (!heldRotationKeys.has(event.code)) heldRotationKeys.set(event.code, { key: digitTarget, sequence: ++heldRotationSequence });
    return;
  }
  const adjustment = KEY_ADJUSTMENTS[event.code];
  if (!adjustment) return;
  event.preventDefault();
  adjust(adjustment[0], adjustment[1] * (event.shiftKey ? 5 : 1));
}

function startNativeRotation(event) {
  if (alignmentInProgress.value || drag || nativeRotation) return;
  const key = rotationTarget(event);
  if (!key) return;
  if (event.cancelable) event.preventDefault();
  nativeRotation = { key, rotation: Number(event.rotation) || 0 };
}

function updateNativeRotation(event) {
  if (alignmentInProgress.value || !nativeRotation) return;
  if (event.cancelable) event.preventDefault();
  const value = Number(event.rotation);
  if (!Number.isFinite(value)) return;
  applyRotationDelta(nativeRotation.key, value - nativeRotation.rotation);
  nativeRotation.rotation = value;
}

function endNativeRotation(event) {
  if (!nativeRotation) return;
  const value = Number(event.rotation);
  if (Number.isFinite(value)) applyRotationDelta(nativeRotation.key, value - nativeRotation.rotation);
  nativeRotation = null;
}

function videoEndpoint(path) {
  return `${videoSource.value.baseUrl.replace(/\/+$/, '')}${path}`;
}

async function fetchVideoJson(path, timeout = 2200, options = {}) {
  const response = await fetch(videoEndpoint(path), {
    ...options,
    mode: 'cors',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

async function inspectVideoCapabilities(statusBody) {
  let advertised = null;
  try {
    const payload = await fetchVideoJson('/api/capabilities');
    advertised = payload.capabilities || payload;
  } catch {
    // Older bridge versions report streamWanted on /api/status.
  }
  const stream = advertised?.stream;
  const statusAdvertises = typeof statusBody.streamWanted === 'boolean';
  videoCapabilities.streamStart = typeof stream?.start === 'boolean' ? stream.start : statusAdvertises;
  videoCapabilities.streamStop = typeof stream?.stop === 'boolean' ? stream.stop : statusAdvertises;
  videoCapabilitiesFor = videoSource.value.baseUrl;
}

function applyVideoStatus(nextStatus) {
  Object.assign(videoStatus, nextStatus, {
    connected: !!nextStatus.connected,
    streaming: !!nextStatus.streaming,
  });
  if (videoStatus.streaming) {
    const streamUrl = videoEndpoint('/stream.mjpg');
    if (!previewVideo.value?.dataset.streamUrl?.startsWith(streamUrl)) {
      const image = previewVideo.value;
      if (image) {
        image.crossOrigin = 'anonymous';
        image.dataset.streamUrl = `${streamUrl}?ts=${Date.now()}`;
        image.src = image.dataset.streamUrl;
      }
    }
    previewVideo.value?.classList.toggle('active', hasVideoFrames.value);
  } else if (previewVideo.value) {
    previewVideo.value.removeAttribute('src');
    delete previewVideo.value.dataset.streamUrl;
    previewVideo.value.classList.remove('active');
  }
  if (videoStatus.streaming && hasVideoFrames.value) sampleCaption.value = '对当前视频选区逐列取样并异步计算 RGB 波形，每 0.2 秒更新。';
  else if (videoStatus.connected) sampleCaption.value = 'EOS bridge 在线，等待相机输出实时视频帧。';
  else sampleCaption.value = '当前未接入视频流。取样和自动对齐将在相机服务及实时画面可用后运行。';
}

async function performStreamAction(action, silent = false) {
  if (!videoStatus.connected || streamActionInFlight.value) return false;
  streamActionInFlight.value = true;
  try {
    const response = await fetch(videoEndpoint(`/api/stream/${action}`), {
      method: 'POST', mode: 'cors', cache: 'no-store', signal: AbortSignal.timeout(30000),
    });
    const body = await response.json().catch(() => ({}));
    if ([404, 405].includes(response.status)) {
      videoCapabilities[action === 'start' ? 'streamStart' : 'streamStop'] = false;
      connectionText.value = `${action === 'start' ? '启动' : '停止'}实时画面的接口不存在`;
      if (!silent) showToast('EOS bridge 未提供对应的实时画面接口');
      return false;
    }
    if (body.status) applyVideoStatus({ connected: true, ...body.status });
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    videoCapabilities[action === 'start' ? 'streamStart' : 'streamStop'] = true;
    return true;
  } catch (error) {
    connectionText.value = `实时画面${action === 'start' ? '启动' : '关闭'}失败 · ${error.message}`;
    if (!silent) showToast(`视频画面切换失败：${error.message}`);
    return false;
  } finally {
    streamActionInFlight.value = false;
  }
}

async function refreshVideoStatus({ autoStart = false } = {}) {
  if (videoRequest || !videoSource.value.baseUrl) return;
  videoRequest = true;
  try {
    const firstCheck = !previewInitialized.value;
    const body = await fetchVideoJson('/api/status', 1600);
    applyVideoStatus({ connected: true, ...body });
    if (videoCapabilitiesFor !== videoSource.value.baseUrl) await inspectVideoCapabilities(body);
    if (firstCheck) {
      previewInitialized.value = true;
      if (videoStatus.connected && !previewTouched.value) previewOpen.value = true;
    }
    if ((autoStart || firstCheck) && videoCapabilities.streamStart && !streamWanted.value) {
      await performStreamAction('start', true);
    }
    connectionText.value = videoStatus.streaming
      ? hasVideoFrames.value ? 'MJPEG 画面已连接' : '实时取景已启动，等待相机视频帧'
      : videoStatus.connected ? 'EOS bridge 已连接，实时画面已关闭' : 'EOS bridge 未连接';
  } catch (error) {
    applyVideoStatus({ connected: false, streaming: false, streamWanted: false });
    videoCapabilities.streamStart = false;
    videoCapabilities.streamStop = false;
    connectionText.value = `无法连接 EOS bridge · ${error.message}`;
    if (!previewInitialized.value) {
      previewInitialized.value = true;
      if (!previewTouched.value) previewOpen.value = false;
    }
  } finally {
    videoRequest = false;
  }
}

async function saveVideoSource() {
  const address = videoAddress.value.trim().replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(address); } catch { showToast('请输入有效的视频源地址'); return; }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    showToast('视频源地址需为 HTTP 或 HTTPS 基础地址');
    return;
  }
  try {
    const result = await api('/api/video-source', { method: 'POST', body: JSON.stringify({ baseUrl: parsed.href.replace(/\/+$/, '') }) });
    videoSource.value = result.videoSource;
    videoAddress.value = result.videoSource.baseUrl;
    videoCapabilitiesFor = '';
    applyVideoStatus({ connected: false, streaming: false, streamWanted: false });
    connectionText.value = '地址已保存，正在连接…';
    await refreshVideoStatus({ autoStart: true });
  } catch (error) {
    connectionText.value = `保存失败 · ${error.message}`;
    showToast(`保存视频源失败：${error.message}`);
  }
}

function toggleVideoStream() {
  if (!videoStatus.connected || !streamAvailable.value) return;
  void performStreamAction(streamAction.value);
}

function updatePreviewToggle(event) {
  previewOpen.value = event.currentTarget.open;
  if (previewOpen.value) nextTick(() => updateSamplingRectangle());
  else {
    regionStart.value = null;
    selectionMode.value = false;
  }
}

function normalizedPoint(event) {
  const bounds = previewFrame.value.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  };
}

function updateSamplingRectangle() {
  const element = previewFrame.value?.querySelector('.sampling-rectangle');
  if (!element) return;
  const region = selectedRegion.value;
  element.style.display = region ? 'block' : 'none';
  if (region) {
    element.style.left = `${region.x * 100}%`;
    element.style.top = `${region.y * 100}%`;
    element.style.width = `${region.width * 100}%`;
    element.style.height = `${region.height * 100}%`;
  }
}

function beginRegionSelection(event) {
  if (!selectionMode.value || event.button !== 0) return;
  event.preventDefault();
  regionStart.value = normalizedPoint(event);
  selectedRegion.value = { x: regionStart.value.x, y: regionStart.value.y, width: 0, height: 0 };
  previewFrame.value.setPointerCapture?.(event.pointerId);
  updateSamplingRectangle();
}

function moveRegionSelection(event) {
  if (!selectionMode.value || !regionStart.value) return;
  const point = normalizedPoint(event);
  selectedRegion.value = {
    x: Math.min(regionStart.value.x, point.x),
    y: Math.min(regionStart.value.y, point.y),
    width: Math.abs(point.x - regionStart.value.x),
    height: Math.abs(point.y - regionStart.value.y),
  };
  updateSamplingRectangle();
}

function finishRegionSelection() {
  if (!regionStart.value) return;
  regionStart.value = null;
  sampleRevision += 1;
  sampleHistory.length = 0;
  if (!selectedRegion.value || selectedRegion.value.width < 0.005 || selectedRegion.value.height < 0.005) {
    selectedRegion.value = null;
    sampleStatus.value = '区域太小，请重新框选';
    selectionMode.value = true;
  } else {
    sampleStatus.value = '正在取样';
    selectionMode.value = false;
  }
  updateSamplingRectangle();
}

function toggleSelection() {
  selectionMode.value = !selectionMode.value;
  if (selectionMode.value) sampleStatus.value = '拖动鼠标框选区域';
}

function prepareSampleImage() {
  const image = previewVideo.value;
  const canvas = sampleCanvas.value;
  if (!image || !canvas || !selectedRegion.value || !image.complete || image.naturalWidth < 1) return false;
  const frame = previewFrame.value.getBoundingClientRect();
  const source = sampleSelectionToImageRect(selectedRegion.value, frame, { width: image.naturalWidth, height: image.naturalHeight });
  if (!source) return false;
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, 64, 64);
  return true;
}

function captureSample() {
  if (!previewOpen.value || !selectedRegion.value || sampleInFlight || !sampleWorker) return;
  try {
    const fromVideo = !!videoStatus.streaming && prepareSampleImage();
    if (!fromVideo) return;
    sampleInFlight = true;
    sampleWasVideo = fromVideo;
    sampleSourceRevision = sampleRevision;
    const sequence = ++sampleSequence;
    createImageBitmap(sampleCanvas.value).then(bitmap => sampleWorker.postMessage({ bitmap, sequence }, [bitmap])).catch(error => {
      sampleInFlight = false;
      console.error('Preview sample capture failed', error);
    });
  } catch (error) {
    sampleInFlight = false;
    console.error('Preview sample preparation failed', error);
  }
}

function updateSample(result) {
  const fromVideo = sampleWasVideo && videoStatus.streaming && !!previewVideo.value?.complete && previewVideo.value.naturalWidth > 0;
  const timestamp = performance.now();
  Object.assign(sample, { rgb: result.rgb, traces: result.traces, fromVideo, timestamp });
  sampleHistory.push({ ...result.rgb, fromVideo, timestamp });
  if (sampleHistory.length > 30) sampleHistory.splice(0, sampleHistory.length - 30);
  sampleStatus.value = sampleWasVideo ? '视频取样 · 5Hz' : '等待实时视频';
}

function drawWaveform(canvas, rgb, traces = null) {
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const scale = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const context = canvas.getContext('2d');
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  context.fillStyle = '#101311';
  context.fillRect(0, 0, bounds.width, bounds.height);
  context.strokeStyle = '#252d27';
  context.lineWidth = 1;
  for (let row = 1; row < 4; row += 1) {
    const y = bounds.height * row / 4;
    context.beginPath(); context.moveTo(0, y); context.lineTo(bounds.width, y); context.stroke();
  }
  const series = [
    ['r', '#f16d67'], ['g', '#91cf92'], ['b', '#75aaf0'],
  ];
  for (const [key, color] of series) {
    const values = traces?.[key]?.length ? traces[key] : [rgb[key], rgb[key]];
    context.strokeStyle = color;
    context.lineWidth = 1.4;
    context.beginPath();
    values.forEach((value, index) => {
      const x = values.length === 1 ? 0 : index * bounds.width / (values.length - 1);
      const y = bounds.height - (Math.max(0, Math.min(255, value)) / 255) * bounds.height;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.stroke();
  }
}

watch(outputRgb, value => nextTick(() => drawWaveform(outputWaveform.value, value)));
watch(() => [sample.rgb.r, sample.rgb.g, sample.rgb.b, sample.traces], () => nextTick(() => drawWaveform(sampleWaveform.value, sample.rgb, sample.traces)), { deep: true });
watch(selectedRegion, () => nextTick(updateSamplingRectangle), { deep: true });

function formatRgb(rgb) { return `R ${rgb.r}　G ${rgb.g}　B ${rgb.b}`; }
function deviceDetail() {
  if (device.value.connected) {
    const seen = device.value.lastSeen ? new Date(device.value.lastSeen).toLocaleTimeString('zh-CN', { hour12: false }) : '';
    return `${device.value.model || '设备在线'}${seen ? ` · ${seen}` : ''}`;
  }
  return device.value.lastSeen ? `上次心跳 ${new Date(device.value.lastSeen).toLocaleTimeString('zh-CN', { hour12: false })}` : '等待设备心跳';
}

async function addPreset() {
  presetNameDraft.value = nextDefaultPresetName(presets.value);
  presetDialogOpen.value = true;
  await nextTick();
  document.querySelector('.preset-dialog-input')?.focus();
  document.querySelector('.preset-dialog-input')?.select();
}

async function confirmAddPreset() {
  const defaultName = nextDefaultPresetName(presets.value);
  const requested = presetNameDraft.value;
  presetDialogOpen.value = false;
  try {
    await api('/api/presets', { method: 'POST', body: JSON.stringify({ name: requested.trim() || defaultName, config: { ...config } }) });
    showToast('当前参数已保存为预设');
  } catch (error) { showToast(`添加失败：${error.message}`); }
}

async function loadPreset(preset) {
  try {
    await api(`/api/presets/${encodeURIComponent(preset.id)}/load`, { method: 'POST' });
    showToast('预设已加载并同步');
  } catch (error) { showToast(`加载失败：${error.message}`); }
}

async function renamePreset(preset, event) {
  const name = event.target.value.trim() || preset.name;
  event.target.value = name;
  if (name === preset.name) return;
  try {
    await api(`/api/presets/${encodeURIComponent(preset.id)}`, { method: 'PUT', body: JSON.stringify({ name }) });
    showToast('预设名称已保存');
  } catch (error) { event.target.value = preset.name; showToast(`保存失败：${error.message}`); }
}

async function deletePreset(preset) {
  if (!window.confirm(`确定删除预设“${preset.name}”吗？此操作无法撤销。`)) return;
  try {
    await api(`/api/presets/${encodeURIComponent(preset.id)}`, { method: 'DELETE' });
    showToast('预设已删除');
  } catch (error) { showToast(`删除失败：${error.message}`); }
}

function showToast(message) {
  toastMessage.value = message;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toastMessage.value = ''; }, 2300);
}

const sleep = milliseconds => new Promise(resolve => window.setTimeout(resolve, milliseconds));

async function waitForFreshSample(afterTimestamp, count = 3, timeout = 12000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (!previewOpen.value) throw new Error('实时画面面板已折叠');
    if (!device.value.connected) throw new Error('Android 设备已断开');
    const fresh = sampleHistory.filter(item => item.fromVideo && item.timestamp >= afterTimestamp);
    if (fresh.length >= count) return medianRgb(fresh.slice(-count));
    await sleep(100);
  }
  throw new Error(videoStatus.streaming ? '等待新的视频采样超时' : '相机画面断开，等待恢复超时');
}

async function applyAlignmentConfig(patch) {
  const next = normalizeConfig(Object.fromEntries(CHANNELS.map(channel => [channel.key, patch[channel.key] ?? config[channel.key]])));
  window.clearTimeout(configTimer);
  for (const channel of CHANNELS) {
    config[channel.key] = next[channel.key];
    draftValues[channel.key] = next[channel.key];
  }
  await api('/api/config', { method: 'POST', body: JSON.stringify({ config: next }) });
  return next;
}

async function applyAndMeasureAlignment(patch) {
  await applyAlignmentConfig(patch);
  return waitForFreshSample(performance.now() + 650, 3);
}

function baselineIsUsable(rgb) {
  return Math.min(rgb.r, rgb.g, rgb.b) > 5 && Math.max(rgb.r, rgb.g, rgb.b) <= 245;
}

async function findBrightestUsableBaseline(initial) {
  if (baselineIsUsable(initial)) return { brightness: config.brightness, rgb: initial };
  if (Math.min(initial.r, initial.g, initial.b) <= 5) throw new Error('采样画面过暗，无法可靠校准');
  let lower = 0;
  let upper = 100;
  let safeBrightness = null;
  let safeSample = null;
  for (let iteration = 0; iteration < 11; iteration += 1) {
    const candidateBrightness = Math.round((lower + upper) * 5) / 10;
    if (candidateBrightness <= lower || candidateBrightness >= upper) break;
    const candidate = await applyAndMeasureAlignment({ brightness: candidateBrightness, yellow: 0, magenta: 0, cyan: 0 });
    if (Math.max(candidate.r, candidate.g, candidate.b) > 245) upper = candidateBrightness;
    else {
      lower = candidateBrightness;
      if (baselineIsUsable(candidate)) { safeBrightness = candidateBrightness; safeSample = candidate; }
    }
    if (upper - lower <= 0.1) break;
  }
  if (safeBrightness === null || !safeSample) throw new Error('无法找到不过暗且未过曝的采样亮度');
  return { brightness: safeBrightness, rgb: safeSample };
}

async function runAutomaticAlignment() {
  if (autoAlignReason.value || alignmentInProgress.value) {
    if (!alignmentInProgress.value) showToast('请开启实时画面并选择有效采样区域');
    return;
  }
  const original = { ...config };
  let bestConfig = null;
  let bestRgb = null;
  alignmentInProgress.value = true;
  alignmentStatus.value = '正在设定白光基准并稳定采样…';
  try {
    let baseline = await applyAndMeasureAlignment({ brightness: 100, yellow: 0, magenta: 0, cyan: 0 });
    const brightnessResult = await findBrightestUsableBaseline(baseline);
    baseline = brightnessResult.rgb;
    const solution = deriveFilters(baseline);
    if (!solution) throw new Error('无法从采样值计算滤色参数');
    bestConfig = { ...config, brightness: brightnessResult.brightness, yellow: 0, magenta: 0, cyan: 0 };
    bestRgb = baseline;
    let candidateConfig = { ...bestConfig, ...solution.filters };
    alignmentStatus.value = `基准 RGB ${baseline.r}/${baseline.g}/${baseline.b}，正在按最小 YMC 解校准…`;
    let measured = await applyAndMeasureAlignment(candidateConfig);
    if (isBetterCandidate(measured, candidateConfig, bestRgb, bestConfig)) { bestConfig = { ...candidateConfig }; bestRgb = measured; }
    let aligned = isAligned(measured);
    for (let attempt = 1; !aligned && attempt <= 10; attempt += 1) {
      alignmentStatus.value = `正在校正 ${attempt}/10 · RGB ${measured.r}/${measured.g}/${measured.b}`;
      const nextFilters = correctFilters(measured, candidateConfig, solution.filterTarget);
      if (['yellow', 'magenta', 'cyan'].every(key => nextFilters[key] === candidateConfig[key])) break;
      candidateConfig = { ...candidateConfig, ...nextFilters };
      measured = await applyAndMeasureAlignment(candidateConfig);
      if (isBetterCandidate(measured, candidateConfig, bestRgb, bestConfig)) { bestConfig = { ...candidateConfig }; bestRgb = measured; }
      aligned = isAligned(measured);
    }
    if (!aligned && bestConfig) {
      await applyAlignmentConfig(bestConfig);
      measured = await waitForFreshSample(performance.now() + 650, 3);
      aligned = isAligned(measured);
    }
    if (aligned) {
      alignmentStatus.value = `已对齐 ±1 · RGB ${measured.r}/${measured.g}/${measured.b} · Y ${config.yellow.toFixed(1)} · M ${config.magenta.toFixed(1)} · C ${config.cyan.toFixed(1)} · 亮度 ${config.brightness.toFixed(1)}%`;
      showToast('自动对齐完成，配置已同步至 Android');
    } else {
      alignmentStatus.value = `未达到 ±1 容差，保留最近结果 RGB ${measured.r}/${measured.g}/${measured.b}`;
      showToast('采样仍有偏差，已保留最接近的算法结果');
    }
  } catch (error) {
    try { await applyAlignmentConfig(original); } catch (restoreError) { console.error('Unable to restore light config', restoreError); }
    alignmentStatus.value = `自动对齐失败 · ${error.message}`;
    showToast(`自动对齐失败：${error.message}`);
  } finally {
    alignmentInProgress.value = false;
  }
}

function onPreviewImageLoaded() {
  previewVideo.value?.classList.add('active');
  nextTick(updateSamplingRectangle);
}

onMounted(async () => {
  for (const channel of CHANNELS) {
    const card = document.querySelector(`[data-key="${channel.key}"] .dial`);
    if (card) knobElements.set(channel.key, card);
  }
  sampleWorker = new Worker(new URL('./sample-worker.js', import.meta.url), { type: 'module' });
  sampleWorker.onmessage = event => {
    sampleInFlight = false;
    if (sampleSourceRevision !== sampleRevision) return;
    if (event.data.error) { sampleStatus.value = '取样失败'; return; }
    updateSample(event.data);
  };
  sampleWorker.onerror = error => { sampleInFlight = false; sampleStatus.value = '后台采样不可用'; console.error(error); };
  document.addEventListener('keydown', handleKeyDown);
  document.addEventListener('keyup', event => heldRotationKeys.delete(event.code));
  document.addEventListener('pointermove', event => { pointerPosition = { x: event.clientX, y: event.clientY }; }, { passive: true });
  document.addEventListener('pointerout', event => { if (!event.relatedTarget) pointerPosition = null; }, { passive: true });
  document.addEventListener('gesturestart', startNativeRotation, { capture: true, passive: false });
  document.addEventListener('gesturechange', updateNativeRotation, { capture: true, passive: false });
  document.addEventListener('gestureend', endNativeRotation, { capture: true, passive: false });
  window.addEventListener('blur', () => { heldRotationKeys.clear(); nativeRotation = null; endKnobDrag(); });
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('state', event => {
    try { applyState(JSON.parse(event.data)); } catch (error) { console.error('Invalid state event', error); }
  });
  eventSource.onerror = () => {
    if (!device.value.connected) return;
    device.value = { ...device.value, connected: false };
  };
  clockTimer = window.setInterval(() => { clock.value = new Date().toLocaleTimeString('zh-CN', { hour12: false }); }, 1000);
  try { applyState(await api('/api/state')); } catch (error) { showToast(`无法连接控制服务：${error.message}`); }
  videoAddress.value = videoSource.value.baseUrl;
  await refreshVideoStatus();
  statusTimer = window.setInterval(() => refreshVideoStatus(), 1500);
  sampleTimer = window.setInterval(captureSample, 200);
  await nextTick();
  drawWaveform(outputWaveform.value, outputRgb.value);
  drawWaveform(sampleWaveform.value, sample.rgb);
});

onBeforeUnmount(() => {
  window.clearTimeout(configTimer);
  window.clearTimeout(toastTimer);
  window.clearInterval(statusTimer);
  window.clearInterval(sampleTimer);
  window.clearInterval(clockTimer);
  eventSource?.close();
  sampleWorker?.terminate();
  document.removeEventListener('keydown', handleKeyDown);
});
</script>

<template>
  <main class="shell">
    <header class="topbar">
      <div class="brand"><div class="brand-mark">D<span>•</span></div><div><div class="eyebrow">DARKROOM / TEST RIG</div><h1>灯光控制台</h1></div></div>
      <div class="session"><span class="live-dot"></span><span>本机控制会话</span><span class="session-divider"></span><span>{{ clock }}</span></div>
    </header>

    <section class="workspace">
      <div class="left-column">
        <section class="panel-section device-panel" aria-labelledby="devicePanelTitle">
          <div class="panel-heading"><div><span class="kicker">01 / ANDROID</span><h2 id="devicePanelTitle">设备连接与显示输出</h2></div><span class="panel-note">实时心跳 · CMY 合成</span></div>
          <div class="android-panel-content">
            <div class="device-status-card device-status" :class="device.connected ? 'online' : 'offline'">
              <span class="status-light"></span><div><strong>{{ device.connected ? 'Android 已连接' : 'Android 未连接' }}</strong><small>{{ deviceDetail() }}</small></div><span class="device-card-caption">ANDROID DISPLAY</span>
            </div>
            <section class="output-panel" aria-label="Android 当前显示颜色">
              <div class="output-panel-heading"><div><span class="kicker">ANDROID OUTPUT / RGB</span><h3>当前显示颜色</h3></div><span class="output-status"><i></i>LIVE</span></div>
              <div class="output-content"><div class="output-color-summary"><div class="output-swatch" :style="{ backgroundColor: outputHex }"></div><div><small>CMY 合成色</small><strong>{{ outputHex }}</strong><span>{{ formatRgb(outputRgb) }}</span></div></div><canvas ref="outputWaveform" class="waveform" aria-label="Android 输出 RGB 波形"></canvas></div>
            </section>
          </div>
        </section>

        <details class="panel-section preview-panel" :open="previewOpen" @click="previewTouched = true" @toggle="updatePreviewToggle">
          <summary class="panel-heading preview-summary">
            <div class="preview-heading-copy"><span class="kicker">02 / MONITOR</span><h2>实时画面与取样</h2></div>
            <span class="source-pill" :class="{ 'source-online': videoStatus.connected }"><i></i>{{ videoStatus.connected ? 'EOS ONLINE' : 'EOS OFFLINE' }}</span>
            <span class="summary-state">{{ videoSummary }}</span><span class="summary-chevron" aria-hidden="true"></span>
          </summary>
          <div class="preview-panel-content">
            <div class="preview-toolbar" aria-label="实时画面控制">
              <button class="video-source-settings-button" type="button" @click.prevent="videoSettingsOpen = !videoSettingsOpen">连接地址</button>
              <button class="video-live-toggle" :class="{ active: streamWanted }" type="button" :disabled="!videoStatus.connected || !streamAvailable || streamActionInFlight" @click.prevent="toggleVideoStream">{{ videoButtonLabel }}</button>
              <button class="sample-region-button" :class="{ active: selectionMode }" type="button" @click.prevent="toggleSelection">{{ selectionMode ? '取消选区' : '添加采样区域' }}</button>
            </div>
            <div v-if="videoSettingsOpen" class="video-source-settings">
              <label for="videoSourceAddress">EOS bridge 地址</label><input id="videoSourceAddress" v-model="videoAddress" type="url" inputmode="url" spellcheck="false" placeholder="http://127.0.0.1:8787" @keydown.enter.prevent="saveVideoSource">
              <button type="button" @click="saveVideoSource">保存并连接</button><span>{{ connectionText }}</span>
            </div>
            <div ref="previewFrame" class="preview-frame" :class="{ selecting: selectionMode }" @pointerdown="beginRegionSelection" @pointermove="moveRegionSelection" @pointerup="finishRegionSelection" @pointercancel="finishRegionSelection">
              <img ref="previewVideo" class="video-source" crossorigin="anonymous" alt="EOS 700D MJPEG 实时画面" @load="onPreviewImageLoaded" @error="connectionText = 'MJPEG 连接中断，正在检查实时画面…'">
              <div class="frame-grid"></div><div class="preview-center"><div class="aperture"><span></span></div><p class="empty-title">{{ videoStatus.streaming ? (hasVideoFrames ? '实时画面已连接' : '等待相机视频帧') : (videoStatus.connected ? '实时画面已关闭' : 'EOS bridge 未连接') }}</p><p class="empty-caption">{{ videoStatus.connected ? 'EOS bridge 在线，画面到达后将在此显示' : '展开后可检查连接地址与服务状态' }}</p></div>
              <div class="frame-corner corner-tl"></div><div class="frame-corner corner-tr"></div><div class="frame-corner corner-bl"></div><div class="frame-corner corner-br"></div>
              <div class="frame-meta"><span>PREVIEW / 00</span><span>{{ videoStatus.streaming ? (hasVideoFrames ? 'VIDEO LIVE' : 'NO FRAME') : 'NO SIGNAL' }}</span></div><div class="sampling-rectangle" aria-hidden="true"></div>
            </div>
            <canvas ref="sampleCanvas" class="sample-source" aria-hidden="true"></canvas>
            <section class="sample-panel" aria-label="预览采样区域颜色">
              <div class="sample-panel-heading"><div><span class="kicker">PREVIEW SAMPLE / RGB</span><h3>选区实时取样</h3></div><span class="sample-status">{{ selectedRegion ? sampleStatus : '未选择区域' }}</span></div>
              <div class="sample-content"><div class="sample-color-summary"><div class="sample-swatch" :style="{ backgroundColor: selectedRegion ? sampleHex : '#090b0a' }"></div><div><small>取样色值</small><strong>{{ selectedRegion ? sampleHex : '—' }}</strong><span>{{ selectedRegion ? formatRgb(sample.rgb) : 'R —　G —　B —' }}</span></div></div><canvas ref="sampleWaveform" class="waveform" aria-label="选区 RGB 波形"></canvas></div>
              <p class="sample-caption">{{ sampleCaption }}</p><p class="auto-align-status" aria-live="polite">{{ alignmentStatus }}</p>
            </section>
            <div class="preview-footer"><span><span class="footer-led"></span>MONITOR STATUS</span><span>{{ connectionText }}</span></div>
          </div>
        </details>
      </div>

      <div class="right-column">
        <section class="panel-section lighting-panel" aria-labelledby="lightingTitle">
          <div class="panel-heading"><div><span class="kicker">03 / EMISSION</span><h2 id="lightingTitle">光源参数</h2></div><span class="range-hint">0 — 100%</span></div>
          <div class="controls" :class="{ aligning: alignmentInProgress }">
            <article v-for="channel in CHANNELS" :key="channel.key" class="channel-card" :data-key="channel.key" :style="{ '--channel-color': channel.color }">
              <div class="channel-index">{{ channel.code }}<span> / 04</span></div><div class="channel-info"><h3>{{ channel.name }}</h3><span>{{ channel.english }}</span></div>
              <div class="dial" role="slider" tabindex="0" :aria-label="channel.name" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="config[channel.key]" :style="{ '--angle': `${-135 + config[channel.key] * 2.7}deg` }" @pointerdown="beginKnobDrag(channel.key, $event)" @pointermove="moveKnobDrag" @pointerup="endKnobDrag" @pointercancel="endKnobDrag" @lostpointercapture="endKnobDrag" @keydown.arrow-up.prevent="adjust(channel.key, 1)" @keydown.arrow-right.prevent="adjust(channel.key, 1)" @keydown.arrow-down.prevent="adjust(channel.key, -1)" @keydown.arrow-left.prevent="adjust(channel.key, -1)" @keydown.home.prevent="setValue(channel.key, 0)" @keydown.end.prevent="setValue(channel.key, 100)">
                <div class="dial-face"><span class="dial-center"></span><span class="dial-needle"></span></div><span class="dial-tick tick-one"></span><span class="dial-tick tick-two"></span><span class="dial-tick tick-three"></span>
              </div>
              <label class="value-field"><input v-model="draftValues[channel.key]" class="value-input" type="number" inputmode="decimal" min="0" max="100" step="0.1" :aria-label="`${channel.name} 数值`" @keydown.enter.prevent="commitInput(channel.key)" @keydown.escape="draftValues[channel.key] = config[channel.key]" @blur="commitInput(channel.key)"><span>%</span></label>
            </article>
          </div>
          <div class="lighting-alignment-action"><button class="auto-align-button" type="button" :disabled="!!autoAlignReason" :title="autoAlignReason || '按视频采样自动校准 Y/M/C 与 Android 显示亮度'" @click="runAutomaticAlignment">{{ alignmentInProgress ? '正在对齐…' : '自动对齐光源' }}</button></div>
          <div class="keyboard-guide" aria-label="键盘快捷键"><span class="guide-prefix">快捷键</span><span><kbd>Q</kbd>/<kbd>A</kbd> 黄色 · <kbd>W</kbd>/<kbd>S</kbd> 品红 · <kbd>E</kbd>/<kbd>D</kbd> 青色 · <kbd>R</kbd>/<kbd>F</kbd> 亮度</span><span class="shift-note"><kbd>Shift</kbd> + 按键 = 5</span></div>
        </section>

        <section class="panel-section presets-panel">
          <div class="presets-heading"><div><span class="kicker">04 / LIBRARY</span><h2>光源预设 <span>{{ String(presets.length).padStart(2, '0') }}</span></h2></div><button class="add-button" type="button" @click="addPreset"><span>＋</span> 添加预设</button></div>
          <div v-if="presets.length" class="presets-list"><article v-for="(preset, index) in presets" :key="preset.id" class="preset-row">
            <span class="preset-number">{{ String(index + 1).padStart(2, '0') }}</span><input class="preset-name" :value="preset.name" aria-label="预设名称" title="修改名称后按回车或移开焦点保存" @keydown.enter.prevent="$event.target.blur()" @blur="renamePreset(preset, $event)">
            <span class="preset-colors"><i v-for="item in CHANNELS.slice(1)" :key="item.key" :style="{ '--dot': item.color }" :title="`${preset.config[item.key].toFixed(1)}%`"></i></span>
            <button class="load-button" type="button" @click="loadPreset(preset)">加载</button><button class="delete-button" type="button" :aria-label="`删除预设 ${preset.name}`" title="删除预设" @click="deletePreset(preset)">×</button>
          </article></div>
          <div v-else class="no-presets">还没有保存的预设方案</div>
        </section>
      </div>
    </section>
    <footer class="page-footer"><span>DARKROOM SIMULATION <span class="footer-sep">/</span> LOCAL CONTROL</span><span>COLOR CHANNELS · YELLOW / MAGENTA / CYAN</span></footer>
  </main>
  <div class="toast" :class="{ visible: !!toastMessage }" role="status">{{ toastMessage }}</div>
  <div v-if="presetDialogOpen" class="preset-dialog-backdrop" role="presentation" @click.self="presetDialogOpen = false">
    <section class="preset-dialog" role="dialog" aria-modal="true" aria-labelledby="presetDialogTitle">
      <span class="kicker">LIGHT PRESET</span>
      <h2 id="presetDialogTitle">保存当前光源参数</h2>
      <p>为当前亮度和 Y/M/C 参数设置一个名称。</p>
      <input v-model="presetNameDraft" class="preset-dialog-input" type="text" maxlength="80" aria-label="预设名称" @keydown.enter.prevent="confirmAddPreset" @keydown.escape="presetDialogOpen = false">
      <div class="preset-dialog-actions"><button type="button" class="preset-dialog-cancel" @click="presetDialogOpen = false">取消</button><button type="button" class="preset-dialog-confirm" @click="confirmAddPreset">保存预设</button></div>
    </section>
  </div>
</template>
