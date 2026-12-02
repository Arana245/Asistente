// Dictado por voz: graba el micrófono y lo convierte a texto con Whisper,
// que corre en tu PC (tarjeta de video si se puede). El modelo se descarga
// la primera vez y queda guardado. El "worker" se cierra tras 3 minutos sin
// usarse para liberar memoria.

(function () {
  const INACTIVIDAD_MS = 3 * 60 * 1000;

  class Dictado {
    constructor() {
      this.worker = null;
      this.pendiente = null;
      this.temporizador = null;
      this.alProgreso = () => {};
    }

    async iniciar() {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      this.trozos = [];
      this.grabadora = new MediaRecorder(this.stream, { mimeType: 'audio/webm;codecs=opus' });
      this.grabadora.ondataavailable = (e) => { if (e.data.size) this.trozos.push(e.data); };
      this.grabadora.start();
      this.inicio = performance.now();
    }

    cancelar() {
      try { this.grabadora?.stop(); } catch { /* ya parada */ }
      this.stream?.getTracks().forEach(t => t.stop());
      this.grabadora = null;
    }

    // Detiene la grabación y devuelve el texto.
    async detener(modelo) {
      const g = this.grabadora;
      if (!g) return '';
      const parada = new Promise(r => { g.onstop = r; });
      g.stop();
      await parada;
      this.stream.getTracks().forEach(t => t.stop());
      this.grabadora = null;
      if (performance.now() - this.inicio < 400) return '';

      const blob = new Blob(this.trozos, { type: 'audio/webm' });
      const ctx = new AudioContext({ sampleRate: 16000 });
      const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
      const muestras = audio.getChannelData(0).slice();
      ctx.close();
      return this.transcribir(muestras, modelo);
    }

    transcribir(muestras, modelo) {
      clearTimeout(this.temporizador);
      if (!this.worker) {
        this.worker = new Worker('voz-worker.js', { type: 'module' });
        this.worker.onmessage = (e) => this.mensaje(e.data);
        this.worker.onerror = (e) => this.fallo(new Error(e.message || 'Error en el reconocimiento de voz.'));
      }
      return new Promise((resolve, reject) => {
        this.pendiente = { resolve, reject };
        this.worker.postMessage({ tipo: 'transcribir', audio: muestras, modelo }, [muestras.buffer]);
      });
    }

    mensaje(d) {
      if (d.tipo === 'progreso') { this.alProgreso(d); return; }
      const p = this.pendiente;
      this.pendiente = null;
      this.programarCierre();
      if (!p) return;
      if (d.tipo === 'resultado') p.resolve(d.texto.trim());
      else p.reject(new Error(d.error || 'No se pudo transcribir.'));
    }

    fallo(err) {
      this.pendiente?.reject(err);
      this.pendiente = null;
      this.worker?.terminate();
      this.worker = null;
    }

    programarCierre() {
      clearTimeout(this.temporizador);
      this.temporizador = setTimeout(() => { this.worker?.terminate(); this.worker = null; }, INACTIVIDAD_MS);
    }
  }

  window.Dictado = Dictado;
})();
