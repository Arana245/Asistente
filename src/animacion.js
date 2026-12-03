// Motor de animación: dibuja la foto del personaje sobre una malla en WebGL
// y la deforma un poco en cada cuadro (respiración, balanceo, pelo,
// inclinación, cabeceo al hablar, cabeza caída al dormir).
// Los pies quedan fijos; cuanto más arriba, más se mueve.

(function () {
  const COLUMNAS = 24, FILAS = 48;
  // Margen extra del lienzo alrededor de la imagen, para que lo deformado no se corte.
  const MARGEN_X = 0.08, MARGEN_Y = 0.05;

  const VERTICES = `
    attribute vec2 aUV;
    uniform float uT, uVoltear, uInclinar, uHablar, uDormir, uRitmo;
    uniform vec2 uMargen;
    varying vec2 vUV;
    void main() {
      float h = 1.0 - aUV.y;            // 0 en los pies, 1 arriba
      vec2 p = aUV;
      float resp = sin(uT * uRitmo);

      // Balanceo lento de todo el cuerpo + inclinación (pies fijos).
      p.x += (sin(uT * 0.9) * 0.007 + uInclinar * 0.06) * h * h;

      // Respiración: el pecho se ensancha un poco y los hombros suben.
      float pecho = exp(-pow((h - 0.68) / 0.13, 2.0));
      p.x += (aUV.x - 0.5) * resp * 0.012 * pecho;
      p.y -= (resp * 0.5 + 0.5) * 0.006 * smoothstep(0.45, 1.0, h);

      // Cabeza y pelo: vaivén suave, cabeceo al hablar, cae al dormir.
      float cabeza = smoothstep(0.72, 1.0, h);
      p.x += sin(uT * 1.7 + aUV.y * 3.0) * 0.005 * cabeza;
      p.y += sin(uT * 9.0) * 0.006 * uHablar * cabeza + sin(uT * 9.0) * 0.002 * uHablar * h;
      p.y += uDormir * 0.018 * cabeza;
      p.x += uDormir * 0.025 * cabeza * cabeza;

      vUV = vec2(uVoltear > 0.5 ? 1.0 - aUV.x : aUV.x, aUV.y);
      float cx = (p.x + uMargen.x) / (1.0 + 2.0 * uMargen.x);
      float cy = (p.y + uMargen.y) / (1.0 + uMargen.y);
      gl_Position = vec4(cx * 2.0 - 1.0, 1.0 - cy * 2.0, 0.0, 1.0);
    }`;

  const FRAGMENTOS = `
    precision mediump float;
    uniform sampler2D uTex;
    varying vec2 vUV;
    void main() { gl_FragColor = texture2D(uTex, vUV); }`;

  class Animador {
    constructor(lienzo) {
      this.lienzo = lienzo;
      // Valores que cambian desde fuera; se suavizan hacia su "objetivo".
      this.param = { inclinar: 0, hablar: 0, dormir: 0 };
      this.objetivo = { inclinar: 0, hablar: 0, dormir: 0 };
      this.voltear = false;
      this.listo = false;
      // Cuadros por segundo: la respiración y el pelo se mueven despacio, así
      // que 24 FPS se ven fluidos y gastan mucho menos que 60.
      this.fps = 24;
      this.ultimoDibujo = 0;
      this.inicio = performance.now();
      this.anterior = this.inicio;
      this.gl = lienzo.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: true })
             || lienzo.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true });
      if (!this.gl) throw new Error('WebGL no disponible');
      this.webgl2 = typeof WebGL2RenderingContext !== 'undefined' && this.gl instanceof WebGL2RenderingContext;
      this.prepararPrograma();
      this.prepararMalla();
      this.programarCuadro(0);
    }

    prepararPrograma() {
      const gl = this.gl;
      const compilar = (tipo, fuente) => {
        const s = gl.createShader(tipo);
        gl.shaderSource(s, fuente);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        return s;
      };
      const prog = gl.createProgram();
      gl.attachShader(prog, compilar(gl.VERTEX_SHADER, VERTICES));
      gl.attachShader(prog, compilar(gl.FRAGMENT_SHADER, FRAGMENTOS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      this.prog = prog;
      this.u = {};
      for (const n of ['uT', 'uVoltear', 'uInclinar', 'uHablar', 'uDormir', 'uRitmo', 'uMargen', 'uTex']) {
        this.u[n] = gl.getUniformLocation(prog, n);
      }
      gl.uniform2f(this.u.uMargen, MARGEN_X, MARGEN_Y);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    prepararMalla() {
      const gl = this.gl;
      const uv = [];
      for (let f = 0; f <= FILAS; f++) for (let c = 0; c <= COLUMNAS; c++) uv.push(c / COLUMNAS, f / FILAS);
      const ind = [];
      const w = COLUMNAS + 1;
      for (let f = 0; f < FILAS; f++) for (let c = 0; c < COLUMNAS; c++) {
        const a = f * w + c, b = a + 1, d = a + w, e = d + 1;
        ind.push(a, d, b, b, d, e);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(this.prog, 'aUV');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ind), gl.STATIC_DRAW);
      this.numIndices = ind.length;
    }

    cargar(bitmap) {
      this.reanudar();
      const gl = this.gl;
      if (this.textura) gl.deleteTexture(this.textura);
      this.textura = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.textura);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (this.webgl2) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      this.proporcion = bitmap.width / bitmap.height;
      this.listo = true;
    }

    // Ajusta el lienzo para que la imagen ocupe como máximo ancho x alto (px CSS).
    ajustar(anchoMax, altoMax) {
      if (!this.proporcion) return;
      let alto = altoMax, ancho = alto * this.proporcion;
      if (ancho > anchoMax) { ancho = anchoMax; alto = ancho / this.proporcion; }
      const cssW = ancho * (1 + 2 * MARGEN_X), cssH = alto * (1 + MARGEN_Y);
      // Evita lienzos enormes en pantallas HiDPI; 1.5x conserva buena nitidez con menos GPU.
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      this.lienzo.style.width = cssW + 'px';
      this.lienzo.style.height = cssH + 'px';
      this.lienzo.width = Math.round(cssW * dpr);
      this.lienzo.height = Math.round(cssH * dpr);
      this.gl.viewport(0, 0, this.lienzo.width, this.lienzo.height);
    }

    // Rectángulo (en px de la ventana) que ocupa la imagen sin deformar.
    rectImagen() {
      const r = this.lienzo.getBoundingClientRect();
      const w = r.width / (1 + 2 * MARGEN_X), h = r.height / (1 + MARGEN_Y);
      return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h), width: w, height: h };
    }

    // Con un avatar de video el lienzo no se usa: se detiene por completo
    // (sin temporizadores ni dibujo) y se libera la textura.
    pausar() {
      this.pausado = true;
      clearTimeout(this.temporizadorCuadro);
      if (this.textura) { this.gl.deleteTexture(this.textura); this.textura = null; }
      this.listo = false;
    }

    reanudar() {
      if (!this.pausado) return;
      this.pausado = false;
      this.programarCuadro(0);
    }

    programarCuadro(espera) {
      if (this.pausado) return;
      clearTimeout(this.temporizadorCuadro);
      this.temporizadorCuadro = setTimeout(() => requestAnimationFrame((t) => this.cuadro(t)), Math.max(0, espera));
    }

    cuadro(ahora) {
      if (!this.listo) { this.programarCuadro(250); return; }
      const intervalo = 1000 / Math.max(1, this.fps);
      const transcurrido = ahora - this.ultimoDibujo;
      if (transcurrido < intervalo - 1) {
        // requestAnimationFrame llama a 60 Hz; dormir el tiempo restante evita
        // ejecutar callbacks y despertar el renderer entre cuadros visibles.
        this.programarCuadro(intervalo - transcurrido - 16);
        return;
      }
      this.ultimoDibujo = ahora;
      const dt = Math.min(0.2, (ahora - this.anterior) / 1000);
      this.anterior = ahora;
      const k = 1 - Math.exp(-dt * 6);
      for (const n in this.param) this.param[n] += (this.objetivo[n] - this.param[n]) * k;

      const gl = this.gl;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(this.u.uT, (ahora - this.inicio) / 1000);
      gl.uniform1f(this.u.uVoltear, this.voltear ? 1 : 0);
      gl.uniform1f(this.u.uInclinar, this.param.inclinar);
      gl.uniform1f(this.u.uHablar, this.param.hablar);
      gl.uniform1f(this.u.uDormir, this.param.dormir);
      gl.uniform1f(this.u.uRitmo, 1.6 - this.param.dormir * 0.7);
      gl.drawElements(gl.TRIANGLES, this.numIndices, gl.UNSIGNED_SHORT, 0);
      this.programarCuadro(intervalo - 16);
    }
  }

  window.Animador = Animador;
})();
