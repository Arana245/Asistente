// Worker de reconocimiento de voz (Whisper con transformers.js).
// Intenta usar la tarjeta de video (WebGPU) y, si no se puede, el procesador.
import { pipeline, env } from './node_modules/@huggingface/transformers/dist/transformers.min.js';

env.allowLocalModels = false;
// Los archivos del motor ONNX se sirven desde la app (no desde internet).
env.backends.onnx.wasm.wasmPaths = 'app://local/node_modules/onnxruntime-web/dist/';
// Limita los hilos para reducir los picos de CPU al transcribir en WASM.
// WebGPU no usa este límite para el cálculo principal del modelo.
env.backends.onnx.wasm.numThreads = 2;

const MODELOS = {
  base: 'onnx-community/whisper-base',   // ~150 MB, rápido
  small: 'onnx-community/whisper-small', // ~500 MB, más preciso
};

let asr = null;
let cargado = null; // clave del modelo cargado

async function cargar(modelo) {
  const clave = MODELOS[modelo] ? modelo : 'base';
  if (asr && cargado === clave) return asr;
  if (asr) { await asr.dispose?.(); asr = null; }
  const progreso = (p) => {
    if (p.status === 'progress' && p.total) {
      self.postMessage({ tipo: 'progreso', archivo: p.file, porcentaje: Math.round((p.loaded / p.total) * 100) });
    } else if (p.status === 'ready') {
      self.postMessage({ tipo: 'progreso', listo: true });
    }
  };
  const usarGPU = !!self.navigator?.gpu && !!(await self.navigator.gpu.requestAdapter().catch(() => null));
  try {
    asr = await pipeline('automatic-speech-recognition', MODELOS[clave], usarGPU
      ? { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, progress_callback: progreso }
      : { device: 'wasm', dtype: 'q8', progress_callback: progreso });
  } catch (e) {
    if (!usarGPU) throw e;
    asr = await pipeline('automatic-speech-recognition', MODELOS[clave], { device: 'wasm', dtype: 'q8', progress_callback: progreso });
  }
  cargado = clave;
  return asr;
}

self.onmessage = async (e) => {
  const { tipo, audio, modelo } = e.data;
  if (tipo !== 'transcribir') return;
  try {
    const t = await cargar(modelo);
    const r = await t(audio, { language: 'spanish', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
    self.postMessage({ tipo: 'resultado', texto: r.text || '' });
  } catch (err) {
    self.postMessage({ tipo: 'error', error: String(err?.message || err) });
  }
};
