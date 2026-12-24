const fs = require('fs');
const path = require('path');

const MODEL_DIR = path.join(__dirname, '..', 'models', 'sherpa-onnx-paraformer-zh-small-2024-03-09');
const MODEL_FILE = path.join(MODEL_DIR, 'model.int8.onnx');
const TOKENS_FILE = path.join(MODEL_DIR, 'tokens.txt');

let sherpaOnnx = null;
let recognizer = null;
let loadError = null;
let isLoading = false;

function getAsrStatus() {
  const modelExists = fs.existsSync(MODEL_FILE) && fs.existsSync(TOKENS_FILE);
  return {
    ready: Boolean(recognizer),
    modelExists,
    loading: isLoading,
    error: loadError ? loadError.message : null,
    engine: 'Paraformer-zh 本地离线中文识别（免费免VPN）'
  };
}

function initRecognizer() {
  if (recognizer) return recognizer;
  if (loadError) throw loadError;
  if (!fs.existsSync(MODEL_FILE) || !fs.existsSync(TOKENS_FILE)) {
    throw new Error('未找到本地离线语音模型文件，请确认 models 目录完整');
  }
  isLoading = true;
  try {
    sherpaOnnx = require('sherpa-onnx-node');
    const t0 = Date.now();
    recognizer = new sherpaOnnx.OfflineRecognizer({
      featConfig: {
        sampleRate: 16000,
        featureDim: 80
      },
      modelConfig: {
        paraformer: {
          model: MODEL_FILE
        },
        tokens: TOKENS_FILE,
        numThreads: 2,
        provider: 'cpu',
        debug: 0
      }
    });
    console.log(`[ASR] 本地离线中文语音模型已就绪（耗时 ${Date.now() - t0} ms）`);
    return recognizer;
  } catch (err) {
    loadError = err;
    console.error('[ASR] 离线语音引擎加载失败：', err.message);
    throw err;
  } finally {
    isLoading = false;
  }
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

  // Linear resample to 16000 Hz if needed
  let samples = mono;
  let targetRate = sampleRate;
  if (sampleRate !== 16000 && sampleRate > 0) {
    const ratio = sampleRate / 16000;
    const newLen = Math.max(1, Math.round(mono.length / ratio));
    const resampled = new Float32Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const srcIdx = i * ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(mono.length - 1, i0 + 1);
      const frac = srcIdx - i0;
      resampled[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
    }
    samples = resampled;
    targetRate = 16000;
  }

  return {
    sampleRate: targetRate,
    samples,
    durationSec: Number((samples.length / targetRate).toFixed(1))
  };
}

function transcribeWavBuffer(wavBuffer) {
  const rec = initRecognizer();
  const { sampleRate, samples, durationSec } = parseWavBuffer(wavBuffer);
  if (samples.length < 1600) {
    return { text: '', durationSec, elapsedMs: 0 };
  }
  const t0 = Date.now();
  const stream = rec.createStream();
  stream.acceptWaveform({ sampleRate, samples });
  rec.decode(stream);
  const result = rec.getResult(stream);
  const text = String(result?.text || '').trim();
  return {
    text,
    durationSec,
    elapsedMs: Date.now() - t0
  };
}

module.exports = {
  getAsrStatus,
  initRecognizer,
  parseWavBuffer,
  transcribeWavBuffer
};
