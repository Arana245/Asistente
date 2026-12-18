// Ventana de un personaje: animación y comportamientos, avisos, Pomodoro,
// arrastre, clics que atraviesan lo transparente y chat (con portapapeles,
// captura de pantalla, dictado por voz y expresiones).
const api = window.asistente;
const MI_ID = new URLSearchParams(location.search).get('id');

const $ = (s) => document.querySelector(s);
const chat = $('#chat');
const mensajes = $('#mensajes');
const entrada = $('#entrada');
const formulario = $('#formulario');
const btnEnviar = $('#btn-enviar');
const btnVoz = $('#btn-voz');
const figura = $('#figura');
const giro = $('#giro');
const lienzo = $('#lienzo');
const imagen = $('#imagen');
const video = $('#video');
const marcoVideo = $('#video-marco');
let modoVideo = false;      // el avatar actual es un video WebM
let videoVolteado = false;
const globo = $('#globo');
const globoTexto = $('#globo-texto');
const globoOk = $('#globo-ok');
const globoAccion = $('#globo-accion');
const zzz = $('#zzz');
const confeti = $('#confeti');
const decoracion = $('#decoracion');
const insigniaPomodoro = $('#pomodoro');
const cajaAdjuntos = $('#adjuntos');
const sugerencia = $('#sugerencia');

let estado = null;
let mascara = null;
let ignorando = true;
let arrastre = null;
let enviando = false;
let temporizadorGlobo = null;
let temporizadorSaludo = null;
let historialCargado = false;

const SALUDOS = [
  '¿Te ayudo en algo? 😊',
  '¡Sigo aquí si me necesitas!',
  'Haz clic en mí para platicar.',
  '¡Tú puedes con todo lo de hoy!',
  '¿Necesitas que te recuerde algo?',
];

// ---------- Motor de animación ----------

let animador = null;
try {
  animador = new Animador(lienzo);
} catch (e) {
  console.warn('Sin WebGL, se usa la animación sencilla:', e);
  document.body.classList.add('sin-webgl');
}

function ajustarLienzo() {
  if (!animador) return;
  const r = figura.getBoundingClientRect();
  animador.ajustar(r.width * 0.86, r.height / 1.05);
}
window.addEventListener('resize', ajustarLienzo);

// Imágenes (base y expresiones) ya decodificadas, con su silueta para el ratón.
const cacheImagenes = new Map(); // url -> Promise<{bitmap, mascara}>
const esUrlVideo = (url) => /\.webm(\?|$)/i.test(String(url || ''));

function cargarRecurso(url) {
  if (esUrlVideo(url)) return Promise.resolve({ video: true }); // los videos no se precargan
  if (!cacheImagenes.has(url)) {
    cacheImagenes.set(url, (async () => {
      const blob = await (await fetch(url)).blob();
      const bitmap = await createImageBitmap(blob);
      return { bitmap, mascara: calcularMascara(bitmap) };
    })());
  }
  return cacheImagenes.get(url);
}

// Silueta reducida (1 = opaco) para saber cuándo el cursor está sobre la figura.
function calcularMascara(bitmap) {
  const ancho = 160, alto = Math.max(1, Math.round(bitmap.height * ancho / bitmap.width));
  const c = new OffscreenCanvas(ancho, alto);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0, ancho, alto);
  const px = g.getImageData(0, 0, ancho, alto).data;
  const datos = new Uint8Array(ancho * alto);
  for (let i = 0; i < datos.length; i++) datos[i] = px[i * 4 + 3] > 40 ? 1 : 0;
  return { ancho, alto, datos };
}

let expresionActual = 'normal';
let temporizadorExpresion = null;

async function ponerExpresion(clave) {
  const p = estado?.personaje;
  if (!p) return;
  const url = (clave !== 'normal' && p.expresiones?.[clave]) || p.url;
  const destino = url === p.url ? 'normal' : clave;
  if (destino === expresionActual && (modoVideo || animador?.listo)) return;
  expresionActual = destino;
  if (esUrlVideo(url)) { await ponerVideo(url); return; }
  try {
    const r = await cargarRecurso(url);
    if (expresionActual !== destino) return; // cambió mientras cargaba
    quitarVideo();
    imagen.src = url;
    mascara = r.mascara;
    if (animador) {
      if (animador.listo) reiniciarClase(giro, 'girando', 280);
      animador.cargar(r.bitmap);
      ajustarLienzo();
    }
  } catch (e) { console.warn('No se pudo cargar la imagen', e); }
}

function volverANormalLuego(ms = 8000) {
  clearTimeout(temporizadorExpresion);
  temporizadorExpresion = setTimeout(() => { if (!enviando) ponerExpresion('normal'); }, ms);
}

// ---------- Avatar de video ----------
// Se muestra con el reproductor del navegador (respeta el canal alfa de VP9)
// y la animación WebGL se pausa. La silueta para el ratón se recalcula del
// cuadro actual unas veces por segundo, en miniatura (160 px de ancho).

let temporizadorMascaraVideo = null;
// Leer la silueta de un cuadro obliga a copiarlo de la tarjeta de video al
// procesador: hacerlo cada 0,4 s duplicaba lo que gasta un personaje de video.
// Solo se lee mientras se aprende el recorte (los primeros segundos del video)
// y mientras el ratón está cerca (para saber si los clics caen en la figura).
let aprendiendoRecorteHasta = 0;
let cursorCercaHasta = 0;
let horaMascara = 0;
const siluetaNecesaria = () => Date.now() < aprendiendoRecorteHasta || Date.now() < cursorCercaHasta;
function revisarSilueta() { if (siluetaNecesaria()) actualizarMascaraVideo(); }
const lienzoMascara = new OffscreenCanvas(1, 1);
const ctxMascara = lienzoMascara.getContext('2d', { willReadFrequently: true });

async function ponerVideo(url) {
  animador?.pausar();
  if (!modoVideo && animador?.listo === false && expresionActual) reiniciarClase(giro, 'girando', 280);
  modoVideo = true;
  document.body.classList.add('modo-video');
  marcoVideo.style.setProperty('--escala-video', videoVolteado ? -1 : 1);
  if (video.dataset.url !== url) {
    video.dataset.url = url;
    recorteVideo = null; // se vuelve a calcular para el video nuevo
    aprendiendoRecorteHasta = Date.now() + 12000;
    video.src = url;
    await new Promise((resolve) => {
      const listo = () => { video.removeEventListener('loadeddata', listo); video.removeEventListener('error', listo); resolve(); };
      video.addEventListener('loadeddata', listo);
      video.addEventListener('error', listo);
    });
    if (video.error) { console.warn('No se pudo reproducir el video del personaje:', video.error.message || video.error.code); return; }
  }
  actualizarMascaraVideo();
  acomodarVideo();
  actualizarReproduccion();
}

function quitarVideo() {
  if (!modoVideo) return;
  modoVideo = false;
  document.body.classList.remove('modo-video');
  clearInterval(temporizadorMascaraVideo); temporizadorMascaraVideo = null;
  video.pause();
  video.removeAttribute('src'); delete video.dataset.url;
  video.load(); // libera el decodificador
  // Si el personaje es una foto, la ventana vuelve a su forma normal.
  if (!estado?.personaje?.video && ultimaProporcion !== null) { ultimaProporcion = null; api.fijarProporcion(0.62); }
}

// Silueta del cuadro actual (mismo formato que la de las imágenes).
function actualizarMascaraVideo() {
  if (!modoVideo || !video.videoWidth) return;
  const ancho = 160, alto = Math.max(1, Math.round(video.videoHeight * ancho / video.videoWidth));
  if (lienzoMascara.width !== ancho || lienzoMascara.height !== alto) { lienzoMascara.width = ancho; lienzoMascara.height = alto; }
  ctxMascara.clearRect(0, 0, ancho, alto);
  ctxMascara.drawImage(video, 0, 0, ancho, alto);
  const px = ctxMascara.getImageData(0, 0, ancho, alto).data;
  horaMascara = Date.now();
  const datos = new Uint8Array(ancho * alto);
  for (let i = 0; i < datos.length; i++) datos[i] = px[i * 4 + 3] > 40 ? 1 : 0;
  mascara = { ancho, alto, datos };
  ampliarRecorte(datos, ancho, alto);
}

// ---------- Recorte automático del espacio vacío del video ----------
// Muchos videos traen mucho espacio transparente alrededor de la figura.
// Se junta la zona con figura de los cuadros que se van viendo (así no se
// corta un brazo que se mueve) y el video se amplía para que esa zona llene
// el tamaño elegido, como pasa con las fotos. No cambia el archivo.

let ultimaProporcion = null;
let recorteVideo = null; // { x0, y0, x1, y1 } en proporción del cuadro (0–1)

function ampliarRecorte(datos, ancho, alto) {
  // Se cuentan los píxeles con figura por columna y por fila, y solo valen las
  // que tienen varios: así los píxeles sueltos de las orillas (pelo, ruido
  // del canal alfa) no hacen que el recorte tome todo el cuadro.
  const columnas = new Uint16Array(ancho), filas = new Uint16Array(alto);
  for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) {
    if (datos[y * ancho + x]) { columnas[x]++; filas[y]++; }
  }
  const minColumna = Math.max(3, Math.round(alto * 0.015)), minFila = Math.max(2, Math.round(ancho * 0.015));
  let x0 = 0, x1 = ancho - 1, y0 = 0, y1 = alto - 1;
  while (x0 < ancho && columnas[x0] < minColumna) x0++;
  while (x1 >= 0 && columnas[x1] < minColumna) x1--;
  while (y0 < alto && filas[y0] < minFila) y0++;
  while (y1 >= 0 && filas[y1] < minFila) y1--;
  if (x1 < x0 || y1 < y0) return; // cuadro vacío
  // Un pequeño margen para no rozar el borde.
  const m = 2;
  const nuevo = { x0: Math.max(0, x0 - m) / ancho, y0: Math.max(0, y0 - m) / alto, x1: Math.min(ancho, x1 + 1 + m) / ancho, y1: Math.min(alto, y1 + 1 + m) / alto };
  const r = recorteVideo;
  if (!r) { recorteVideo = nuevo; acomodarVideo(); return; }
  const unido = { x0: Math.min(r.x0, nuevo.x0), y0: Math.min(r.y0, nuevo.y0), x1: Math.max(r.x1, nuevo.x1), y1: Math.max(r.y1, nuevo.y1) };
  // Solo se reacomoda si creció de verdad (evita saltitos por ruido).
  if (r.x0 - unido.x0 > 0.01 || r.y0 - unido.y0 > 0.01 || unido.x1 - r.x1 > 0.01 || unido.y1 - r.y1 > 0.01) { recorteVideo = unido; acomodarVideo(); }
}

// Tamaño del marco y posición del video dentro, según el recorte.
function acomodarVideo() {
  if (!modoVideo || !video.videoWidth) return;
  const r = recorteVideo || { x0: 0, y0: 0, x1: 1, y1: 1 };
  const vw = video.videoWidth, vh = video.videoHeight;
  const anchoZona = (r.x1 - r.x0) * vw, altoZona = (r.y1 - r.y0) * vh;
  // Pide una ventana con la forma del video (sin el espacio vacío) para que
  // pueda ocupar todo el alto elegido; si es angosto, se queda la normal.
  const proporcion = Math.round((anchoZona / altoZona) * (0.97 / 0.92) * 100) / 100;
  if (proporcion !== ultimaProporcion) { ultimaProporcion = proporcion; api.fijarProporcion(proporcion); }
  const caja = figura.getBoundingClientRect();
  const escala = Math.min((caja.width * 0.92) / anchoZona, (caja.height * 0.97) / altoZona);
  if (!Number.isFinite(escala) || escala <= 0) return;
  Object.assign(marcoVideo.style, { width: Math.round(anchoZona * escala) + 'px', height: Math.round(altoZona * escala) + 'px' });
  Object.assign(video.style, {
    width: Math.round(vw * escala) + 'px', height: Math.round(vh * escala) + 'px',
    left: Math.round(-r.x0 * vw * escala) + 'px', top: Math.round(-r.y0 * vh * escala) + 'px',
  });
}
window.addEventListener('resize', acomodarVideo);

// Reproduce solo cuando hace falta: en pausa si duerme, en modo ahorro o
// si la ventana no se ve (menos trabajo para el procesador).
function actualizarReproduccion() {
  if (!modoVideo) return;
  const reproducir = !document.hidden && modo !== 'durmiendo' && !estado?.ahorro;
  if (reproducir && video.paused) video.play().catch(() => {});
  else if (!reproducir && !video.paused) video.pause();
  clearInterval(temporizadorMascaraVideo);
  temporizadorMascaraVideo = reproducir ? setInterval(revisarSilueta, 400) : null;
  if (!reproducir) actualizarMascaraVideo();
}
document.addEventListener('visibilitychange', actualizarReproduccion);

// Fin del video: como se reproduce en bucle no hay evento 'ended'; se detecta
// cuando el tiempo vuelve al principio. Sirve para "cambiar de personaje al
// terminar el video" (el proceso principal decide si toca cambiar).
let tiempoAnteriorVideo = 0;
video.addEventListener('timeupdate', () => {
  const t = video.currentTime;
  const dio_la_vuelta = t + 0.3 < tiempoAnteriorVideo && tiempoAnteriorVideo > video.duration * 0.5;
  tiempoAnteriorVideo = t;
  if (dio_la_vuelta && modoVideo && expresionActual === 'normal' && estado?.personaje?.video) api.videoTermino();
});

// Rectángulo que ocupa el video dentro de su caja (object-fit: contain).
function rectVideo() {
  if (!video.videoWidth) return null;
  const r = video.getBoundingClientRect();
  const escala = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * escala, h = video.videoHeight * escala;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h), width: w, height: h };
}

function rectFigura() {
  if (modoVideo) return rectVideo();
  if (animador?.listo) return animador.rectImagen();
  if (!imagen.complete || !imagen.naturalWidth) return null;
  return imagen.getBoundingClientRect();
}

// ---------- Estado ----------

async function aplicarEstado(nuevo) {
  const anterior = estado;
  estado = nuevo;
  document.documentElement.style.setProperty('--ancho-personaje', nuevo.anchoPersonaje + 'px');
  document.documentElement.style.setProperty('--ancho-chat', nuevo.anchoChat + 'px');
  requestAnimationFrame(ajustarLienzo);
  if ((!nuevo.pasear || nuevo.ahorro) && modo === 'caminando') detener();
  if (nuevo.ahorro) inclinarCursor = 0;
  actualizarReproduccion();
  fijarFps();

  const p = nuevo.personaje;
  $('#chat-nombre').textContent = p ? p.nombre : 'Asistente';
  if (!p) return;
  const cambioImagen = !anterior || anterior.personaje?.url !== p.url
    || JSON.stringify(anterior.personaje?.expresiones) !== JSON.stringify(p.expresiones);
  if (cambioImagen) {
    expresionActual = '';
    await ponerExpresion('normal');
    if (!anterior) reiniciarClase(figura, 'entrando', 500);
    // Precarga las expresiones en segundo plano para que el cambio sea instantáneo.
    Object.values(p.expresiones || {}).forEach(u => cargarRecurso(u).catch(() => {}));
  }
  actualizarPomodoro(nuevo.pomodoro);
  pintarDecoracion();
}

// ---------- Decoraciones de temporada ----------
// Un adorno pequeño junto a los pies (no se mueve con la animación, así que
// no puede desacomodarse). Se revisa al cambiar el estado y a medianoche.

function adornoDeHoy() {
  const d = new Date(), m = d.getMonth() + 1, dia = d.getDate();
  const mmdd = `${String(m).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  if (estado?.cumpleanos && estado.cumpleanos === mmdd) return '🎂';
  if ((m === 12 && dia === 31) || (m === 1 && dia === 1)) return '🎆';
  if (m === 12 || (m === 1 && dia <= 6)) return '🎄';
  if (m === 2 && dia === 14) return '💝';
  if (m === 9 && dia >= 15 && dia <= 16) return '🇲🇽';
  if (m === 10 && dia >= 25) return '🎃';
  if (m === 11 && dia <= 2) return '🌼';
  return '';
}
let temporizadorDecoracion = null;
function pintarDecoracion() {
  const adorno = estado?.decoraciones ? adornoDeHoy() : '';
  decoracion.textContent = adorno;
  decoracion.hidden = !adorno;
  clearTimeout(temporizadorDecoracion);
  const manana = new Date(); manana.setHours(24, 0, 30, 0);
  temporizadorDecoracion = setTimeout(pintarDecoracion, manana - Date.now());
}

api.obtenerEstado().then((e) => {
  aplicarEstado(e);
  if (!new URLSearchParams(location.search).has('rotacion')) setTimeout(() => mostrarGlobo('¡Hola! Haz clic en mí para platicar.', 5000), 900);
  programarSaludo();
  programarAccion(5000 + Math.random() * 5000);
});
api.alCambiarEstado(aplicarEstado);
api.alAbrirChat(() => abrirChat());
api.alChatBorrado(() => { mensajes.innerHTML = ''; historialCargado = true; if (!chat.hidden) mostrarVacio(); });

function reiniciarClase(el, clase, ms) {
  el.classList.remove(clase);
  void el.offsetWidth; // reinicia la animación CSS
  el.classList.add(clase);
  clearTimeout(el['_t_' + clase]);
  el['_t_' + clase] = setTimeout(() => el.classList.remove(clase), ms);
}

// ---------- Comportamientos ----------
// modo: 'quieto' | 'caminando' | 'durmiendo'

let modo = 'quieto';
let direccion = 1;
let temporizadorAccion = null;
let inclinarCursor = 0;
let inclinarExtra = 0;
let caminata = null;

function libre() {
  return chat.hidden && !arrastre && !enviando && modo === 'quieto' && globo.hidden;
}

function programarAccion(ms) {
  clearTimeout(temporizadorAccion);
  temporizadorAccion = setTimeout(accionAleatoria, ms ?? 8000 + Math.random() * 16000);
}

let ultimoBostezo = 0;
function esDeNoche() { const h = new Date().getHours(); return h >= 23 || h < 5; }

// De noche, de vez en cuando bosteza (como mucho cada 40 minutos).
function bostezar() {
  ultimoBostezo = Date.now();
  inclinarExtra = -0.2;
  setTimeout(() => { inclinarExtra = 0.12; }, 900);
  setTimeout(() => { inclinarExtra = 0; }, 1900);
  if (estado?.saludosAleatorios) {
    const frases = ['🥱 Ya es tarde… ¿no deberías descansar?', '🥱 *bostezo* Uy, qué sueño…', '🥱 La noche está tranquila. No te desveles mucho.'];
    mostrarGlobo(frases[Math.floor(Math.random() * frases.length)], 5000);
  }
}

function accionAleatoria() {
  if (estado?.ahorro) { programarAccion(45000 + Math.random() * 30000); return; }
  if (libre()) {
    if (esDeNoche() && Date.now() - ultimoBostezo > 40 * 60000 && Math.random() < 0.3) { bostezar(); programarAccion(); return; }
    const r = Math.random();
    if (estado?.pasear && !estado?.ahorro && r < 0.5) { caminar(); return; }
    if (r < 0.8) mirarAlrededor();
    else saltito();
  }
  programarAccion();
}

// Cuadros por segundo según la situación. La respiración es lenta, así que
// 10–15 FPS se ven bien; con muchos personajes en pantalla se baja más para
// que la tarjeta de video no tenga que recomponer tantas ventanas.
function fijarFps() {
  if (!animador) return;
  const n = estado?.enPantalla?.length || 1;
  const base = estado?.ahorro ? 4 : n >= 5 ? 6 : n >= 3 ? 8 : 12;
  if (modo === 'caminando' || arrastre) animador.fps = 24;
  else if (modo === 'durmiendo') animador.fps = Math.min(2, base);
  else animador.fps = base;
}

function voltearHacia(dir) {
  const voltear = dir < 0;
  if (modoVideo) {
    if (videoVolteado === voltear) return;
    reiniciarClase(giro, 'girando', 280);
    setTimeout(() => { videoVolteado = voltear; marcoVideo.style.setProperty('--escala-video', voltear ? -1 : 1); }, 140);
    return;
  }
  if (!animador) return;
  if (animador.voltear === voltear) return;
  reiniciarClase(giro, 'girando', 280);
  setTimeout(() => { animador.voltear = voltear; }, 140);
}

// Camina hasta x (posición de la ventana). Devuelve una promesa al llegar.
async function caminarA(objetivo, velocidad = 70) {
  const lim = await api.obtenerLimites();
  if (!lim) return;
  objetivo = Math.round(objetivo);
  let x = lim.ventana.x;
  if (Math.abs(objetivo - x) < 4) return;
  direccion = objetivo > x ? 1 : -1;
  voltearHacia(direccion);
  modo = 'caminando';
  fijarFps();
  await new Promise(r => setTimeout(r, 300));
  if (modo !== 'caminando') return;
  figura.classList.add('caminando');

  return new Promise((resolve) => {
    let acumulado = 0, anterior = performance.now();
    caminata = { activa: true, resolve };
    const yo = caminata;
    // ~30 pasos por segundo: suficiente para verse fluido moviendo la ventana.
    const paso = () => {
      if (!yo.activa) return;
      const ahora = performance.now();
      const dt = Math.min(0.1, (ahora - anterior) / 1000);
      anterior = ahora;
      acumulado += velocidad * dt * direccion;
      const entero = Math.trunc(acumulado);
      if (entero) {
        const restante = objetivo - x;
        const mov = Math.abs(entero) > Math.abs(restante) ? restante : entero;
        x += mov;
        acumulado -= entero;
        api.moverVentana(mov, 0);
      }
      if (x === objetivo) { terminarCaminata(); return; }
      yo.t = setTimeout(paso, 33);
    };
    paso();
  });
}

async function caminar() {
  const lim = await api.obtenerLimites();
  if (!lim || !libre()) { programarAccion(); return; }
  const { ventana: v, area } = lim;
  // Sobre una ventana: camina por su borde o, a veces, se baja.
  if (sentada) {
    if (Math.random() < 0.25) { await api.bajarDeVentana(); programarAccion(); return; }
    if (sentada.maxX - sentada.minX > 40) {
      await caminarA(sentada.minX + Math.random() * (sentada.maxX - sentada.minX), 45 + Math.random() * 20);
      return;
    }
    programarAccion(); return;
  }
  // A veces se sube a la ventana activa o cruza a otro monitor.
  const r = Math.random();
  if (estado?.subirseVentanas && r < 0.2 && await subirseAVentana()) { programarAccion(); return; }
  if (estado?.cambiarMonitor && r > 0.8 && (lim.pantallas || []).length > 1 && await cruzarMonitor(lim)) { programarAccion(); return; }
  const minX = area.x - 10, maxX = area.x + area.width - v.width + 10;
  let objetivo;
  do { objetivo = minX + Math.random() * (maxX - minX); }
  while (Math.abs(objetivo - v.x) < 120 && maxX - minX > 300);
  await caminarA(objetivo, 60 + Math.random() * 25);
}

function terminarCaminata() {
  const c = caminata;
  if (c) { c.activa = false; clearTimeout(c.t); }
  caminata = null;
  figura.classList.remove('caminando');
  if (modo === 'caminando') modo = 'quieto';
  fijarFps();
  c?.resolve();
  setTimeout(() => { if (modo === 'quieto' && !arrastre) voltearHacia(1); }, 1500 + Math.random() * 2500);
  programarAccion();
}

function detener() { if (modo === 'caminando') terminarCaminata(); }

function mirarAlrededor() {
  const lado = Math.random() < 0.5 ? -1 : 1;
  inclinarExtra = 0.35 * lado;
  setTimeout(() => { inclinarExtra = -0.25 * lado; }, 1300);
  setTimeout(() => { inclinarExtra = 0; }, 2400);
}

function saltito() { reiniciarClase(figura, 'saltando', 560); }

function dormir() {
  if (modo === 'durmiendo' || !chat.hidden || enviando) return;
  detener();
  modo = 'durmiendo';
  if (!globo.classList.contains('persistente')) globo.hidden = true;
  figura.classList.add('durmiendo');
  zzz.hidden = false;
  if (animador) animador.objetivo.dormir = 1;
  fijarFps();
  actualizarReproduccion();
}

function despertar(saludar = true) {
  if (modo !== 'durmiendo') return;
  modo = 'quieto';
  figura.classList.remove('durmiendo');
  zzz.hidden = true;
  if (animador) animador.objetivo.dormir = 0;
  fijarFps();
  actualizarReproduccion();
  voltearHacia(1);
  setTimeout(saltito, 250);
  if (saludar) setTimeout(() => mostrarGlobo(['¡Ah! Ya volviste 😊', '¡Hola de nuevo!', 'Me quedé dormida un ratito…'][Math.floor(Math.random() * 3)], 4000), 600);
  programarAccion();
}

api.alDormir((d) => d ? dormir() : despertar());

api.alCursor(({ dx, dy, lx, ly }) => {
  const d = Math.hypot(dx, dy);
  // Ratón dentro de la ventana o cerca del personaje: hace falta la silueta.
  if (lx !== undefined || d < 350) {
    cursorCercaHasta = Date.now() + 1500;
    if (modoVideo && Date.now() - horaMascara > 400) actualizarMascaraVideo();
  }
  inclinarCursor = !estado?.ahorro && d < 420 && d > 30 ? Math.max(-1, Math.min(1, dx / 420)) * 0.35 : 0;
  // Cursor sobre la figura: se deja de ignorar el ratón. Así funciona soltar
  // archivos encima (durante un arrastre la página no recibe mousemove).
  if (lx !== undefined && ignorando && !arrastre && sobreFigura(lx, ly)) fijarIgnorar(false);
});

// La pose cambia con menos frecuencia cuando está quieta; mantiene respuesta
// rápida al caminar, arrastrar o mostrar actividad de conversación.
let ultimaInclinacionVideo = null;
function actualizarPose() {
  let inclinar = inclinarExtra;
  if (modo === 'caminando') inclinar = direccion * 0.12;
  else if (modo === 'quieto' && !arrastre) inclinar += inclinarCursor;
  if (arrastre) { arrastre.inclinar *= 0.7; inclinar = arrastre.inclinar; }
  if (modo === 'durmiendo') inclinar = 0;
  if (modoVideo) {
    // Video: solo una inclinación suave con CSS (y solo si cambió).
    const grados = Math.round(inclinar * 12 * 10) / 10;
    if (grados !== ultimaInclinacionVideo) { ultimaInclinacionVideo = grados; marcoVideo.style.setProperty('--inclinar-video', grados + 'deg'); }
  } else if (animador) {
    animador.objetivo.inclinar = inclinar;
    animador.objetivo.hablar = enviando && textoActual ? 1 : 0;
  }
  const activo = modo === 'caminando' || arrastre || enviando;
  setTimeout(actualizarPose, activo ? 100 : modo === 'durmiendo' ? 2000 : 500);
}
actualizarPose();

// ---------- Avisos, pláticas y Pomodoro ----------

// Aviso dentro del chat, con el color de su tipo.
function mensajeDeAviso(texto, tipo) {
  const div = agregarMensaje('asistente aviso', markdown(texto));
  if (tipo) div.dataset.tipo = tipo;
  return div;
}

api.alAviso(async (aviso) => {
  despertar(false);
  if (aviso.persistente && chat.hidden && !arrastre && !sentada) {
    // Camina un poco hacia el centro de la pantalla para llamar la atención.
    const lim = await api.obtenerLimites();
    if (lim && !lim.chatAbierto) {
      detener();
      const centro = lim.area.x + lim.area.width / 2 - lim.ventana.width / 2;
      const destino = lim.ventana.x + Math.max(-450, Math.min(450, centro - lim.ventana.x));
      await caminarA(destino, 160);
    }
  }
  if (aviso.celebrar) celebrar();
  else { saltito(); ponerExpresion('saludo'); volverANormalLuego(6000); }
  if (!chat.hidden) {
    const div = mensajeDeAviso(aviso.texto, aviso.tipo);
    if (aviso.accion?.tipo === 'juegos') {
      const b = document.createElement('button'); b.className = 'boton-en-mensaje'; b.textContent = aviso.accion.texto;
      b.onclick = () => juegos.menu();
      div.appendChild(b);
    }
  } else mostrarGlobo(aviso.texto, aviso.persistente ? 0 : 9000, aviso.persistente, aviso.accion, aviso.tipo);
});

// ---------- Reacciones ----------

const EMOJIS_CONFETI = ['🎉', '✨', '⭐', '💖', '🎊'];
function celebrar(texto) {
  if (modo === 'durmiendo') despertar(false);
  if (modo === 'caminando') detener();
  ponerExpresion('alegria');
  volverANormalLuego(5000);
  reiniciarClase(figura, 'celebrando', 1150);
  // Confeti: pocos elementos con animación CSS, se quitan al terminar.
  if (!estado?.ahorro) {
    confeti.innerHTML = '';
    for (let i = 0; i < 10; i++) {
      const s = document.createElement('span');
      s.textContent = EMOJIS_CONFETI[i % EMOJIS_CONFETI.length];
      s.style.left = (10 + Math.random() * 80) + '%';
      s.style.animationDelay = (Math.random() * 0.35) + 's';
      s.style.setProperty('--dx', (Math.random() * 60 - 30) + 'px');
      confeti.appendChild(s);
    }
    clearTimeout(confeti._t);
    confeti._t = setTimeout(() => { confeti.innerHTML = ''; }, 2000);
  }
  if (texto) mostrarGlobo(texto, 3500);
}

api.alReaccion(({ tipo, texto }) => {
  if (tipo === 'celebrar') celebrar(texto);
  else if (tipo === 'saludar') { despertar(false); saltito(); ponerExpresion('saludo'); volverANormalLuego(4000); }
  else if (tipo === 'capturar-zona') capturarZona();
  else if (tipo === 'aterrizar') { detener(); reiniciarClase(figura, 'saltando', 560); }
});

// ---------- Subirse a las ventanas ----------
// Camina hasta debajo de la ventana activa, salta y se sube a su borde.
// Mientras está arriba, camina solo dentro del ancho de esa ventana.

let sentada = null; // { minX, maxX } mientras está sobre una ventana
api.alSentada((d) => { sentada = d?.activo ? { minX: d.minX, maxX: d.maxX } : null; });

async function subirseAVentana() {
  const destino = await api.subirAVentana();
  if (!destino || !libre()) return false;
  await caminarA(destino.x, 90);
  if (!libre() && modo !== 'quieto') return true;
  reiniciarClase(figura, 'saltando', 560);
  await new Promise(r => setTimeout(r, 180));
  const ok = await api.subirConfirmar(destino.hwnd);
  if (ok) { ponerExpresion('alegria'); volverANormalLuego(3000); }
  return true;
}

// ---------- Cambiar de monitor ----------
// Busca un monitor pegado a la izquierda o a la derecha del actual.
function monitorVecino(lim) {
  const a = lim.area;
  const vecinos = (lim.pantallas || []).filter(p => p.id !== lim.pantallaId).map(p => {
    if (Math.abs(p.area.x + p.area.width - a.x) < 60) return { ...p, lado: 'izquierda' };
    if (Math.abs(a.x + a.width - p.area.x) < 60) return { ...p, lado: 'derecha' };
    return null;
  }).filter(Boolean);
  return vecinos.length ? vecinos[Math.floor(Math.random() * vecinos.length)] : null;
}

async function cruzarMonitor(lim) {
  const vecino = monitorVecino(lim);
  if (!vecino) return false;
  const { ventana: v, area } = lim;
  const borde = vecino.lado === 'izquierda' ? area.x - 10 : area.x + area.width - v.width + 10;
  await caminarA(borde, 85);
  if (modo !== 'quieto' || !chat.hidden || arrastre) return true;
  const nuevo = await api.cambiarPantalla({ id: vecino.id, lado: vecino.lado });
  if (!nuevo) return true;
  // Ya en el otro monitor: camina un poco hacia adentro.
  const adentro = vecino.lado === 'izquierda' ? nuevo.ventana.x - 120 - Math.random() * 300 : nuevo.ventana.x + 120 + Math.random() * 300;
  await caminarA(Math.max(nuevo.area.x - 10, Math.min(nuevo.area.x + nuevo.area.width - nuevo.ventana.width + 10, adentro)), 85);
  return true;
}

// Camina hacia otro personaje para platicar.
api.alCaminarA(({ x, velocidad }) => {
  if (!chat.hidden || arrastre || modo === 'durmiendo' || enviando) return;
  detener();
  caminarA(x, velocidad || 120);
});

api.alDecir(({ texto, haciaX }) => {
  if (!chat.hidden || modo === 'durmiendo') return;
  voltearHacia(haciaX);
  inclinarExtra = haciaX * 0.15;
  mostrarGlobo(texto, 2400 + texto.length * 45);
  setTimeout(() => { inclinarExtra = 0; voltearHacia(1); }, 2600 + texto.length * 45);
});

let temporizadorPomodoro = null;
function actualizarPomodoro(p) {
  clearInterval(temporizadorPomodoro);
  if (!p) { insigniaPomodoro.hidden = true; return; }
  insigniaPomodoro.hidden = false;
  insigniaPomodoro.classList.toggle('descanso', p.fase === 'descanso');
  const pintar = () => {
    const s = Math.max(0, Math.round((p.fin - Date.now()) / 1000));
    insigniaPomodoro.textContent = `${p.fase === 'trabajo' ? '🍅' : '☕'} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  pintar();
  temporizadorPomodoro = setInterval(pintar, 1000);
}
api.alPomodoro(actualizarPomodoro);
insigniaPomodoro.addEventListener('click', () => { api.detenerPomodoro(); mostrarGlobo('Pomodoro detenido.', 3000); });

// ---------- Clics que atraviesan lo transparente ----------

function sobreFigura(x, y) {
  const r = rectFigura();
  if (!mascara || !r) return false;
  if (x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height) return false;
  let u = (x - r.left) / r.width;
  if (modoVideo ? videoVolteado : animador?.voltear) u = 1 - u;
  const mx = Math.min(mascara.ancho - 1, Math.floor(u * mascara.ancho));
  const my = Math.min(mascara.alto - 1, Math.floor(((y - r.top) / r.height) * mascara.alto));
  return mascara.datos[my * mascara.ancho + mx] === 1;
}

function fijarIgnorar(v) {
  if (v === ignorando) return;
  ignorando = v;
  api.ignorarMouse(v);
}

window.addEventListener('mousemove', (e) => {
  if (arrastre) {
    const dx = e.screenX - arrastre.ultX;
    const dy = e.screenY - arrastre.ultY;
    if (dx || dy) {
      arrastre.total += Math.abs(dx) + Math.abs(dy);
      arrastre.ultX = e.screenX;
      arrastre.ultY = e.screenY;
      if (arrastre.total > 4) {
        api.moverVentana(dx, dy);
        arrastre.inclinar = Math.max(-0.6, Math.min(0.6, arrastre.inclinar - dx * 0.03));
      }
    }
    return;
  }
  if (modoVideo) {
    cursorCercaHasta = Date.now() + 1500;
    if (Date.now() - horaMascara > 400) actualizarMascaraVideo();
  }
  const enFigura = sobreFigura(e.clientX, e.clientY);
  const enInteractivo = !!e.target.closest?.('.interactivo');
  figura.classList.toggle('sobre', enFigura);
  fijarIgnorar(!(enFigura || enInteractivo));
  if (enFigura || e.target.closest?.('#navegar')) mostrarNavegacion();
});

// ---------- Botones ⏮ ⏭ (al pasar el ratón sobre el personaje) ----------
// Aparecen sobre el personaje y se ocultan solos poco después de quitar el
// ratón. Cambian al personaje anterior o al siguiente, en el mismo lugar.

const navegar = $('#navegar');
let temporizadorNavegar = null;
function mostrarNavegacion() {
  if (arrastre || modo === 'durmiendo' || (estado?.totalPersonajes || 0) < 2) return;
  navegar.hidden = false;
  clearTimeout(temporizadorNavegar);
  temporizadorNavegar = setTimeout(() => { if (!navegar.matches(':hover')) navegar.hidden = true; else mostrarNavegacion(); }, 1800);
}
async function navegarA(direccion) {
  navegar.hidden = true;
  const r = await api.navegarPersonaje(direccion);
  if (!r?.ok && r?.error) mostrarGlobo(r.error, 3000);
}
$('#nav-anterior').addEventListener('click', (e) => { e.stopPropagation(); navegarA(-1); });
$('#nav-siguiente').addEventListener('click', (e) => { e.stopPropagation(); navegarA(1); });
// Que tocar los botones no cuente como clic ni arrastre del personaje.
navegar.addEventListener('mousedown', (e) => e.stopPropagation());

document.addEventListener('mouseleave', () => {
  if (!arrastre) { figura.classList.remove('sobre'); fijarIgnorar(true); }
});

// ---------- Arrastrar y hacer clic en el personaje ----------

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !sobreFigura(e.clientX, e.clientY)) return;
  e.preventDefault();
  detener();
  arrastre = { ultX: e.screenX, ultY: e.screenY, total: 0, inclinar: 0 };
  fijarFps();
});

window.addEventListener('mouseup', (e) => {
  if (!arrastre || e.button !== 0) return;
  const fueClic = arrastre.total <= 4;
  arrastre = null;
  fijarFps();
  if (fueClic) {
    if (modo === 'durmiendo') { despertar(); return; }
    saltito();
    setTimeout(alternarChat, 200);
  } else {
    saltito();
    programarAccion();
  }
});

window.addEventListener('contextmenu', (e) => {
  if (sobreFigura(e.clientX, e.clientY)) { e.preventDefault(); api.menuContextual(); }
});

// ---------- Globo ----------

// ms = 0 y persistente: se queda hasta que el usuario pulse "Entendido".
// accion (opcional): botón extra, p. ej. { texto: '🎲 Jugar algo', tipo: 'juegos' }.
const colaAvisos = []; // avisos importantes que esperan a que se cierre el actual
// tipo (opcional): tipo de aviso; colorea el globo (recordatorio, correo…).
function mostrarGlobo(texto, ms = 6000, persistente = false, accion = null, tipo = '') {
  if (!chat.hidden) return;
  if (modo === 'durmiendo' && !persistente) return;
  if (globo.classList.contains('persistente') && !globo.hidden) {
    if (!persistente) return; // no tapar un aviso
    colaAvisos.push([texto, ms, persistente, accion, tipo]); // se muestra al pulsar "Entendido"
    return;
  }
  globo.dataset.tipo = tipo || '';
  globoTexto.textContent = texto;
  globo.classList.toggle('persistente', persistente);
  globo.classList.toggle('largo', texto.length > 140);
  globoOk.hidden = !persistente;
  globoAccion.hidden = !accion;
  globoAccion.textContent = accion?.texto || '';
  globoAccion.dataset.tipo = accion?.tipo || '';
  globo.hidden = false;
  clearTimeout(temporizadorGlobo);
  if (!persistente) temporizadorGlobo = setTimeout(cerrarGlobo, ms);
}
function cerrarGlobo() {
  globo.hidden = true;
  globo.classList.remove('persistente');
  fijarIgnorar(true);
  if (colaAvisos.length) setTimeout(() => { if (globo.hidden && chat.hidden) mostrarGlobo(...colaAvisos.shift()); }, 450);
}
globoOk.addEventListener('click', (e) => { e.stopPropagation(); cerrarGlobo(); saltito(); });
globoAccion.addEventListener('click', async (e) => {
  e.stopPropagation();
  const tipo = globoAccion.dataset.tipo;
  cerrarGlobo();
  if (tipo === 'juegos') { await abrirChat(); juegos.menu(); }
});
globo.addEventListener('click', () => { if (!globo.classList.contains('persistente')) { cerrarGlobo(); abrirChat(); } });

function programarSaludo() {
  clearTimeout(temporizadorSaludo);
  temporizadorSaludo = setTimeout(() => {
    if (estado?.saludosAleatorios && libre()) mostrarGlobo(SALUDOS[Math.floor(Math.random() * SALUDOS.length)]);
    programarSaludo();
  }, (10 + Math.random() * 12) * 60 * 1000);
}

// ---------- Abrir y cerrar el chat ----------

let ultimoPortapapelesOfrecido = null;

async function abrirChat() {
  if (!chat.hidden) { entrada.focus(); return; }
  detener();
  despertar(false);
  cerrarGlobo();
  // La ventana se ensancha hacia la izquierda: si no cabe, camina primero.
  const lim = await api.obtenerLimites();
  if (lim) {
    const falta = lim.area.x - (lim.ventana.x - estado.anchoChat);
    if (falta > 0) await caminarA(lim.ventana.x + falta, 220);
  }
  await api.chatVisible(true);
  chat.hidden = false;
  voltearHacia(1);
  if (!historialCargado) await cargarHistorial();
  // Avisos que esperaban turno: se pasan al chat.
  while (colaAvisos.length) { const a = colaAvisos.shift(); mensajeDeAviso(a[0], a[4]); }
  if (!mensajes.children.length) mostrarVacio();
  mensajes.scrollTop = mensajes.scrollHeight;
  api.enfocar();
  setTimeout(() => entrada.focus(), 50);
  ofrecerPortapapeles();
}

async function cerrarChat() {
  if (chat.hidden) return;
  if (grabando) { dictado.cancelar(); grabando = false; btnVoz.classList.remove('grabando'); }
  chat.hidden = true;
  sugerencia.hidden = true;
  await api.chatVisible(false);
  fijarIgnorar(true);
  programarAccion();
}
function alternarChat() { chat.hidden ? abrirChat() : cerrarChat(); }

async function cargarHistorial() {
  historialCargado = true;
  const h = await api.historial();
  for (const m of h) agregarMensaje(m.rol === 'user' ? 'usuario' : 'asistente', m.rol === 'user' ? escapar(m.texto) : markdown(m.texto));
}

function mostrarVacio() {
  const nombre = estado?.personaje?.nombre || 'tu asistente';
  mensajes.innerHTML = `<div class="vacio">Escríbele a <b>${escapar(nombre)}</b> lo que necesites.<br><br>
    Ejemplos: <i>“¿qué tengo hoy?”</i>, <i>“recuérdame cada lunes a las 8 sacar la basura”</i>, <i>“¿va a llover?”</i>, <i>“pausa la música”</i> o <i>“busca el PDF de la factura”</i>.<br><br>
    También puedes soltar un archivo sobre mí o jugar con 🎲.</div>`;
}

function limpiarChat() {
  api.cancelar();
  api.reiniciarChat();
  mensajes.innerHTML = '';
  quitarAdjuntos();
  if (!chat.hidden) mostrarVacio();
}

$('#btn-cerrar').addEventListener('click', cerrarChat);
$('#btn-nuevo').addEventListener('click', limpiarChat);
$('#btn-ajustes').addEventListener('click', () => api.abrirAjustes());

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (grabando) { dictado.cancelar(); grabando = false; btnVoz.classList.remove('grabando'); }
  else if (enviando) api.cancelar();
  else cerrarChat();
});

// ---------- Portapapeles y captura de pantalla ----------

const adjuntos = { portapapeles: null, captura: null, archivos: [] };
const ICONOS_ARCHIVO = { pdf: '📕', texto: '📄', imagen: '🖼️' };

function pintarAdjuntos() {
  cajaAdjuntos.innerHTML = '';
  for (const a of adjuntos.archivos) {
    const d = document.createElement('div');
    d.className = 'adjunto';
    d.innerHTML = (a.miniatura ? '<img alt="">' : ICONOS_ARCHIVO[a.tipo] || '📎') + ' <span></span><button title="Quitar">✕</button>';
    if (a.miniatura) d.querySelector('img').src = a.miniatura;
    d.querySelector('span').textContent = a.nombre;
    d.querySelector('button').onclick = () => { adjuntos.archivos = adjuntos.archivos.filter(x => x !== a); pintarAdjuntos(); };
    cajaAdjuntos.appendChild(d);
  }
  if (adjuntos.portapapeles) {
    const d = document.createElement('div');
    d.className = 'adjunto';
    d.innerHTML = '📋 <span></span><button title="Quitar">✕</button>';
    d.querySelector('span').textContent = adjuntos.portapapeles.slice(0, 80);
    d.querySelector('button').onclick = () => { adjuntos.portapapeles = null; pintarAdjuntos(); };
    cajaAdjuntos.appendChild(d);
  }
  if (adjuntos.captura) {
    const d = document.createElement('div');
    d.className = 'adjunto';
    d.innerHTML = '<img alt=""><span>Captura de pantalla</span><button title="Quitar">✕</button>';
    d.querySelector('img').src = 'data:image/jpeg;base64,' + adjuntos.captura.base64;
    d.querySelector('button').onclick = () => { adjuntos.captura = null; pintarAdjuntos(); };
    cajaAdjuntos.appendChild(d);
  }
}
function quitarAdjuntos() { adjuntos.portapapeles = null; adjuntos.captura = null; adjuntos.archivos = []; pintarAdjuntos(); }

// Botones de la sugerencia según lo adjuntado (texto copiado o archivo).
const ACCIONES_SUGERENCIA = {
  portapapeles: [['Resumir', 'Resume este texto.'], ['Traducir', 'Traduce este texto (al español si está en otro idioma, o al inglés si está en español).'], ['Corregir', 'Corrige la ortografía y la redacción de este texto. Devuelve solo el texto corregido.'], ['Explicar', 'Explícame este texto de forma sencilla.']],
  archivo: [['Resumir', 'Resume este archivo.'], ['Traducir', 'Traduce el contenido de este archivo (al español si está en otro idioma, o al inglés si está en español).'], ['Explicar', 'Explícame este archivo de forma sencilla.'], ['¿Qué es?', '¿Qué es esto y qué debería saber al respecto?']],
};
function prepararSugerencia(modo, vista) {
  sugerencia.dataset.modo = modo;
  $('#sug-vista').textContent = vista;
  const cont = sugerencia.querySelector('.sug-acciones');
  cont.innerHTML = '';
  for (const [etiqueta, accion] of ACCIONES_SUGERENCIA[modo]) {
    const b = document.createElement('button'); b.dataset.accion = accion; b.textContent = etiqueta; cont.appendChild(b);
  }
  const x = document.createElement('button'); x.className = 'cerrar-sug'; x.title = 'Ignorar'; x.textContent = '✕'; cont.appendChild(x);
  sugerencia.querySelector('.sug-texto').firstChild.textContent = modo === 'archivo' ? '📎 ' : '📋 ';
  sugerencia.hidden = false;
}

async function ofrecerPortapapeles() {
  if (adjuntos.archivos.length) return; // ya se ofrecieron acciones para el archivo
  const t = await api.leerPortapapeles();
  if (!t || t.length < 3 || t === ultimoPortapapelesOfrecido) { sugerencia.hidden = true; return; }
  sugerencia.dataset.texto = t;
  prepararSugerencia('portapapeles', 'Copiaste: “' + t.replace(/\s+/g, ' ').slice(0, 70) + (t.length > 70 ? '…”' : '”'));
}

sugerencia.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  sugerencia.hidden = true;
  if (sugerencia.dataset.modo === 'archivo') {
    if (!b.classList.contains('cerrar-sug')) enviarMensaje(b.dataset.accion);
    return;
  }
  ultimoPortapapelesOfrecido = sugerencia.dataset.texto;
  if (b.classList.contains('cerrar-sug')) return;
  adjuntos.portapapeles = sugerencia.dataset.texto;
  pintarAdjuntos();
  enviarMensaje(b.dataset.accion);
});

// ---------- Soltar archivos sobre el personaje o el chat ----------

const tieneArchivos = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let profundidadArrastre = 0;
window.addEventListener('dragenter', (e) => {
  if (!tieneArchivos(e)) return;
  e.preventDefault();
  profundidadArrastre++;
  figura.classList.add('recibiendo');
});
window.addEventListener('dragover', (e) => { if (tieneArchivos(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('dragleave', (e) => {
  if (!tieneArchivos(e)) return;
  if (--profundidadArrastre <= 0) { profundidadArrastre = 0; figura.classList.remove('recibiendo'); if (chat.hidden) fijarIgnorar(true); }
});
window.addEventListener('drop', async (e) => {
  if (!tieneArchivos(e)) return;
  e.preventDefault();
  profundidadArrastre = 0;
  figura.classList.remove('recibiendo');
  const rutas = [...e.dataTransfer.files].map(f => api.rutaDeArchivo(f)).filter(Boolean);
  if (!rutas.length) return;
  saltito();
  ponerExpresion('sorpresa');
  volverANormalLuego(4000);
  await abrirChat();
  const res = await api.soltarArchivos(rutas);
  const buenos = res.filter(r => r.id);
  for (const r of res) if (r.error) agregarMensaje('error', escapar(r.error));
  if (!buenos.length) return;
  adjuntos.archivos.push(...buenos);
  pintarAdjuntos();
  prepararSugerencia('archivo', buenos.length === 1 ? buenos[0].nombre : `${buenos.length} archivos`);
  entrada.placeholder = '¿Qué hago con esto?';
  entrada.focus();
});

$('#btn-portapapeles').addEventListener('click', async () => {
  const t = await api.leerPortapapeles();
  if (!t) { agregarMensaje('error', 'No hay texto copiado. Copia algo con Ctrl+C y vuelve a intentarlo.'); return; }
  adjuntos.portapapeles = t;
  ultimoPortapapelesOfrecido = t;
  sugerencia.hidden = true;
  pintarAdjuntos();
  entrada.focus();
});

$('#btn-pantalla').addEventListener('click', async () => {
  try {
    adjuntos.captura = await api.capturarPantalla();
    pintarAdjuntos();
    if (!entrada.value) entrada.placeholder = '¿Qué quieres saber de tu pantalla?';
  } catch (e) {
    agregarMensaje('error', 'No se pudo capturar la pantalla: ' + escapar(e.message || String(e)));
  }
  api.enfocar();
  entrada.focus();
});

async function capturarZona() {
  if (chat.hidden) await abrirChat();
  try {
    const r = await api.capturarZona();
    if (r) {
      adjuntos.captura = r;
      pintarAdjuntos();
      if (!entrada.value) entrada.placeholder = '¿Qué quieres saber de esta zona?';
    }
  } catch (e) {
    agregarMensaje('error', 'No se pudo capturar la zona: ' + escapar(e.message || String(e)));
  }
  api.enfocar();
  entrada.focus();
}
$('#btn-zona').addEventListener('click', capturarZona);

// ---------- Juegos ----------

const juegos = Juegos.crear({
  agregarMensaje,
  expresion: (x) => { ponerExpresion(x); volverANormalLuego(5000); },
  celebrar: (t) => celebrar(t),
  api,
});
$('#btn-juegos').addEventListener('click', () => juegos.menu());
api.alJuegos(async () => { await abrirChat(); juegos.menu(); });

// ---------- Dictado por voz ----------

const dictado = new Dictado();
let grabando = false;

dictado.alProgreso = (p) => {
  if (p.listo) entrada.placeholder = 'Transcribiendo…';
  else if (p.porcentaje !== undefined) entrada.placeholder = `Descargando el modelo de voz (solo la primera vez)… ${p.porcentaje}%`;
};

btnVoz.addEventListener('click', async () => {
  if (btnVoz.classList.contains('procesando')) return;
  if (!grabando) {
    try {
      await dictado.iniciar();
      grabando = true;
      btnVoz.classList.add('grabando');
      btnVoz.title = 'Detener y transcribir';
      entrada.placeholder = 'Te escucho… pulsa 🎤 otra vez al terminar';
    } catch (e) {
      agregarMensaje('error', 'No pude usar el micrófono. Revisa en Configuración de Windows → Privacidad → Micrófono que las aplicaciones de escritorio tengan acceso.');
    }
    return;
  }
  grabando = false;
  btnVoz.classList.remove('grabando');
  btnVoz.classList.add('procesando');
  entrada.placeholder = 'Transcribiendo…';
  try {
    const texto = await dictado.detener(estado?.voz?.modelo || 'base');
    if (texto) {
      entrada.value = (entrada.value ? entrada.value + ' ' : '') + texto;
      autoAltura();
    }
  } catch (e) {
    agregarMensaje('error', 'No se pudo transcribir: ' + escapar(e.message || String(e)));
  } finally {
    btnVoz.classList.remove('procesando');
    btnVoz.title = 'Dictar por voz';
    entrada.placeholder = 'Escribe un mensaje…';
    entrada.focus();
  }
});

api.alActivarMicrofono(() => btnVoz.click());

// ---------- Enviar mensajes ----------

entrada.addEventListener('input', autoAltura);
function autoAltura() {
  entrada.style.height = 'auto';
  entrada.style.height = Math.min(entrada.scrollHeight, 120) + 'px';
}
entrada.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); formulario.requestSubmit(); }
});

function agregarMensaje(clase, html) {
  mensajes.querySelector('.vacio')?.remove();
  const div = document.createElement('div');
  div.className = 'msg ' + clase;
  div.innerHTML = html;
  mensajes.appendChild(div);
  mensajes.scrollTop = mensajes.scrollHeight;
  return div;
}

const NOMBRES_HERRAMIENTAS = {
  crear_recordatorio: '⏰ Creando recordatorio…', listar_recordatorios: '⏰ Revisando recordatorios…', cancelar_recordatorio: '⏰ Cancelando recordatorio…',
  guardar_nota: '📝 Guardando nota…', listar_notas: '📝 Revisando notas…', marcar_pendiente: '☑ Actualizando pendiente…', borrar_nota: '📝 Borrando nota…',
  recordar_dato: '💭 Lo guardo en mi memoria…', olvidar_dato: '💭 Olvidando…',
  iniciar_pomodoro: '🍅 Iniciando Pomodoro…', detener_pomodoro: '🍅 Deteniendo Pomodoro…',
  abrir_aplicacion: '🚀 Abriendo aplicación…', abrir_sitio: '🌐 Abriendo página…', buscar_en_internet: '🔎 Buscando…',
  ver_pantalla: '📷 Mirando tu pantalla…', leer_portapapeles: '📋 Leyendo lo que copiaste…',
  revisar_correos: '📧 Revisando tus correos…', revisar_calendario: '📅 Revisando tu agenda…', consultar_clima: '🌤️ Viendo el clima…',
  controlar_multimedia: '🎵 Controlando la música…', abrir_carpeta: '📁 Abriendo carpeta…', buscar_archivos: '🔎 Buscando archivos…',
  abrir_archivo: '📄 Abriendo archivo…', ordenar_descargas: '🗂️ Preparando el orden de Descargas…', deshacer_ordenar_descargas: '🗂️ Deshaciendo el orden…',
  ver_estadisticas: '📊 Revisando tus estadísticas…', estado_de_la_pc: '📈 Midiendo tu PC…',
  crear_borrador_correo: '✍️ Escribiendo el borrador en Gmail…', activar_escena: '🎬 Preparando la escena…',
  registrar_habito: '✅ Anotando tu hábito…', ver_habitos: '🔥 Revisando tus hábitos…',
};

let burbujaActual = null;
let textoActual = '';
let lineasHerramientas = [];

function pintarBurbuja() {
  if (!burbujaActual) return;
  const herr = lineasHerramientas.map(t => `<span class="herramienta">${escapar(t)}</span>`).join('');
  burbujaActual.innerHTML = herr + (textoActual ? markdown(textoActual) : (herr ? '' : '<span class="escribiendo"><span></span><span></span><span></span></span>'));
  mensajes.scrollTop = mensajes.scrollHeight;
}

api.alTexto((t) => { if (!burbujaActual) return; textoActual += t; pintarBurbuja(); });
api.alHerramienta((n) => { if (!burbujaActual) return; lineasHerramientas.push(NOMBRES_HERRAMIENTAS[n] || '⚙ ' + n); pintarBurbuja(); });
api.alExpresion((x) => { ponerExpresion(x); });

formulario.addEventListener('submit', (e) => {
  e.preventDefault();
  if (enviando) { api.cancelar(); return; }
  enviarMensaje(entrada.value.trim());
});

async function enviarMensaje(texto) {
  if (enviando) return;
  if (!texto && !adjuntos.portapapeles && !adjuntos.captura && !adjuntos.archivos.length) return;
  if (!texto) texto = adjuntos.captura ? '¿Qué ves en esta captura?' : adjuntos.archivos.length ? 'Mira este archivo.' : 'Mira este texto.';
  entrada.value = '';
  entrada.placeholder = 'Escribe un mensaje…';
  autoAltura();
  sugerencia.hidden = true;

  const etiquetas = [adjuntos.portapapeles && '📋 texto copiado', adjuntos.captura && '📷 captura de pantalla',
    ...adjuntos.archivos.map(a => `${ICONOS_ARCHIVO[a.tipo] || '📎'} ${a.nombre}`)].filter(Boolean);
  agregarMensaje('usuario', (etiquetas.length ? `<span class="etiqueta-adjunto">${escapar(etiquetas.join(' · '))}</span>` : '') + escapar(texto));
  const envio = { texto, adjuntos: { portapapeles: adjuntos.portapapeles, captura: adjuntos.captura, archivos: adjuntos.archivos.map(a => a.id) } };
  quitarAdjuntos();

  burbujaActual = agregarMensaje('asistente', '');
  textoActual = '';
  lineasHerramientas = [];
  pintarBurbuja();
  enviando = true;
  clearTimeout(temporizadorExpresion);
  ponerExpresion('pensando');
  btnEnviar.textContent = '■';
  btnEnviar.classList.add('detener');
  btnEnviar.title = 'Detener (Esc)';

  const r = await api.enviar(envio);

  enviando = false;
  btnEnviar.textContent = '➤';
  btnEnviar.classList.remove('detener');
  btnEnviar.title = 'Enviar (Enter)';
  volverANormalLuego();

  if (!r.ok) {
    if (!textoActual && !lineasHerramientas.length) burbujaActual.remove();
    if (r.error) {
      ponerExpresion('tristeza');
      const err = agregarMensaje('error', escapar(r.error) + (/Ajustes/.test(r.error) ? ' <a data-ajustes>Abrir ajustes</a>' : ''));
      err.querySelector('[data-ajustes]')?.addEventListener('click', () => api.abrirAjustes('ia'));
    }
  } else if (!textoActual && !lineasHerramientas.length) {
    burbujaActual.remove();
  }
  burbujaActual = null;
  entrada.focus();
}

mensajes.addEventListener('click', (e) => {
  const a = e.target.closest('.enlace');
  if (a) api.abrirEnlace(a.dataset.url);
});

// ---------- Markdown mínimo y seguro ----------

function escapar(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function enLinea(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<span class="enlace" data-url="$2">$1</span>');
}

function markdown(texto) {
  const partes = escapar(texto).split(/```/);
  return partes.map((parte, i) => {
    if (i % 2 === 1) return '<pre><code>' + parte.replace(/^[\w-]*\n/, '') + '</code></pre>';
    const bloques = [];
    let lista = null;
    for (const linea of parte.split('\n')) {
      const vi = linea.match(/^\s*[-*•]\s+(.*)/);
      const nu = linea.match(/^\s*\d+[.)]\s+(.*)/);
      if (vi || nu) {
        const tipo = vi ? 'ul' : 'ol';
        if (!lista || lista.tipo !== tipo) { lista = { tipo, items: [] }; bloques.push(lista); }
        lista.items.push(enLinea((vi || nu)[1]));
      } else if (linea.trim()) {
        lista = null;
        bloques.push('<p>' + enLinea(linea) + '</p>');
      } else {
        lista = null;
      }
    }
    return bloques.map(b => typeof b === 'string' ? b : `<${b.tipo}>${b.items.map(x => `<li>${x}</li>`).join('')}</${b.tipo}>`).join('');
  }).join('');
}

// Ganchos para el modo de prueba (capturas automáticas).
window.__prueba = {
  caminar: () => caminar(),
  detener: () => detener(),
  dormir: () => dormir(),
  despertar: () => despertar(),
  expresion: (x) => ponerExpresion(x),
  adjuntarPortapapelesFalso: () => {
    adjuntos.portapapeles = 'Texto de ejemplo copiado desde otra aplicación.';
    pintarAdjuntos();
    sugerencia.dataset.texto = 'Texto de ejemplo copiado desde otra aplicación.';
    $('#sug-vista').textContent = 'Copiaste: “Texto de ejemplo copiado desde otra aplicación.”';
    sugerencia.hidden = false;
  },
  transcribirPrueba: async (url) => {
    const buf = await (await fetch(url)).arrayBuffer();
    const ctx = new AudioContext({ sampleRate: 16000 });
    const audio = await ctx.decodeAudioData(buf);
    const m = audio.getChannelData(0).slice();
    ctx.close();
    const t0 = performance.now();
    const texto = await dictado.transcribir(m, 'base');
    return { texto, ms: Math.round(performance.now() - t0) };
  },
};
