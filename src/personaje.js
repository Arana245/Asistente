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
const globo = $('#globo');
const globoTexto = $('#globo-texto');
const globoOk = $('#globo-ok');
const zzz = $('#zzz');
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

function cargarRecurso(url) {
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
  if (destino === expresionActual && animador?.listo) return;
  expresionActual = destino;
  try {
    const r = await cargarRecurso(url);
    if (expresionActual !== destino) return; // cambió mientras cargaba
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

function rectFigura() {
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
}

api.obtenerEstado().then((e) => {
  aplicarEstado(e);
  setTimeout(() => mostrarGlobo('¡Hola! Haz clic en mí para platicar.', 5000), 900);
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

function accionAleatoria() {
  if (estado?.ahorro) { programarAccion(45000 + Math.random() * 30000); return; }
  if (libre()) {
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
  if (!animador) return;
  const voltear = dir < 0;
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
}

function despertar(saludar = true) {
  if (modo !== 'durmiendo') return;
  modo = 'quieto';
  figura.classList.remove('durmiendo');
  zzz.hidden = true;
  if (animador) animador.objetivo.dormir = 0;
  fijarFps();
  voltearHacia(1);
  setTimeout(saltito, 250);
  if (saludar) setTimeout(() => mostrarGlobo(['¡Ah! Ya volviste 😊', '¡Hola de nuevo!', 'Me quedé dormida un ratito…'][Math.floor(Math.random() * 3)], 4000), 600);
  programarAccion();
}

api.alDormir((d) => d ? dormir() : despertar());

api.alCursor(({ dx, dy }) => {
  const d = Math.hypot(dx, dy);
  inclinarCursor = d < 420 && d > 30 ? Math.max(-1, Math.min(1, dx / 420)) * 0.35 : 0;
});

// La pose cambia con menos frecuencia cuando está quieta; mantiene respuesta
// rápida al caminar, arrastrar o mostrar actividad de conversación.
function actualizarPose() {
  if (animador) {
    let inclinar = inclinarExtra;
    if (modo === 'caminando') inclinar = direccion * 0.12;
    else if (modo === 'quieto' && !arrastre) inclinar += inclinarCursor;
    if (arrastre) { arrastre.inclinar *= 0.7; inclinar = arrastre.inclinar; }
    animador.objetivo.inclinar = modo === 'durmiendo' ? 0 : inclinar;
    animador.objetivo.hablar = enviando && textoActual ? 1 : 0;
  }
  const activo = modo === 'caminando' || arrastre || enviando;
  setTimeout(actualizarPose, activo ? 100 : modo === 'durmiendo' ? 1000 : 250);
}
actualizarPose();

// ---------- Avisos, pláticas y Pomodoro ----------

api.alAviso(async (aviso) => {
  despertar(false);
  if (aviso.persistente && chat.hidden && !arrastre) {
    // Camina un poco hacia el centro de la pantalla para llamar la atención.
    const lim = await api.obtenerLimites();
    if (lim && !lim.chatAbierto) {
      detener();
      const centro = lim.area.x + lim.area.width / 2 - lim.ventana.width / 2;
      const destino = lim.ventana.x + Math.max(-450, Math.min(450, centro - lim.ventana.x));
      await caminarA(destino, 160);
    }
  }
  saltito();
  ponerExpresion('saludo');
  volverANormalLuego(6000);
  if (!chat.hidden) agregarMensaje('asistente', markdown(aviso.texto));
  else mostrarGlobo(aviso.texto, aviso.persistente ? 0 : 9000, aviso.persistente);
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
  if (animador?.voltear) u = 1 - u;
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
  const enFigura = sobreFigura(e.clientX, e.clientY);
  const enInteractivo = !!e.target.closest?.('.interactivo');
  figura.classList.toggle('sobre', enFigura);
  fijarIgnorar(!(enFigura || enInteractivo));
});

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
function mostrarGlobo(texto, ms = 6000, persistente = false) {
  if (!chat.hidden) return;
  if (modo === 'durmiendo' && !persistente) return;
  if (globo.classList.contains('persistente') && !persistente) return; // no tapar un aviso
  globoTexto.textContent = texto;
  globo.classList.toggle('persistente', persistente);
  globoOk.hidden = !persistente;
  globo.hidden = false;
  clearTimeout(temporizadorGlobo);
  if (!persistente) temporizadorGlobo = setTimeout(cerrarGlobo, ms);
}
function cerrarGlobo() {
  globo.hidden = true;
  globo.classList.remove('persistente');
  fijarIgnorar(true);
}
globoOk.addEventListener('click', (e) => { e.stopPropagation(); cerrarGlobo(); saltito(); });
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
    Ejemplos: <i>“recuérdame en 20 minutos sacar la ropa”</i>, <i>“anota que mañana pago la luz”</i>, <i>“abre Spotify”</i> o <i>“¿qué ves en mi pantalla?”</i></div>`;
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

const adjuntos = { portapapeles: null, captura: null };

function pintarAdjuntos() {
  cajaAdjuntos.innerHTML = '';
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
function quitarAdjuntos() { adjuntos.portapapeles = null; adjuntos.captura = null; pintarAdjuntos(); }

async function ofrecerPortapapeles() {
  const t = await api.leerPortapapeles();
  if (!t || t.length < 3 || t === ultimoPortapapelesOfrecido) { sugerencia.hidden = true; return; }
  sugerencia.dataset.texto = t;
  $('#sug-vista').textContent = 'Copiaste: “' + t.replace(/\s+/g, ' ').slice(0, 70) + (t.length > 70 ? '…”' : '”');
  sugerencia.hidden = false;
}

sugerencia.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ultimoPortapapelesOfrecido = sugerencia.dataset.texto;
  sugerencia.hidden = true;
  if (b.classList.contains('cerrar-sug')) return;
  adjuntos.portapapeles = sugerencia.dataset.texto;
  pintarAdjuntos();
  enviarMensaje(b.dataset.accion);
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
  if (!texto && !adjuntos.portapapeles && !adjuntos.captura) return;
  if (!texto) texto = adjuntos.captura ? '¿Qué ves en esta captura?' : 'Mira este texto.';
  entrada.value = '';
  entrada.placeholder = 'Escribe un mensaje…';
  autoAltura();
  sugerencia.hidden = true;

  const etiquetas = [adjuntos.portapapeles && '📋 texto copiado', adjuntos.captura && '📷 captura de pantalla'].filter(Boolean);
  agregarMensaje('usuario', (etiquetas.length ? `<span class="etiqueta-adjunto">${etiquetas.join(' · ')}</span>` : '') + escapar(texto));
  const envio = { texto, adjuntos: { portapapeles: adjuntos.portapapeles, captura: adjuntos.captura } };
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
