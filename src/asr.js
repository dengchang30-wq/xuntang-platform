const fs = require('fs');
const path = require('path');

const MODELS_ROOT = path.join(__dirname, '..', 'models');

const MODEL_CANDIDATES = [
  {
    id: 'sensevoice-2025',
    type: 'senseVoice',
    label: 'SenseVoiceSmall 高精度离线中文识别（抗噪/方言/免VPN）',
    dir: path.join(MODELS_ROOT, 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09'),
    modelFile: 'model.int8.onnx',
    tokensFile: 'tokens.txt',
    minModelBytes: 50 * 1024 * 1024
  },
  {
    id: 'paraformer-small',
    type: 'paraformer',
    label: 'Paraformer-zh 轻量离线中文识别（免费免VPN）',
    dir: path.join(MODELS_ROOT, 'sherpa-onnx-paraformer-zh-small-2024-03-09'),
    modelFile: 'model.int8.onnx',
    tokensFile: 'tokens.txt',
    minModelBytes: 20 * 1024 * 1024
  }
];

let sherpaOnnx = null;
let recognizer = null;
let activeCandidate = null;
let loadError = null;
let isLoading = false;

function isValidModelFiles(mf, tf, minModelBytes) {
  try {
    if (!fs.existsSync(mf) || !fs.existsSync(tf)) return false;
    const mStat = fs.statSync(mf);
    const tStat = fs.statSync(tf);
    if (!mStat.isFile() || mStat.size < minModelBytes) return false;
    if (!tStat.isFile() || tStat.size < 10 * 1024) return false;
    return true;
  } catch {
    return false;
  }
}

function findValidModelCandidates() {
  const valid = [];
  for (const c of MODEL_CANDIDATES) {
    const mf = path.join(c.dir, c.modelFile);
    const tf = path.join(c.dir, c.tokensFile);
    if (isValidModelFiles(mf, tf, c.minModelBytes || 10 * 1024 * 1024)) {
      valid.push({ ...c, modelPath: mf, tokensPath: tf });
    }
  }
  return valid;
}

function findBestModelCandidate() {
  const list = findValidModelCandidates();
  return list.length > 0 ? list[0] : null;
}

const ROOT_DIR = path.join(__dirname, '..');

function getNativeSherpaPkgName() {
  if (process.platform === 'win32') {
    if (process.arch === 'arm64') return 'sherpa-onnx-win-arm64';
    if (process.arch === 'ia32') return 'sherpa-onnx-win-ia32';
    return 'sherpa-onnx-win-x64';
  }
  if (process.platform === 'linux') {
    if (process.arch === 'arm64') return 'sherpa-onnx-linux-arm64';
    if (process.arch === 'x64') return 'sherpa-onnx-linux-x64';
  }
  if (process.platform === 'darwin') {
    if (process.arch === 'arm64') return 'sherpa-onnx-darwin-arm64';
    return 'sherpa-onnx-darwin-x64';
  }
  return null;
}

function getInstalledPkgVersion(pkgName) {
  if (!pkgName) return null;
  try {
    const pkgPath = path.join(ROOT_DIR, 'node_modules', pkgName, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg?.version || null;
  } catch {
    return null;
  }
}

function getNativeBinaryInfo() {
  const nativePkgName = getNativeSherpaPkgName();
  const sherpaVersion = getInstalledPkgVersion('sherpa-onnx-node');
  if (!nativePkgName) {
    return { nativePkgName: null, nativeBinExists: true, nativeVersion: null, sherpaVersion };
  }
  const binPath = path.join(ROOT_DIR, 'node_modules', nativePkgName, 'sherpa-onnx.node');
  let nativeBinExists = false;
  try {
    nativeBinExists = fs.existsSync(binPath) && fs.statSync(binPath).size >= 100 * 1024;
  } catch {
    nativeBinExists = false;
  }
  const nativeVersion = getInstalledPkgVersion(nativePkgName);
  return { nativePkgName, nativeBinExists, nativeVersion, sherpaVersion };
}

function clearFailedSherpaCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('sherpa-onnx')) {
      delete require.cache[key];
    }
  }
}

function getAsrStatus() {
  const best = activeCandidate || findBestModelCandidate();
  const binInfo = getNativeBinaryInfo();
  const errMsg = loadError ? String(loadError.message || '') : '';
  const staleMissingModelErr = Boolean(best && errMsg.includes('离线语音模型尚未就绪'));
  const staleMissingNativeErr = Boolean(
    best && binInfo.nativeBinExists && (errMsg.includes('sherpa-onnx') || errMsg.includes('Cannot find module'))
  );
  if (staleMissingModelErr || staleMissingNativeErr) {
    loadError = null;
  }
  return {
    ready: Boolean(recognizer),
    modelExists: Boolean(best),
    modelId: best ? best.id : null,
    nativePkgName: binInfo.nativePkgName,
    nativeBinExists: binInfo.nativeBinExists,
    nativeVersion: binInfo.nativeVersion,
    sherpaVersion: binInfo.sherpaVersion,
    loading: isLoading,
    error: loadError ? loadError.message : null,
    engine: best ? best.label : '未检测到本地语音模型（后台下载中）'
  };
}

function tryWarmup() {
  if (recognizer || isLoading) return getAsrStatus();
  const best = findBestModelCandidate();
  const binInfo = getNativeBinaryInfo();
  if (!best || !binInfo.nativeBinExists) return getAsrStatus();
  try {
    initRecognizer();
  } catch {
    // loadError is recorded inside initRecognizer
  }
  return getAsrStatus();
}

function initRecognizer() {
  if (recognizer) return recognizer;
  const candidates = findValidModelCandidates();
  if (candidates.length === 0) {
    const err = new Error('离线语音模型尚未就绪（后台正在下载，请稍候重试）');
    loadError = err;
    throw err;
  }
  isLoading = true;
  try {
    if (loadError) {
      clearFailedSherpaCache();
    }
    sherpaOnnx = require('sherpa-onnx-node');
    let lastErr = null;
    for (const candidate of candidates) {
      try {
        const t0 = Date.now();
        const modelConfig = candidate.type === 'senseVoice'
          ? {
              senseVoice: {
                model: candidate.modelPath,
                language: 'zh',
                useInverseTextNormalization: 1
              },
              tokens: candidate.tokensPath,
              numThreads: 2,
              provider: 'cpu',
              debug: 0
            }
          : {
              paraformer: {
                model: candidate.modelPath
              },
              tokens: candidate.tokensPath,
              numThreads: 2,
              provider: 'cpu',
              debug: 0
            };

        recognizer = new sherpaOnnx.OfflineRecognizer({
          featConfig: {
            sampleRate: 16000,
            featureDim: 80
          },
          modelConfig
        });
        activeCandidate = candidate;
        loadError = null;
        console.log(`[ASR] ${candidate.label} 已就绪（耗时 ${Date.now() - t0} ms）`);
        return recognizer;
      } catch (candidateErr) {
        lastErr = candidateErr;
        console.warn(`[ASR] 候选模型 ${candidate.id} 加载失败，尝试回退：`, candidateErr.message);
      }
    }
    throw lastErr || new Error('所有本地语音模型加载均失败');
  } catch (err) {
    loadError = err;
    clearFailedSherpaCache();
    console.error('[ASR] 离线语音引擎加载失败：', err.message);
    throw err;
  } finally {
    isLoading = false;
  }
}

/**
 * Boxcar-averaged anti-aliased downsampling to 16000 Hz when source rate > 16000.
 */
function resampleTo16k(mono, srcRate) {
  if (srcRate === 16000 || srcRate <= 0) return mono;
  const ratio = srcRate / 16000;
  const newLen = Math.max(1, Math.round(mono.length / ratio));
  const out = new Float32Array(newLen);
  if (ratio > 1) {
    for (let i = 0; i < newLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(mono.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += mono[j];
      out[i] = sum / (end - start);
    }
  } else {
    for (let i = 0; i < newLen; i++) {
      const srcIdx = i * ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(mono.length - 1, i0 + 1);
      const frac = srcIdx - i0;
      out[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
    }
  }
  return out;
}

/**
 * Parse a standard PCM WAV Buffer (16-bit signed LE) into { sampleRate, samples: Float32Array, durationSec }.
 */
function parseWavBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) {
    throw new Error('音频文件无效或过短');
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('仅支持标准 PCM WAV 音频格式');
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataStart);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataSize <= 0) {
    throw new Error('WAV 音频中未找到声音数据');
  }
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error(`不支持的 WAV 编码格式 (format=${audioFormat}, bits=${bitsPerSample})`);
  }

  const bytesPerFrame = numChannels * 2;
  const frameCount = Math.floor(dataSize / bytesPerFrame);
  const mono = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      sum += buf.readInt16LE(dataStart + i * bytesPerFrame + ch * 2) / 32768;
    }
    mono[i] = sum / numChannels;
  }

  const samples = resampleTo16k(mono, sampleRate);
  return {
    sampleRate: 16000,
    samples,
    durationSec: Number((samples.length / 16000).toFixed(1))
  };
}

/**
 * Preprocess speech waveform:
 * 1. Remove DC offset
 * 2. Measure peak & RMS to reject silent / muted / pure-noise mic recordings (prevents hallucinations)
 * 3. Trim long leading/trailing silence & pad 250ms clean silence on both ends
 * 4. Normalize quiet microphone recordings smoothly up to target peak 0.75 (capped at 10x gain)
 */
function preprocessSpeechSamples(rawSamples) {
  const n = rawSamples.length;
  if (n === 0) return { samples: rawSamples, peak: 0, rms: 0, tooQuiet: true };

  // 1. Remove DC offset
  let mean = 0;
  for (let i = 0; i < n; i++) mean += rawSamples[i];
  mean /= n;

  const centered = new Float32Array(n);
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = rawSamples[i] - mean;
    centered[i] = v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);

  // 2. Reject muted / empty / pure tiny noise floor
  if (peak < 0.008 || rms < 0.0012) {
    return { samples: centered, peak, rms, tooQuiet: true };
  }

  // 3. Trim excessive leading/trailing silence using 20ms frames
  const frameSize = 320; // 20ms at 16kHz
  const threshold = Math.max(peak * 0.06, 0.006);
  let firstActive = 0;
  let lastActive = n;
  for (let i = 0; i < n; i += frameSize) {
    let fPeak = 0;
    const end = Math.min(n, i + frameSize);
    for (let j = i; j < end; j++) {
      const av = Math.abs(centered[j]);
      if (av > fPeak) fPeak = av;
    }
    if (fPeak >= threshold) {
      firstActive = Math.max(0, i - 1600); // keep 100ms lead-in
      break;
    }
  }
  for (let i = n; i > 0; i -= frameSize) {
    let fPeak = 0;
    const start = Math.max(0, i - frameSize);
    for (let j = start; j < i; j++) {
      const av = Math.abs(centered[j]);
      if (av > fPeak) fPeak = av;
    }
    if (fPeak >= threshold) {
      lastActive = Math.min(n, i + 1600); // keep 100ms tail
      break;
    }
  }

  const trimmed = lastActive > firstActive + 1600
    ? centered.subarray(firstActive, lastActive)
    : centered;

  // 4. Gentle auto-gain for quiet laptop microphones + 250ms clean silence padding
  const gain = peak < 0.55 ? Math.min(10, 0.75 / peak) : 1.0;
  const pad = 4000; // 250ms at 16kHz
  const out = new Float32Array(trimmed.length + pad * 2);
  for (let i = 0; i < trimmed.length; i++) {
    const v = trimmed[i] * gain;
    out[pad + i] = v > 0.98 ? 0.98 : v < -0.98 ? -0.98 : v;
  }

  return { samples: out, peak, rms, tooQuiet: false };
}

function transcribeWavBuffer(wavBuffer) {
  const rec = initRecognizer();
  const { sampleRate, samples: rawSamples, durationSec } = parseWavBuffer(wavBuffer);
  if (rawSamples.length < 2400) {
    return { text: '', durationSec, elapsedMs: 0, tooQuiet: true, peak: 0, rms: 0 };
  }

  const pre = preprocessSpeechSamples(rawSamples);
  if (pre.tooQuiet) {
    return {
      text: '',
      durationSec,
      elapsedMs: 0,
      tooQuiet: true,
      peak: Number(pre.peak.toFixed(4)),
      rms: Number(pre.rms.toFixed(4)),
      engine: activeCandidate ? activeCandidate.id : ''
    };
  }

  const t0 = Date.now();
  const stream = rec.createStream();
  stream.acceptWaveform({ sampleRate, samples: pre.samples });
  rec.decode(stream);
  const result = rec.getResult(stream);
  let text = String(result?.text || '').trim();
  // Strip any SenseVoice special control tags like <|nospeech|> if present
  text = text.replace(/<\|[^|>]+\|>/g, '').trim();

  return {
    text,
    durationSec,
    elapsedMs: Date.now() - t0,
    tooQuiet: false,
    peak: Number(pre.peak.toFixed(4)),
    rms: Number(pre.rms.toFixed(4)),
    engine: activeCandidate ? activeCandidate.id : ''
  };
}

module.exports = {
  getAsrStatus,
  getNativeBinaryInfo,
  tryWarmup,
  initRecognizer,
  parseWavBuffer,
  preprocessSpeechSamples,
  transcribeWavBuffer
};
