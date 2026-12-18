// Proceso principal del asistente de escritorio.
// - Una ventana transparente por personaje en pantalla.
// - Icono en la bandeja, atajo de teclado global y notificaciones.
// - Las páginas se sirven por el protocolo interno app:// (seguro y sin
//   restricciones de file:// para WebGL y el modelo de voz).

const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, screen, shell,
  globalShortcut, Notification, protocol, session } = require('electron');
const path = require('path');
const fs = require('fs');

// La carpeta de datos se fija a mano: así el programa instalado ("Asistente")
// usa la misma que la versión de desarrollo y no se pierden personajes,
// memoria ni notas. Debe ir antes de cargar ./datos.
app.setPath('userData', process.env.ASISTENTE_PERFIL || path.join(app.getPath('appData'), 'asistente-escritorio'));

// Linux con Wayland: se usa XWayland (X11). En Wayland una ventana no puede
// ponerse siempre encima, dejar pasar los clics ni elegir su posición, y los
// personajes lo necesitan. Se puede forzar otra cosa con --ozone-platform.
if (process.platform === 'linux' && !app.commandLine.hasSwitch('ozone-platform')) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

// Registro de errores: lo primero, para no perder fallos del arranque.
const registro = require('./registro');
registro.iniciar(app.getPath('userData'));
// Errores y avisos de las páginas (consola del navegador) también se registran.
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (ev, nivelViejo, mensajeViejo) => {
    const nivel = ev?.level ?? nivelViejo, mensaje = ev?.message ?? mensajeViejo;
    if (nivel === 'error' || nivel === 3) registro.anotar('error', 'página ' + (wc.getURL().split('/').pop() || ''), mensaje);
    else if (nivel === 'warning' || nivel === 2) registro.anotar('aviso', 'página ' + (wc.getURL().split('/').pop() || ''), mensaje);
  });
  wc.on('render-process-gone', (_ev, d) => registro.anotar('error', 'página', `El proceso de la página se cerró (${d.reason}).`));
});

const datos = require('./datos');
const avisos = require('./avisos');
const sistema = require('./sistema');
const ia = require('./ia');
const correo = require('./correo');
const calendario = require('./calendario');
const centroAvisos = require('./centro-avisos');
const chatgptAuth = require('./chatgpt-auth');
const ayudante = require('./ayudante');
const clima = require('./clima');
const estadisticas = require('./estadisticas');
const actualizador = require('./actualizador');
const enfoque = require('./enfoque');
const escenas = require('./escenas');
const celular = require('./celular');
const habitos = require('./habitos');
chatgptAuth.alCambiar(() => enviarEstado());

// ---------- Rendimiento ----------
// Menos procesos y trabajo en segundo plano de Chromium que no usamos.
// (Se deja activa la detección de ventanas tapadas: así una ventana oculta
// detrás de otra deja de animarse sola.)
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,MediaRouter');
app.commandLine.appendSwitch('disable-background-networking');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

// Alto del personaje en px. Si no cabe en la pantalla, se limita al alto disponible.
const TAMANOS = { pequeno: 360, mediano: 480, grande: 620, extragrande: 780, dobleextragrande: 960, tripleextragrande: 1150 };
const NOMBRES_TAMANOS = [
  ['pequeno', 'Pequeño'], ['mediano', 'Mediano'], ['grande', 'Grande'],
  ['extragrande', 'Extra grande'], ['dobleextragrande', 'Doble extra grande'], ['tripleextragrande', 'Triple extra grande'],
];
const ANCHO_CHAT = 360;
const DIR_SRC = __dirname;
const DIR_MODULOS = path.join(__dirname, '..', 'node_modules');

const ventanas = new Map();     // personajeId -> BrowserWindow
const chatsAbiertos = new Set(); // personajeIds con el chat visible
const peticiones = new Map();   // personajeId -> AbortController
let ventanaAjustes = null;
let ventanaComandos = null;
const ocultosHorarioDescanso = new Set();
const ocultosPantallaCompleta = new Set();
let enPantallaCompleta = false;
let recortando = false;
const avisosEnEspera = [];        // avisos guardados mientras hay pantalla completa
const archivosPendientes = new Map(); // id -> { bloque, vence } (archivos soltados aún sin enviar)
let bandeja = null;
let ultimaUsada = null;
let atajoActivo = null;
const ATAJO_MICROFONO = 'Control+Shift+M';

const config = () => datos.config;

// ---------- Protocolo app:// ----------

const TIPOS = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json',
  '.webm': 'video/webm',
};
// Solo estas carpetas de node_modules se pueden servir (el modelo de voz).
const MODULOS_PERMITIDOS = ['@huggingface/transformers/dist/', 'onnxruntime-web/dist/'];

function registrarProtocolo() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    const ruta = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    let archivo = null;
    if (ruta.startsWith('personajes/')) archivo = path.join(datos.DIR_PERSONAJES, path.basename(ruta));
    else if (ruta.startsWith('node_modules/')) {
      const sub = ruta.slice('node_modules/'.length);
      if (MODULOS_PERMITIDOS.some(m => sub.startsWith(m))) archivo = path.join(DIR_MODULOS, sub);
    } else archivo = path.join(DIR_SRC, ruta);

    const base = ruta.startsWith('node_modules/') ? DIR_MODULOS : ruta.startsWith('personajes/') ? datos.DIR_PERSONAJES : DIR_SRC;
    if (!archivo || !path.resolve(archivo).startsWith(path.resolve(base))) return new Response('No permitido', { status: 403 });
    try {
      const tipo = TIPOS[path.extname(archivo).toLowerCase()] || 'application/octet-stream';
      // Videos: se atienden pedidos por partes (Range), así el reproductor
      // puede repetir el bucle sin volver a leer el archivo completo.
      if (tipo.startsWith('video/')) {
        const { size } = await fs.promises.stat(archivo);
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
        if (m) {
          const inicio = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
          const fin = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          if (inicio >= size || inicio > fin) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
          const fh = await fs.promises.open(archivo, 'r');
          const trozo = Buffer.alloc(fin - inicio + 1);
          try { await fh.read(trozo, 0, trozo.length, inicio); } finally { await fh.close(); }
          return new Response(trozo, { status: 206, headers: { 'Content-Type': tipo, 'Content-Range': `bytes ${inicio}-${fin}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': String(trozo.length) } });
        }
        const contenido = await fs.promises.readFile(archivo);
        return new Response(contenido, { headers: { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Length': String(size) } });
      }
      const contenido = await fs.promises.readFile(archivo);
      return new Response(contenido, { headers: { 'Content-Type': tipo } });
    } catch {
      return new Response('No encontrado', { status: 404 });
    }
  });
}

// ---------- Ventanas de personajes ----------

// Proporción ancho/alto de la ventana de cada personaje. Las fotos usan 0.62;
// un video más ancho (por ejemplo, alguien que baila de lado a lado) pide
// una ventana más ancha para poder ocupar todo el alto elegido.
// ---------- Copias en pantalla ----------
// Cada ventana tiene su propio identificador: el del personaje para la
// primera copia y "personaje~xxxx" para las demás (si se permiten repetidos).
const pid = (instancia) => String(instancia || '').split('~')[0];
const personajeDeVentana = (instancia) => datos.buscarPersonaje(pid(instancia));
const pidsEnPantalla = () => config().enPantalla.map(pid);
function nuevaInstancia(personajeId, tambienOcupados = []) {
  const ocupado = (x) => config().enPantalla.includes(x) || ventanas.has(x) || tambienOcupados.includes(x);
  if (!ocupado(personajeId)) return personajeId;
  let inst;
  do inst = personajeId + '~' + Math.random().toString(36).slice(2, 6); while (ocupado(inst));
  return inst;
}

const PROPORCION_NORMAL = 0.62;
const proporciones = new Map(); // personajeId -> proporción pedida por su video
function proporcionDe(id) {
  if (!id) return PROPORCION_NORMAL;
  return proporciones.get(id) || personajeDeVentana(id)?.proporcion || PROPORCION_NORMAL;
}

function medidas(id) {
  const disponible = screen.getPrimaryDisplay().workArea.height - 40; // 40 px para el globo
  const alto = Math.min(TAMANOS[config().tamano] || TAMANOS.mediano, disponible);
  const anchoPersonaje = Math.round(alto * proporcionDe(id));
  return { anchoPersonaje, alto: alto + 40 };
}

// El video de un personaje informa su forma real (sin el espacio vacío) y la
// ventana se ensancha o vuelve a lo normal, con los pies en el mismo lugar.
function fijarProporcion(id, proporcion) {
  const p = personajeDeVentana(id);
  const v = ventanas.get(id);
  if (!p || !v) return;
  const nueva = Math.max(PROPORCION_NORMAL, Math.min(1.4, Number(proporcion) || PROPORCION_NORMAL));
  if (Math.abs(nueva - proporcionDe(id)) < 0.02) return;
  const anchoAnterior = medidas(id).anchoPersonaje;
  proporciones.set(id, nueva);
  p.proporcion = Math.round(nueva * 1000) / 1000; // se recuerda para el próximo arranque
  datos.guardar();
  const { anchoPersonaje, alto } = medidas(id);
  const b = v.getBounds();
  const ancho = chatsAbiertos.has(id) ? anchoPersonaje + ANCHO_CHAT : anchoPersonaje;
  // Conserva el centro del personaje y los pies (queda parado en el mismo punto).
  const derecha = Math.round(b.x + b.width - anchoAnterior / 2 + anchoPersonaje / 2);
  v.setBounds({ x: derecha - ancho, y: b.y + b.height - alto, width: ancho, height: alto });
  asegurarVisible(v);
  v.webContents.send('estado', estadoPublico(id));
}

function idDe(evento) {
  for (const [id, v] of ventanas) if (!v.isDestroyed() && v.webContents.id === evento.sender.id) return id;
  return null;
}

// Hyprland: cada vez que la app mueve o cambia el tamaño de un personaje,
// se le pide lo mismo a Hyprland por su socket (y que lo deje flotando, fijo
// y sin borde). No depende de que el usuario agregue las reglas a su
// hyprland.conf ni de que Hyprland respete lo que pide una ventana de XWayland.
function seguirEnHyprland(v) {
  const linux = require('./linux');
  let ocupado = false, pendiente = false;
  // Con XWayland, Electron puede creer que la ventana está en 0,0 (es lo que
  // le informa X al aparecer) aunque no sea así; si se le creía, se le pedía a
  // Hyprland llevarla a la esquina. La app recuerda dónde quiere cada
  // personaje y eso es lo que responde getBounds() y lo que se manda.
  let deseado = { ...v.getBounds() }; // lo pedido al crearla (aún sin mostrar)
  const sincronizar = async () => {
    if (v.isDestroyed()) return;
    if (ocupado) { pendiente = true; return; }
    ocupado = true;
    try {
      // Al aparecer, Hyprland tarda un poco en conocer la ventana: se reintenta.
      for (let i = 0; i < 10 && !v.isDestroyed(); i++) {
        if (await linux.acomodarEnHyprland(v.getTitle(), deseado)) break;
        await new Promise(r => setTimeout(r, 150));
      }
    } catch (e) { console.warn('Hyprland:', e.message); }
    ocupado = false;
    if (pendiente) { pendiente = false; sincronizar(); }
  };
  const redondo = (n, antes) => (Number.isFinite(n) ? Math.round(n) : antes);
  const originales = { setBounds: v.setBounds.bind(v), setPosition: v.setPosition.bind(v), setSize: v.setSize.bind(v) };
  v.setBounds = (b, ...resto) => {
    deseado = { x: redondo(b.x, deseado.x), y: redondo(b.y, deseado.y), width: redondo(b.width, deseado.width), height: redondo(b.height, deseado.height) };
    originales.setBounds(b, ...resto); sincronizar();
  };
  v.setPosition = (x, y, ...resto) => { deseado = { ...deseado, x: redondo(x, deseado.x), y: redondo(y, deseado.y) }; originales.setPosition(x, y, ...resto); sincronizar(); };
  v.setSize = (w, h, ...resto) => { deseado = { ...deseado, width: redondo(w, deseado.width), height: redondo(h, deseado.height) }; originales.setSize(w, h, ...resto); sincronizar(); };
  v.getBounds = () => ({ ...deseado });
  v.getPosition = () => [deseado.x, deseado.y];
  v.getSize = () => [deseado.width, deseado.height];
  v.on('show', sincronizar);
  const titulo = v.getTitle();
  v.on('closed', () => linux.olvidarEnHyprland(titulo));
}

// Clics que atraviesan lo transparente del personaje: la ventana ignora el
// ratón y, cuando seguirCursor() ve el cursor sobre la figura, deja de
// ignorarlo. No se usa { forward: true }: en Windows instala un gancho global
// del ratón que pasa por este proceso, y si este se ocupa (p. ej. al abrir
// Ajustes con miles de personajes) el ratón se traba en toda la PC.
const REENVIO_RATON = { forward: false };

// Personajes que el usuario movió justo al aparecer (ver crearVentana).
const movidosPorUsuario = new Set();

function crearVentana(id) {
  movidosPorUsuario.delete(id);
  const { anchoPersonaje, alto } = medidas(id);
  const area = screen.getPrimaryDisplay().workArea;
  let { x, y } = config().posiciones[id] || {};
  if (process.platform === 'linux' && x === 0 && y === 0) x = y = undefined; // (ver seguirEnHyprland)
  if (x === undefined) {
    // Cada personaje nuevo aparece un poco más a la izquierda que el anterior.
    x = area.x + area.width - anchoPersonaje - 10 - ventanas.size * (anchoPersonaje + 20);
    y = area.y + area.height - alto;
  }

  const v = new BrowserWindow({
    width: anchoPersonaje, height: alto, x, y,
    transparent: true, frame: false, resizable: false, hasShadow: false,
    skipTaskbar: true, show: false, focusable: true,
    alwaysOnTop: config().siempreEncima,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (config().siempreEncima) v.setAlwaysOnTop(true, 'floating');
  v.setIgnoreMouseEvents(true, REENVIO_RATON);
  // Título fijo: en Linux las reglas del gestor de ventanas (Hyprland, i3…)
  // reconocen a los personajes por él para dejarlos flotando y sin bordes.
  if (process.platform === 'linux') {
    v.setTitle('asistente-personaje ' + v.id); // único: así se encuentra en Hyprland
    v.on('page-title-updated', (e) => e.preventDefault());
    if (require('./linux').esHyprland) seguirEnHyprland(v);
  }
  // Los que llegan por un cambio al azar entran sin el saludo de bienvenida.
  let posPedida = null; // dónde debe aparecer (ver "Linux" en ready-to-show)
  const porRotacion = llegadosPorRotacion.delete(id);
  v.loadURL('app://local/index.html?id=' + encodeURIComponent(id) + (porRotacion ? '&rotacion=1' : ''));
  v.once('ready-to-show', () => {
    if (avisos.ocultarPersonajes()) { ocultosHorarioDescanso.add(id); v.hide(); }
    else if (enPantallaCompleta && config().pantallaCompleta.ocultar) { ocultosPantallaCompleta.add(id); v.hide(); }
    else v.showInactive();
    // Linux (Hyprland y otros gestores): al aparecer, el gestor de ventanas
    // ignora la posición pedida y la pone donde quiere (centrada, todas juntas).
    // Ya visible sí acepta moverla: se vuelve a poner en su lugar.
    if (process.platform === 'linux') {
      const recolocar = () => {
        if (v.isDestroyed() || asiento?.id === id || !posPedida || movidosPorUsuario.has(id)) return;
        // Con XWayland, Electron puede no enterarse de que el gestor la movió y
        // creer que ya está en su lugar (y no mandaría nada): se mueve 1 px y
        // de vuelta para que la orden llegue siempre.
        const { x: px, y: py } = posPedida;
        v.setPosition(px + 1, py);
        v.setPosition(px, py);
      };
      setTimeout(() => { posPedida = null; }, 1500); // después ya manda el usuario
      for (const ms of [60, 250, 700]) setTimeout(recolocar, ms);
    }
  });

  let temporizador = null;
  v.idPersonaje = id; // cambia si la ventana se reutiliza (ver reutilizarVentana)
  v.on('move', () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => {
      const id = v.idPersonaje;
      if (v.isDestroyed() || asiento?.id === id) return; // sobre una ventana: no se guarda
      const b = v.getBounds();
      // Se guarda la posición del personaje (sin el espacio del chat).
      const xPersonaje = chatsAbiertos.has(id) ? b.x + ANCHO_CHAT : b.x;
      config().posiciones[id] = { x: xPersonaje, y: b.y };
      datos.guardar();
    }, 800);
  });
  v.on('closed', () => {
    const id = v.idPersonaje;
    if (ventanas.get(id) === v) ventanas.delete(id);
    chatsAbiertos.delete(id);
    if (asiento?.id === id) { asiento = null; ayudante.seguir(0); }
  });
  ventanas.set(id, v);
  llegadaEnPantalla.set(id, Date.now());
  asegurarVisible(v);
  posPedida = { x: v.getBounds().x, y: v.getBounds().y }; // (ya ajustada a la pantalla)
  return v;
}

function sincronizarVentanas() {
  const deseados = new Set(config().enPantalla.filter(id => personajeDeVentana(id)));
  for (const [id, v] of ventanas) if (!deseados.has(id)) v.destroy();
  for (const id of deseados) if (!ventanas.has(id)) crearVentana(id);
  construirMenuBandeja();
}

function asegurarVisible(v) {
  const b = v.getBounds();
  const ok = screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x + b.width - 60 > a.x && b.x + 60 < a.x + a.width && b.y + 100 < a.y + a.height && b.y + b.height > a.y;
  });
  if (!ok) {
    const a = screen.getPrimaryDisplay().workArea;
    v.setPosition(a.x + a.width - b.width - 10, a.y + a.height - b.height);
  }
}

// La ventana mide solo lo que el personaje cuando el chat está cerrado
// (menos área transparente que dibujar = menos trabajo para la PC) y se
// ensancha hacia la izquierda al abrirlo.
function fijarChatVisible(id, visible) {
  const v = ventanas.get(id);
  if (!v) return;
  const { anchoPersonaje, alto } = medidas(id);
  const b = v.getBounds();
  const ancho = visible ? anchoPersonaje + ANCHO_CHAT : anchoPersonaje;
  const derecha = b.x + b.width;
  v.setBounds({ x: derecha - ancho, y: b.y + b.height - alto, width: ancho, height: alto });
  if (visible) chatsAbiertos.add(id); else chatsAbiertos.delete(id);
}

// Cambia el tamaño manteniendo los pies en su lugar; si así la cabeza se
// saldría por arriba de la pantalla, baja la ventana lo necesario.
function aplicarTamano() {
  for (const [id, v] of ventanas) {
    const { anchoPersonaje, alto } = medidas(id);
    const b = v.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const ancho = chatsAbiertos.has(id) ? anchoPersonaje + ANCHO_CHAT : anchoPersonaje;
    const y = Math.min(Math.max(area.y, b.y + b.height - alto), area.y + area.height - alto);
    v.setBounds({ x: b.x + b.width - ancho, y, width: ancho, height: alto });
  }
}

function estadoPublico(id, conLista = false) {
  const c = config();
  return {
    nombreAsistente: c.nombreAsistente, nombreUsuario: c.nombreUsuario,
    personaje: datos.personajePublico(personajeDeVentana(id)),
    // La lista completa solo va a Ajustes; los personajes solo usan el total.
    ...(conLista ? { personajes: c.personajes.map(datos.personajePublico) } : {}),
    totalPersonajes: c.personajes.length,
    enPantalla: c.enPantalla.map(pid), // ids de personaje (pueden repetirse)
    permitirRepetidos: !!c.permitirRepetidos,
    expresionesDisponibles: datos.EXPRESIONES,
    proveedor: c.proveedor, modeloClaude: c.modeloClaude, modeloOllama: c.modeloOllama, urlOllama: c.urlOllama,
    tieneApiKey: !!datos.leerApiKey(),
    apiKeyDesdeEntorno: !c.apiKeyCifrada && !!process.env.ANTHROPIC_API_KEY,
    modeloOpenAI: c.modeloOpenAI,
    modeloChatGPT: c.modeloChatGPT,
    chatgpt: chatgptAuth.estadoPublico(),
    tieneClaveOpenAI: !!datos.leerClaveOpenAI(),
    claveOpenAIDesdeEntorno: !c.claveOpenAICifrada && !!process.env.OPENAI_API_KEY,
    tamano: c.tamano, siempreEncima: c.siempreEncima, saludosAleatorios: c.saludosAleatorios,
    pasear: c.pasear, iniciarConWindows: c.iniciarConWindows, ahorro: !!c.ahorro,
    atajo: c.atajo, atajoActivo,
    bienestar: c.bienestar, platicarEntreEllos: c.platicarEntreEllos,
    pomodoroConf: c.pomodoro, pomodoro: avisos.estadoPomodoro(),
    horarioDescanso: c.horarioDescanso, descansoActivo: avisos.dentroDelHorario(),
    voz: c.voz,
    decoraciones: c.decoraciones !== false, cumpleanos: c.cumpleanos || '',
    monitorVisible: !!c.monitor.visible,
    pantallaCompleta: c.pantallaCompleta,
    subirseVentanas: c.subirseVentanas !== false, cambiarMonitor: c.cambiarMonitor !== false,
    rotacion: c.rotacion,
    sentada: asiento?.id === id,
    anchoPersonaje: medidas(id).anchoPersonaje, anchoChat: ANCHO_CHAT,
  };
}

function estadoAjustes() {
  const c = config();
  return {
    ...estadoPublico(null, true), memoria: c.memoria, notas: c.notas, recordatorios: c.recordatorios,
    correo: correo.estadoPublico(), calendario: calendario.estadoPublico(), historialAvisos: centroAvisos.listar(),
    clima: { ciudad: c.clima.ciudad, alertas: c.clima.alertas, configurado: Number.isFinite(c.clima.lat) },
    resumenManana: c.resumenManana, estadisticas: estadisticas.ultimosDias(7),
    rutinasPersonalizadas: c.rutinasPersonalizadas || [],
    actualizaciones: { ...c.actualizaciones, ...actualizador.estado(), instalada: app.isPackaged },
    enfoque: c.enfoque, escenas: escenas.lista(), celular: celular.estadoPublico(), habitos: habitos.listar(),
    conversaciones: datos.idsDeConversaciones().map(cid => ({ id: cid, nombre: datos.buscarPersonaje(cid)?.nombre || 'Personaje eliminado' })),
    noMolestarHasta: noMolestarHasta > Date.now() ? noMolestarHasta : 0,
  };
}

function enviarEstado() {
  for (const [id, v] of ventanas) if (!v.isDestroyed()) v.webContents.send('estado', estadoPublico(id));
  ventanaAjustes?.webContents.send('estado', estadoAjustes());
  construirMenuBandeja();
}

function ventanaPrincipal() {
  if (ultimaUsada && ventanas.has(ultimaUsada)) return [ultimaUsada, ventanas.get(ultimaUsada)];
  const primero = ventanas.entries().next().value;
  return primero || [null, null];
}

function abrirChatPrincipal() {
  if (avisos.ocultarPersonajes()) return false;
  if (!ventanas.size && config().personajes[0]) {
    config().enPantalla = [config().personajes[0].id];
    datos.guardar();
    sincronizarVentanas();
  }
  const [, v] = ventanaPrincipal();
  if (!v) return;
  if (!v.isVisible()) v.showInactive();
  v.webContents.send('abrir-chat');
}

// ---------- Ventana de ajustes ----------

function abrirAjustes(seccion) {
  if (ventanaAjustes) {
    ventanaAjustes.show(); ventanaAjustes.focus();
    if (seccion) ventanaAjustes.webContents.send('ir-a', seccion);
    return;
  }
  ventanaAjustes = new BrowserWindow({
    width: 820, height: 680, minWidth: 640, minHeight: 500,
    title: 'Ajustes del asistente', autoHideMenuBar: true, backgroundColor: '#faf7f5',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  ventanaAjustes.loadURL('app://local/ajustes.html' + (seccion ? '#' + seccion : ''));
  ventanaAjustes.on('closed', () => { ventanaAjustes = null; });
}

// ---------- Panel de rendimiento ----------
// Ventanita flotante con CPU, memoria, disco, red y GPU. Solo se crea si
// está activado y el ayudante solo mide mientras se ve.

let ventanaMonitor = null;
const ANCHO_MONITOR = 380, ALTO_MONITOR = 54, ANCHO_TEMPERATURA = 72;

function crearMonitor() {
  if (ventanaMonitor) return;
  const area = screen.getPrimaryDisplay().workArea;
  let { x, y } = config().monitor;
  const visible = Number.isFinite(x) && screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return x + 60 > a.x && x < a.x + a.width - 60 && y >= a.y - 10 && y < a.y + a.height - 20;
  });
  if (!visible) { x = area.x + area.width - ANCHO_MONITOR - 16; y = area.y + 16; }
  ventanaMonitor = new BrowserWindow({
    width: ANCHO_MONITOR, height: ALTO_MONITOR, x, y,
    transparent: true, frame: false, resizable: false, hasShadow: false, skipTaskbar: true,
    show: false, alwaysOnTop: true, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: true },
  });
  ventanaMonitor.setAlwaysOnTop(true, 'floating');
  ventanaMonitor.loadURL('app://local/monitor.html');
  ventanaMonitor.once('ready-to-show', () => { if (!enPantallaCompleta) ventanaMonitor?.showInactive(); });
  let t = null;
  ventanaMonitor.on('move', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (!ventanaMonitor || ventanaMonitor.isDestroyed()) return;
      const [nx, ny] = ventanaMonitor.getPosition();
      Object.assign(config().monitor, { x: nx, y: ny });
      datos.guardar();
    }, 600);
  });
  ventanaMonitor.on('show', actualizarMedicion);
  ventanaMonitor.on('hide', actualizarMedicion);
  ventanaMonitor.on('closed', () => { ventanaMonitor = null; actualizarMedicion(); });
}

// El ayudante mide solo si el panel está a la vista.
function actualizarMedicion() {
  ayudante.medir('panel', !!ventanaMonitor && !ventanaMonitor.isDestroyed() && ventanaMonitor.isVisible());
}

function mostrarMonitor(mostrar) {
  config().monitor.visible = !!mostrar;
  datos.guardar();
  if (mostrar) crearMonitor();
  else if (ventanaMonitor) ventanaMonitor.close();
  construirMenuBandeja();
  enviarEstado();
}

// ---------- Bandeja ----------

function abrirComandos() {
  if (ventanaComandos) { ventanaComandos.show(); ventanaComandos.focus(); return; }
  ventanaComandos = new BrowserWindow({
    width: 480, height: 660, minWidth: 420, minHeight: 520, resizable: true, frame: false,
    show: false, title: 'Comandos rápidos', autoHideMenuBar: true, backgroundColor: '#faf7f5',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  ventanaComandos.loadURL('app://local/comandos.html');
  ventanaComandos.once('ready-to-show', () => { ventanaComandos?.show(); ventanaComandos?.focus(); });
  ventanaComandos.on('closed', () => { ventanaComandos = null; });
}

// Último menú de la bandeja: en Linux se muestra también con clic derecho
// sobre el personaje (allí Tray.popUpContextMenu no existe).
let menuBandeja = null;

function construirMenuBandeja() {
  if (!bandeja) return;
  const c = config();
  const algunaVisible = [...ventanas.values()].some(v => v.isVisible());
  const pomo = avisos.estadoPomodoro();
  const act = actualizador.estado();
  const menu = Menu.buildFromTemplate([
    ...(act.fase === 'lista' ? [{ label: process.platform === 'linux' ? `⬆ Actualizar a la versión ${act.version} (abre una terminal)` : `⬆ Reiniciar para actualizar a la versión ${act.version}`, click: () => actualizador.instalarAhora() }, { type: 'separator' }] : []),
    { label: avisos.ocultarPersonajes() ? 'Personajes ocultos · horario activo' : algunaVisible ? 'Ocultar' : 'Mostrar', enabled: !avisos.ocultarPersonajes(), click: alternarVisibles },
    { label: '⏭  Siguiente personaje', enabled: c.personajes.length > 1 && !!c.enPantalla.length, click: () => navegarPersonaje(1) },
    { label: '⏮  Personaje anterior', enabled: c.enPantalla.length > 0 && (historiales.get(0)?.pos || 0) > 0, click: () => navegarPersonaje(-1) },
    { label: 'Comandos rápidos  (Ctrl + Shift + K)', click: abrirComandos },
    { label: 'Centro de avisos', click: () => abrirAjustes('avisos') },
    { label: 'Calendario', click: () => abrirAjustes('calendario') },
    { label: 'Abrir chat', click: abrirChatPrincipal },
    { type: 'separator' },
    {
      label: 'Personajes en pantalla',
      submenu: [
        ...c.personajes.map(p => ({
          label: p.nombre, type: 'checkbox', checked: pidsEnPantalla().includes(p.id),
          click: (item) => mostrarPersonaje(p.id, item.checked),
        })),
        { type: 'separator' },
        { label: 'Agregar personaje…', click: () => abrirAjustes('personajes:agregar') },
      ],
    },
    {
      label: pomo ? `Pomodoro (${pomo.fase})` : 'Pomodoro',
      submenu: pomo
        ? [{ label: 'Detener', click: () => avisos.detenerPomodoro() }]
        : [
            { label: `Iniciar ${c.pomodoro.trabajo}/${c.pomodoro.descanso} min`, click: () => avisos.iniciarPomodoro() },
            { label: 'Iniciar 50/10 min', click: () => avisos.iniciarPomodoro(50, 10) },
          ],
    },
    {
      label: 'Tamaño',
      submenu: NOMBRES_TAMANOS.map(([v, l]) => ({
        label: l, type: 'radio', checked: c.tamano === v,
        click: () => { c.tamano = v; datos.guardar(); aplicarTamano(); enviarEstado(); },
      })),
    },
    {
      label: 'Escenas',
      submenu: [
        ...c.escenas.map(e => ({ label: `${e.emoji} ${e.nombre}`, click: () => activarEscena(e.nombre).catch(err => console.warn('Escena:', err.message)) })),
        ...(c.escenas.length ? [{ type: 'separator' }] : []),
        ...(noMolestarHasta > Date.now() ? [{ label: `Reanudar avisos (en pausa hasta las ${new Date(noMolestarHasta).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })})`, click: () => noMolestar(0) }] : []),
        { label: 'Editar escenas…', click: () => abrirAjustes('enfoque') },
      ],
    },
    { label: 'Panel de rendimiento', type: 'checkbox', checked: !!c.monitor.visible, click: (i) => mostrarMonitor(i.checked) },
    { label: 'Modo ahorro de energía', type: 'checkbox', checked: !!c.ahorro, click: (i) => { c.ahorro = i.checked; datos.guardar(); enviarEstado(); } },
    {
      label: !c.rotacion.activo ? 'Cambiar de personaje al azar' : c.rotacion.modo === 'video' ? 'Cambiar de personaje al azar (al terminar el video)' : `Cambiar de personaje al azar (cada ${c.rotacion.minutos} min)`,
      submenu: [
        { label: 'Desactivado', type: 'radio', checked: !c.rotacion.activo, click: () => fijarRotacion({ activo: false }) },
        { label: 'Al terminar cada video', type: 'radio', checked: c.rotacion.activo && c.rotacion.modo === 'video', click: () => fijarRotacion({ activo: true, modo: 'video' }) },
        ...MINUTOS_ROTACION.map(n => ({ label: n === 1 ? 'Cada minuto' : `Cada ${n} minutos`, type: 'radio', checked: c.rotacion.activo && c.rotacion.modo !== 'video' && c.rotacion.minutos === n, click: () => fijarRotacion({ activo: true, minutos: n }) })),
        { type: 'separator' },
        { label: 'Cambiar ahora', enabled: candidatosRotacion().length > 0 || (c.permitirRepetidos && c.personajes.length > 1), click: () => rotarPersonajes(true) },
      ],
    },
    { label: 'Pasear por la pantalla', type: 'checkbox', checked: c.pasear, click: (i) => { c.pasear = i.checked; datos.guardar(); enviarEstado(); } },
    { label: 'Siempre encima', type: 'checkbox', checked: c.siempreEncima, click: (i) => { c.siempreEncima = i.checked; datos.guardar(); aplicarEncima(); enviarEstado(); } },
    { label: 'Ajustes…', click: () => abrirAjustes() },
    { type: 'separator' },
    { label: 'Salir', click: () => app.quit() },
  ]);
  menuBandeja = menu;
  bandeja.setContextMenu(menu);
}

function alternarVisibles() {
  if (avisos.ocultarPersonajes()) return;
  const algunaVisible = [...ventanas.values()].some(v => v.isVisible());
  for (const v of ventanas.values()) algunaVisible ? v.hide() : v.showInactive();
  construirMenuBandeja();
}

function aplicarEncima() {
  for (const v of ventanas.values()) v.setAlwaysOnTop(config().siempreEncima, 'floating');
}

// ---------- Cambiar de personaje al azar ----------
// Cada cierto tiempo, cada personaje en pantalla se cambia por otro al azar
// (que no esté ya en pantalla) y aparece en el mismo lugar. No interrumpe:
// espera si el chat está abierto, si está respondiendo, si está sobre una
// ventana, en pantalla completa o en el horario de descanso.

let temporizadorRotacion = null;
const llegadosPorRotacion = new Set();
let ultimaRotacion = Date.now();

// modo: 'tiempo' (cada N minutos) o 'video' (al terminar cada video; las
// fotos, que no terminan, cambian tras 1 minuto).
const MINUTOS_ROTACION = [1, 5, 10, 15, 30, 60];
const ESPERA_FOTO_EN_MODO_VIDEO = 60000;
const MINIMO_EN_PANTALLA = 5000; // aunque el video sea muy corto
const llegadaEnPantalla = new Map(); // personajeId -> cuándo apareció

function fijarRotacion({ activo, minutos, modo }) {
  const r = config().rotacion;
  r.activo = !!activo;
  if (MINUTOS_ROTACION.includes(Number(minutos))) r.minutos = Number(minutos);
  if (modo === 'video' || modo === 'tiempo') r.modo = modo;
  else if (minutos !== undefined) r.modo = 'tiempo';
  datos.guardar();
  programarRotacion();
  construirMenuBandeja();
  enviarEstado();
}

function programarRotacion() {
  clearInterval(temporizadorRotacion);
  temporizadorRotacion = null;
  ultimaRotacion = Date.now();
  if (!config().rotacion.activo) return;
  // Se revisa cada 15 s (barato) y se cambia al cumplirse el tiempo.
  temporizadorRotacion = setInterval(() => {
    const r = config().rotacion;
    if (r.modo === 'video') {
      // Al terminar el video: aquí solo se atienden las fotos (cambian al minuto).
      for (const id of [...config().enPantalla]) {
        if (datos.esVideo(personajeDeVentana(id)?.archivo)) continue;
        if (Date.now() - (llegadaEnPantalla.get(id) || 0) >= ESPERA_FOTO_EN_MODO_VIDEO) rotarPersonajes(false, id);
      }
    } else if (Date.now() - ultimaRotacion >= r.minutos * 60000) rotarPersonajes(false);
  }, 15000);
}

// El video de un personaje llegó al final (antes de empezar otra vuelta).
function alTerminarVideo(id) {
  const r = config().rotacion;
  if (!r.activo || r.modo !== 'video' || !config().enPantalla.includes(id)) return;
  if (Date.now() - (llegadaEnPantalla.get(id) || 0) < MINIMO_EN_PANTALLA) return;
  rotarPersonajes(false, id);
}

// Personajes que pueden salir en el cambio al azar (los marcados para eso).
const entraEnRotacion = (p) => p && p.enRotacion !== false;
// Los favoritos pesan el triple: salen más seguido, pero no siempre.
const PESO_FAVORITO = 3;
function sortear(ids) {
  const pesos = ids.map(id => (datos.buscarPersonaje(id)?.favorito ? PESO_FAVORITO : 1));
  let r = Math.random() * pesos.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ids.length; i++) { r -= pesos[i]; if (r < 0) return i; }
  return ids.length - 1;
}
// Personajes que pueden reemplazar al del lugar indicado. Con repetidos
// permitidos vale cualquiera menos el mismo; si no, solo los que no se ven.
function candidatosRotacion(excluirPid = null) {
  const visibles = pidsEnPantalla();
  return config().personajes
    .filter(p => entraEnRotacion(p) && p.id !== excluirPid && (config().permitirRepetidos || !visibles.includes(p.id)))
    .map(p => p.id);
}

// Devuelve cuántos personajes cambiaron.
function rotarPersonajes(manual, soloId = null) {
  const c = config();
  if (!manual && (chatsAbiertos.size || peticiones.size || asiento || enPantallaCompleta || avisos.ocultarPersonajes())) return 0;
  const nuevos = [];
  const elegidos = new Set(); // sin repetidos, que dos lugares no reciban al mismo
  let cambios = 0;
  for (const [lugar, id] of c.enPantalla.entries()) {
    if ((soloId && id !== soloId) || chatsAbiertos.has(id) || peticiones.has(id) || asiento?.id === id) { nuevos.push(id); continue; }
    const opciones = candidatosRotacion(pid(id)).filter(x => c.permitirRepetidos || !elegidos.has(x));
    if (!opciones.length) { nuevos.push(id); continue; }
    const elegido = opciones[sortear(opciones)];
    elegidos.add(elegido);
    const otro = nuevaInstancia(elegido, nuevos);
    // El nuevo aparece parado donde estaba el anterior (mismo centro y suelo).
    const pos = posicionHeredada(id, otro);
    if (pos) c.posiciones[otro] = pos;
    nuevos.push(otro);
    llegadosPorRotacion.add(otro);
    registrarEnHistorial(lugar, pid(id), elegido);
    cambios++;
  }
  if (!cambios) return 0;
  c.enPantalla = nuevos;
  ultimaRotacion = Date.now();
  datos.guardar();
  sincronizarVentanas();
  enviarEstado();
  return cambios;
}

// ---------- Siguiente / anterior personaje ----------
// Historial por lugar en pantalla (posición en enPantalla). Los cambios
// automáticos también se anotan, así "Anterior" recupera uno que pasó rápido.

const historiales = new Map(); // lugar -> { lista: [ids], pos }
const MAX_HISTORIAL = 50;

function historialDe(lugar, idActual) {
  let h = historiales.get(lugar);
  if (!h) { h = { lista: [idActual], pos: 0 }; historiales.set(lugar, h); }
  else if (h.lista[h.pos] !== idActual) { h.lista.splice(h.pos + 1); h.lista.push(idActual); h.pos = h.lista.length - 1; }
  return h;
}

function registrarEnHistorial(lugar, idViejo, idNuevo) {
  const h = historialDe(lugar, idViejo);
  h.lista.splice(h.pos + 1);
  h.lista.push(idNuevo);
  if (h.lista.length > MAX_HISTORIAL) h.lista.shift();
  h.pos = h.lista.length - 1;
}

// Dónde poner a idNuevo para que quede parado en el mismo punto que idViejo:
// mismo centro y mismo suelo (aunque sus ventanas tengan anchos distintos).
function posicionHeredada(idViejo, idNuevo) {
  const c = config();
  const v = ventanas.get(idViejo);
  if (v && !v.isDestroyed()) {
    const b = v.getBounds();
    const anchoViejo = medidas(idViejo).anchoPersonaje, anchoNuevo = medidas(idNuevo).anchoPersonaje;
    const centro = b.x + b.width - anchoViejo / 2;
    return { x: Math.round(centro - anchoNuevo / 2), y: b.y + b.height - medidas(idNuevo).alto };
  }
  return c.posiciones[idViejo] ? { ...c.posiciones[idViejo] } : null;
}

// Linux: en vez de cerrar la ventana y abrir otra (el gestor de ventanas,
// p. ej. Hyprland, pondría la nueva donde quisiera), se reutiliza la misma
// ventana, que ya está en su lugar, y se carga en ella al personaje nuevo.
function reutilizarVentana(idViejo, idNuevo, pos) {
  const v = ventanas.get(idViejo);
  if (!v || v.isDestroyed() || chatsAbiertos.has(idViejo) || asiento?.id === idViejo) return false;
  ventanas.delete(idViejo);
  llegadaEnPantalla.delete(idViejo);
  for (const s of [ocultosHorarioDescanso, ocultosPantallaCompleta]) if (s.delete(idViejo)) s.add(idNuevo);
  v.idPersonaje = idNuevo;
  ventanas.set(idNuevo, v);
  llegadaEnPantalla.set(idNuevo, Date.now());
  const { anchoPersonaje, alto } = medidas(idNuevo);
  const b = v.getBounds();
  v.setBounds({ x: pos ? pos.x : b.x, y: pos ? pos.y : b.y + b.height - alto, width: anchoPersonaje, height: alto });
  v.setIgnoreMouseEvents(true, REENVIO_RATON);
  const porRotacion = llegadosPorRotacion.delete(idNuevo);
  v.loadURL('app://local/index.html?id=' + encodeURIComponent(idNuevo) + (porRotacion ? '&rotacion=1' : ''));
  return true;
}

// Pone al personaje personajeNuevo en el lugar de idViejo, parado en el mismo punto.
function reemplazarEnPantalla(lugar, idViejo, personajeNuevo) {
  const c = config();
  const idNuevo = nuevaInstancia(personajeNuevo);
  const pos = posicionHeredada(idViejo, idNuevo);
  if (pos) c.posiciones[idNuevo] = pos;
  c.enPantalla[lugar] = idNuevo;
  if (ultimaUsada === idViejo) ultimaUsada = idNuevo; // el mismo lugar sigue siendo el de referencia
  llegadosPorRotacion.add(idNuevo);
  if (process.platform === 'linux') reutilizarVentana(idViejo, idNuevo, pos);
  ultimaRotacion = Date.now(); // el cambio automático vuelve a contar desde aquí
  datos.guardar();
  sincronizarVentanas();
  enviarEstado();
}

// direccion: 1 = siguiente, -1 = anterior. idPersonaje: el que se cambia
// (si no se indica, el principal). Devuelve { ok, nombre } o { ok: false, error }.
function navegarPersonaje(direccion, idPersonaje = null) {
  const c = config();
  // Sin indicar cuál: el último que usaste (si sigue en pantalla) o el primero.
  const idActual = idPersonaje && c.enPantalla.includes(idPersonaje) ? idPersonaje
    : (ultimaUsada && c.enPantalla.includes(ultimaUsada) ? ultimaUsada : c.enPantalla[0]);
  const lugar = c.enPantalla.indexOf(idActual);
  if (lugar < 0) return { ok: false, error: 'No hay ningún personaje en pantalla.' };
  if (asiento?.id === idActual) bajarDeVentana(idActual);
  const pidActual = pid(idActual);
  const h = historialDe(lugar, pidActual);
  // Válido: existe, no es el mismo y (sin repetidos) no está ya en pantalla.
  const valido = (id) => id && id !== pidActual && datos.buscarPersonaje(id) && (c.permitirRepetidos || !pidsEnPantalla().includes(id));
  let destino = null;
  if (direccion < 0) {
    for (let p = h.pos - 1; p >= 0; p--) if (valido(h.lista[p])) { destino = h.lista[p]; h.pos = p; break; }
    if (!destino) return { ok: false, error: 'No hay un personaje anterior todavía.' };
  } else {
    for (let p = h.pos + 1; p < h.lista.length; p++) if (valido(h.lista[p])) { destino = h.lista[p]; h.pos = p; break; }
    if (!destino) {
      // Uno nuevo al azar (favoritos más seguido, solo los marcados con 🔀;
      // si no hay ninguno marcado, cualquiera de los demás).
      let pool = candidatosRotacion(pidActual);
      if (!pool.length) pool = c.personajes.map(p => p.id).filter(valido);
      if (!pool.length) return { ok: false, error: 'No hay otros personajes para mostrar.' };
      destino = pool[sortear(pool)];
      registrarEnHistorial(lugar, pidActual, destino);
    }
  }
  reemplazarEnPantalla(lugar, idActual, destino);
  construirMenuBandeja();
  return { ok: true, nombre: datos.buscarPersonaje(destino).nombre };
}

ipcMain.handle('navegar-personaje', (e, direccion) => navegarPersonaje(direccion < 0 ? -1 : 1, idDe(e)));

function mostrarPersonaje(id, mostrar) {
  const c = config();
  c.enPantalla = c.enPantalla.filter(x => pid(x) !== id); // quita todas sus copias
  if (mostrar) c.enPantalla.push(id);
  datos.guardar();
  sincronizarVentanas();
  enviarEstado();
}

// Registra (o quita) el arranque con Windows apuntando al ejecutable actual:
// el instalado si existe, o Electron + la carpeta del proyecto en desarrollo.
function aplicarInicioConWindows() {
  if (process.platform === 'linux') {
    try { require('./linux').inicioAutomatico(!!config().iniciarConWindows, process.execPath, app.isPackaged ? [] : [path.resolve(app.getAppPath())]); }
    catch (e) { console.warn('Inicio automático:', e.message); }
    return;
  }
  app.setLoginItemSettings({
    openAtLogin: !!config().iniciarConWindows,
    path: process.execPath,
    args: app.isPackaged ? [] : [path.resolve(app.getAppPath())],
  });
}

// ---------- Atajo de teclado global ----------

function registrarAtajo() {
  globalShortcut.unregisterAll();
  atajoActivo = null;
  const opciones = [config().atajo, 'Control+Shift+Space', 'Control+Alt+A'];
  for (const a of opciones) {
    try { if (a && globalShortcut.register(a, abrirChatPrincipal)) { atajoActivo = a; break; } } catch { /* atajo inválido */ }
  }
  try { globalShortcut.register('Control+Shift+K', abrirComandos); } catch { /* atajo ocupado */ }
  try { globalShortcut.register(ATAJO_MICROFONO, activarMicrofono); } catch { /* atajo ocupado */ }
  try { if (!globalShortcut.register(ATAJO_EXPLICAR, explicarSeleccion)) console.warn('El atajo Ctrl+Shift+E lo usa otro programa.'); } catch { /* atajo ocupado */ }
}

// ---------- Explicar o traducir el texto seleccionado (Ctrl+Shift+E) ----------
// Copia la selección del programa activo (y luego devuelve el portapapeles
// como estaba), abre una ventanita junto al cursor y le pide a la IA.

const ATAJO_EXPLICAR = 'Control+Shift+E';
let ventanaExplicacion = null;
let textoExplicacion = '';
let peticionExplicacion = null;
const INSTRUCCIONES_EXPLICAR = {
  explicar: 'Explícame este texto de forma clara y sencilla, en pocas frases. Si hay términos técnicos, explícalos.',
  traducir: 'Traduce este texto (al español si está en otro idioma, o al inglés si está en español). Devuelve solo la traducción.',
  resumir: 'Resume este texto en 2 a 4 viñetas cortas.',
  corregir: 'Corrige la ortografía, la gramática y la redacción de este texto. Devuelve solo el texto corregido.',
};

async function explicarSeleccion() {
  const { clipboard } = require('electron');
  if (process.platform === 'linux') {
    textoExplicacion = String(await clipboard.readText('selection') || '').trim().slice(0, 12000);
    abrirVentanaExplicacion();
    return;
  }
  // Se guarda el portapapeles para devolverlo como estaba.
  // (En Electron reciente algunas lecturas pueden devolver promesas: se esperan.)
  const antes = { text: await clipboard.readText(), html: await clipboard.readHTML(), image: await clipboard.readImage() };
  let texto = '';
  try {
    clipboard.clear();
    await ayudante.copiarSeleccion();
    texto = String(await clipboard.readText() || '').trim();
  } catch (e) { console.warn('Copiar selección:', e.message); }
  finally {
    setTimeout(() => {
      const restaurar = {};
      if (antes.text) restaurar.text = antes.text;
      if (antes.html) restaurar.html = antes.html;
      if (!antes.image.isEmpty()) restaurar.image = antes.image;
      if (Object.keys(restaurar).length) clipboard.write(restaurar); else clipboard.clear();
    }, 200);
  }
  textoExplicacion = texto.slice(0, 12000);
  abrirVentanaExplicacion();
}

function abrirVentanaExplicacion() {
  const c = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(c).workArea;
  const ancho = 440, alto = 320;
  const x = Math.round(Math.min(Math.max(area.x, c.x + 12), area.x + area.width - ancho));
  const y = Math.round(Math.min(Math.max(area.y, c.y + 16), area.y + area.height - alto));
  const enviarTexto = () => ventanaExplicacion?.webContents.send('explicacion', { tipo: 'texto', texto: textoExplicacion });
  if (ventanaExplicacion) {
    ventanaExplicacion.setPosition(x, y);
    ventanaExplicacion.show(); ventanaExplicacion.focus();
    enviarTexto();
    return;
  }
  ventanaExplicacion = new BrowserWindow({
    width: ancho, height: alto, x, y, frame: false, transparent: true, resizable: true, minWidth: 320, minHeight: 200,
    skipTaskbar: true, alwaysOnTop: true, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  ventanaExplicacion.loadURL('app://local/explicacion.html');
  ventanaExplicacion.once('ready-to-show', () => { ventanaExplicacion.show(); ventanaExplicacion.focus(); enviarTexto(); });
  ventanaExplicacion.on('blur', () => setTimeout(() => { if (ventanaExplicacion && !ventanaExplicacion.isFocused()) ventanaExplicacion.close(); }, 150));
  ventanaExplicacion.on('closed', () => { peticionExplicacion?.abort(); ventanaExplicacion = null; });
}

ipcMain.handle('explicacion-accion', async (e, { modo }) => {
  const wc = e.sender;
  const instruccion = INSTRUCCIONES_EXPLICAR[modo];
  if (!instruccion || !textoExplicacion) return false;
  peticionExplicacion?.abort();
  const control = new AbortController();
  peticionExplicacion = control;
  const p = personajeDeVentana(ventanaPrincipal()[0]) || config().personajes[0] || { id: '_rapido', nombre: 'Asistente', personalidad: '' };
  try {
    await ia.conversar({
      personaje: { ...p, id: '_rapido' }, texto: instruccion, adjuntos: { portapapeles: textoExplicacion }, senal: control.signal,
      alTexto: (t) => { if (!wc.isDestroyed()) wc.send('explicacion', { tipo: 'delta', t }); },
      alExpresion: () => {}, alHerramienta: () => {},
      ctx: { personajeId: null, avisarCambio: () => {}, capturar: async () => { throw new Error('no disponible'); } },
    });
    if (!wc.isDestroyed()) wc.send('explicacion', { tipo: 'fin' });
  } catch (err) {
    if (!control.signal.aborted) {
      registro.anotar('error', 'explicar', err?.message || err);
      if (!wc.isDestroyed()) wc.send('explicacion', { tipo: 'error', error: ia.mensajeDeError(err) });
    }
  } finally {
    datos.borrarConversacion('_rapido'); // no se guarda historial de esto
    if (peticionExplicacion === control) peticionExplicacion = null;
  }
  return true;
});
ipcMain.on('explicacion-cerrar', () => ventanaExplicacion?.close());

function activarMicrofono() {
  if (avisos.ocultarPersonajes() || (enPantallaCompleta && config().pantallaCompleta.ocultar)) return;
  if (!ventanas.size && config().personajes[0]) {
    config().enPantalla = [config().personajes[0].id];
    datos.guardar();
    sincronizarVentanas();
  }
  const [, v] = ventanaPrincipal();
  if (!v || v.isDestroyed()) return;
  if (!v.isVisible()) v.show();
  v.focus();
  v.webContents.send('abrir-chat');
  setTimeout(() => { if (!v.isDestroyed()) v.webContents.send('activar-microfono'); }, 350);
}

// ---------- Avisos ----------

function aplicarDescansoProgramado(activo) {
  const ocultar = activo && config().horarioDescanso.ocultarPersonajes;
  if (ocultar) {
    for (const [id, v] of ventanas) if (v.isVisible()) { ocultosHorarioDescanso.add(id); v.hide(); }
  } else {
    for (const id of ocultosHorarioDescanso) {
      const v = ventanas.get(id);
      if (v && config().enPantalla.includes(id)) v.showInactive();
    }
    ocultosHorarioDescanso.clear();
  }
  construirMenuBandeja();
  ventanaAjustes?.webContents.send('estado', estadoAjustes());
}

// Pantalla completa (juego, video, presentación): los personajes se ocultan
// y los avisos se guardan para después. Al salir, reaparecen y entregan lo
// pendiente.
function aplicarPantallaCompleta(activo) {
  if (recortando) return; // la ventana de recorte también es de pantalla completa
  enPantallaCompleta = activo;
  if (!config().pantallaCompleta.ocultar) { enPantallaCompleta = false; return; }
  if (activo) {
    for (const [id, v] of ventanas) if (v.isVisible()) { ocultosPantallaCompleta.add(id); v.hide(); }
    ventanaMonitor?.hide();
  } else {
    if (ventanaMonitor && config().monitor.visible) ventanaMonitor.showInactive();
    for (const id of ocultosPantallaCompleta) {
      const v = ventanas.get(id);
      if (v && config().enPantalla.includes(id) && !avisos.ocultarPersonajes()) v.showInactive();
    }
    ocultosPantallaCompleta.clear();
    // Entrega lo que llegó mientras tanto (sin repetir avisos de bienestar).
    const pendientes = avisosEnEspera.splice(0);
    pendientes.forEach((a, i) => setTimeout(() => entregarAviso(a), 1500 + i * 4000));
  }
  construirMenuBandeja();
}

// "No molestar" temporal (lo activan las escenas): los avisos no urgentes se
// guardan en el Centro de avisos y salen al terminar.
let noMolestarHasta = 0;
const URGENTES = ['recordatorio', 'calendario', 'pomodoro', 'habito', 'escena'];
function noMolestar(minutos) {
  noMolestarHasta = minutos > 0 ? Date.now() + minutos * 60000 : 0;
  construirMenuBandeja();
}

function entregarAviso(aviso) {
  // Al celular (si está configurado); solo la primera vez, no al repetirse.
  if (!aviso.historialId) celular.quizaEnviar(aviso);
  if (Date.now() < noMolestarHasta && !URGENTES.includes(aviso.tipo)) {
    if (['bienestar', 'enfoque'].includes(aviso.tipo)) return;
    if (aviso.historialId) centroAvisos.posponerHasta(aviso.historialId, noMolestarHasta);
    else centroAvisos.registrar(aviso, noMolestarHasta);
    return;
  }
  if (enPantallaCompleta) {
    if (aviso.tipo === 'bienestar') return;
    const n = aviso.historialId ? null : centroAvisos.registrar(aviso);
    avisosEnEspera.push({ ...aviso, historialId: aviso.historialId || n?.id });
    // Lo urgente sale igual como notificación de Windows (Windows decide si la muestra).
    if (['recordatorio', 'calendario'].includes(aviso.tipo) && Notification.isSupported()) new Notification({ title: 'Asistente', body: aviso.texto }).show();
    return;
  }
  avisos.actualizarHorarioSilencio();
  const silenciar = avisos.silenciarAvisos();
  if (silenciar && ['bienestar', 'pomodoro'].includes(aviso.tipo)) {
    const n = aviso.historialId ? null : centroAvisos.registrar(aviso);
    const idAviso = aviso.historialId || n?.id;
    if (idAviso) centroAvisos.marcarLeido(idAviso, true);
    return;
  }
  if (silenciar && aviso.historialId) { centroAvisos.posponerHasta(aviso.historialId, avisos.finHorarioSilencio()); return; }
  if (!aviso.historialId) centroAvisos.registrar(aviso, silenciar ? avisos.finHorarioSilencio() : 0);
  if (silenciar) return;
  let id = aviso.personajeId && ventanas.has(aviso.personajeId) ? aviso.personajeId : ventanaPrincipal()[0];
  const v = id && ventanas.get(id);
  const ocultar = avisos.ocultarPersonajes();
  if (v && !ocultar) {
    if (!v.isVisible() && aviso.persistente) v.showInactive();
    v.webContents.send('aviso', aviso);
  }
  // Los recordatorios y el Pomodoro también salen como notificación de Windows.
  if (!['bienestar', 'resumen', 'clima'].includes(aviso.tipo) && Notification.isSupported()) {
    const p = personajeDeVentana(id);
    const n = new Notification({ title: p ? p.nombre : 'Asistente', body: aviso.texto, silent: false });
    n.on('click', () => { if (v && !avisos.ocultarPersonajes()) { v.showInactive(); v.webContents.send('abrir-chat'); } });
    n.show();
  }
}

// Uno camina hacia el otro hasta quedar lado a lado (si caminar está
// permitido y están en la misma pantalla). Devuelve cuando llega.
async function acercar(idQueCamina, idDestino) {
  const v = ventanas.get(idQueCamina), otro = ventanas.get(idDestino);
  if (!v || !otro || config().ahorro || !config().pasear) return;
  const a = v.getBounds(), b = otro.getBounds();
  if (screen.getDisplayMatching(a).id !== screen.getDisplayMatching(b).id) return;
  const separacion = Math.round(a.width * 0.75);
  const area = screen.getDisplayMatching(a).workArea;
  let destino = a.x < b.x ? b.x - separacion : b.x + separacion;
  destino = Math.max(area.x - 10, Math.min(area.x + area.width - a.width + 10, destino));
  const distancia = Math.abs(destino - a.x);
  if (distancia < 40) return;
  const velocidad = 130; // px/s
  v.webContents.send('caminar-a', { x: destino, velocidad });
  await new Promise(r => setTimeout(r, Math.min(15000, distancia / velocidad * 1000 + 700)));
}

// Devuelve { ok } o { ok: false, error } para poder explicar por qué no platicaron.
let platicando = false;
async function platicar() {
  const ids = config().enPantalla.filter(id => ventanas.has(id) && ventanas.get(id).isVisible());
  if (ids.length < 2) return { ok: false, error: 'Necesito al menos dos personajes visibles en pantalla.' };
  if (chatsAbiertos.size) return { ok: false, error: 'Cierra el chat primero: no platican mientras hablas con uno de ellos.' };
  if (enPantallaCompleta) return { ok: false, error: 'Hay una aplicación en pantalla completa.' };
  if (platicando) return { ok: false, error: 'Ya están platicando.' };
  platicando = true;
  // Dos personajes distintos (una copia no platica consigo misma). El id de
  // cada uno es el de su ventana, así el diálogo sale en la ventana correcta.
  const mezcla = ids.sort(() => Math.random() - 0.5);
  const insA = mezcla[0], insB = mezcla.find(x => pid(x) !== pid(insA));
  if (!insB) { platicando = false; return { ok: false, error: 'Los personajes en pantalla son el mismo: necesito dos distintos.' }; }
  const a = { ...personajeDeVentana(insA), id: insA }, b = { ...personajeDeVentana(insB), id: insB };
  let lineas;
  try { lineas = await ia.generarDialogo(a, b); }
  catch (e) { platicando = false; console.warn('Plática:', e.message); return { ok: false, error: ia.mensajeDeError(e) }; }
  if (!lineas.length) { platicando = false; return { ok: false, error: 'La IA no escribió ninguna plática. Intenta de nuevo.' }; }
  if (chatsAbiertos.size) { platicando = false; return { ok: false, error: 'Se abrió el chat; la plática se canceló.' }; }
  // La conversación sigue sola en pantalla; el botón no espera a que termine.
  decirDialogo(a, b, lineas).catch(e => console.warn('Plática:', e.message)).finally(() => { platicando = false; });
  return { ok: true };
}

async function decirDialogo(a, b, lineas) {
  await acercar(b.id, a.id);
  // Se saludan antes de platicar.
  for (const id of [a.id, b.id]) ventanas.get(id)?.webContents.send('reaccion', { tipo: 'saludar' });
  await new Promise(r => setTimeout(r, 900));
  for (const l of lineas) {
    const v = ventanas.get(l.quien);
    const otro = ventanas.get(l.quien === a.id ? b.id : a.id);
    if (!v || !otro || chatsAbiertos.size) return;
    const dx = otro.getBounds().x - v.getBounds().x;
    v.webContents.send('decir', { texto: l.texto, haciaX: Math.sign(dx) });
    await new Promise(r => setTimeout(r, 2600 + l.texto.length * 45));
  }
}

// ---------- Cursor ----------
// Cada 80 ms con el ratón cerca (así el personaje recibe el clic en cuanto
// le pasas el ratón), cada 250 ms si está lejos; solo se avisa a las ventanas
// cerca del cursor y solo si algo se movió.
// También se manda la posición dentro de la ventana: así el personaje deja
// de ser "transparente al ratón" cuando arrastras un archivo encima (en un
// arrastre de Windows la página no recibe movimientos del ratón).
// En modo ahorro solo se envía cuando el cursor está dentro de la ventana.

function seguirCursor() {
  const lejos = new Set();
  // En Hyprland la posición del ratón se pide a Hyprland (ver linux.js).
  const linux = process.platform === 'linux' ? require('./linux') : null;
  let firmaAnterior = '';
  let algunoCerca = false;
  const tic = async () => {
    // Cada 80 ms con el ratón cerca de algún personaje (para que reciba el
    // clic al instante); cada 250 ms si está lejos; cada segundo sin personajes.
    let siguiente = 1000;
    try {
      if (ventanas.size) {
        const c = (linux?.esHyprland && await linux.cursorHyprland()) || screen.getCursorScreenPoint();
        const visibles = [...ventanas].filter(([, v]) => !v.isDestroyed() && v.isVisible());
        // Si no se movió ni el ratón ni ningún personaje, no hay nada que avisar.
        const firma = `${c.x},${c.y}|${config().ahorro ? 1 : 0}|` + visibles.map(([id, v]) => { const b = v.getBounds(); return `${id}:${b.x},${b.y},${b.width},${b.height}`; }).join(';');
        if (firma !== firmaAnterior) {
          firmaAnterior = firma;
          algunoCerca = false;
          const ahorro = config().ahorro;
          for (const [id, v] of visibles) {
            const b = v.getBounds();
            const dentro = c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
            const local = dentro ? { lx: c.x - b.x, ly: c.y - b.y } : {};
            if (dentro) algunoCerca = true;
            if (ahorro) { if (dentro) v.webContents.send('cursor', { dx: 9999, dy: 9999, ...local }); continue; }
            const { anchoPersonaje } = medidas(id);
            const dx = Math.round(c.x - (b.x + b.width - anchoPersonaje / 2));
            const dy = Math.round(c.y - (b.y + b.height * 0.25));
            const cerca = Math.abs(dx) < 500 && Math.abs(dy) < 500;
            if (cerca) { algunoCerca = true; lejos.delete(id); v.webContents.send('cursor', { dx, dy, ...local }); }
            else if (!lejos.has(id)) { lejos.add(id); v.webContents.send('cursor', { dx: 9999, dy: 9999 }); }
          }
        }
        siguiente = algunoCerca ? 80 : 250;
      }
    } catch (e) { console.warn('Cursor:', e.message); }
    setTimeout(tic, siguiente);
  };
  tic();
}

// ---------- Subirse a las ventanas ----------
// El ayudante dice cuál es la ventana activa (solo si la función está
// encendida). Un personaje puede subirse a su borde de arriba y caminar
// por él; si la ventana se mueve lo acompaña, y si se cierra, se minimiza o
// se maximiza, se baja al suelo. Solo un personaje a la vez.

let asiento = null; // { id, hwnd, offset, rect }

function actualizarVigiaVentanas() {
  const c = config();
  const activo = c.subirseVentanas !== false && c.pasear && !c.ahorro;
  ayudante.foco('ventanas', activo);
  if (!activo && asiento) bajarDeVentana(asiento.id);
}

// Rectángulo del ayudante (píxeles reales) a coordenadas de Electron.
const aDip = (r) => { try { return screen.screenToDipRect(null, r); } catch { return r; } };
const PROGRAMAS_PROPIOS = /^(asistente|electron)$/i;
let pruebaVentanaPropia = false; // solo el modo de prueba se sube a una ventana propia

// ¿Sirve la ventana activa para subirse? Devuelve su rectángulo o null.
function ventanaParaSubirse(id) {
  const va = ayudante.ventanaActiva();
  const v = ventanas.get(id);
  if (!va || !v || va.maximizada || (!pruebaVentanaPropia && PROGRAMAS_PROPIOS.test(va.programa)) || !va.titulo) return null;
  if (/^(Program Manager|Barra de tareas|Taskbar)$/i.test(va.titulo)) return null;
  const r = aDip(va.rect);
  const { anchoPersonaje } = medidas(id);
  const b = v.getBounds();
  const area = screen.getDisplayMatching(r).workArea;
  if (r.width < anchoPersonaje * 1.3 || r.height < 120) return null;
  if (r.y - b.height + 40 < area.y) return null; // no cabe arriba (el espacio del globo puede salirse)
  if (r.y > area.y + area.height - 150) return null;
  return { hwnd: va.hwnd, rect: r };
}

function colocarSobre(id, rect) {
  const v = ventanas.get(id);
  if (!v || !asiento) return;
  const { anchoPersonaje } = medidas(id);
  const b = v.getBounds();
  const min = rect.x - anchoPersonaje * 0.2, max = rect.x + rect.width - anchoPersonaje * 0.8;
  const izqPersonaje = Math.max(min, Math.min(max, rect.x + asiento.offset));
  v.setBounds({ x: Math.round(izqPersonaje + anchoPersonaje - b.width), y: Math.round(rect.y - b.height + 6), width: b.width, height: b.height });
  v.webContents.send('sentada', { activo: true, minX: Math.round(min + anchoPersonaje - b.width), maxX: Math.round(max + anchoPersonaje - b.width) });
}

function bajarDeVentana(id) {
  if (!asiento || asiento.id !== id) return;
  asiento = null;
  ayudante.seguir(0);
  const v = ventanas.get(id);
  if (!v || v.isDestroyed()) return;
  const b = v.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  v.setPosition(b.x, area.y + area.height - b.height);
  v.webContents.send('sentada', { activo: false });
  v.webContents.send('reaccion', { tipo: 'aterrizar' });
}

ayudante.alRect(({ hwnd, rect, estado }) => {
  if (!asiento || hwnd !== asiento.hwnd) return;
  if (estado !== 'ok') { bajarDeVentana(asiento.id); return; }
  asiento.rect = aDip(rect);
  colocarSobre(asiento.id, asiento.rect);
});

// El personaje pide subirse: devuelve dónde ponerse (debajo de la ventana).
ipcMain.handle('subir-a-ventana', (e) => {
  const id = idDe(e);
  if (!id || asiento || chatsAbiertos.has(id)) return null;
  const objetivo = ventanaParaSubirse(id);
  if (!objetivo) return null;
  const v = ventanas.get(id);
  const b = v.getBounds();
  const { anchoPersonaje } = medidas(id);
  const r = objetivo.rect;
  const izq = r.x + Math.random() * Math.max(0, r.width - anchoPersonaje);
  return { hwnd: objetivo.hwnd, x: Math.round(izq + anchoPersonaje - b.width) };
});
// Ya caminó hasta debajo: salta y se sube.
ipcMain.handle('subir-confirmar', (e, hwnd) => {
  const id = idDe(e);
  const objetivo = id && ventanaParaSubirse(id);
  if (!objetivo || objetivo.hwnd !== hwnd || asiento) return false;
  const v = ventanas.get(id);
  const b = v.getBounds();
  const { anchoPersonaje } = medidas(id);
  asiento = { id, hwnd, rect: objetivo.rect, offset: b.x + b.width - anchoPersonaje - objetivo.rect.x };
  colocarSobre(id, objetivo.rect);
  ayudante.seguir(hwnd);
  return true;
});
ipcMain.handle('bajar-de-ventana', (e) => { bajarDeVentana(idDe(e)); return true; });

// ---------- Cambiar de monitor ----------
// El personaje camina hasta el borde y aparece en el borde del otro monitor,
// a la altura de su barra de tareas.
ipcMain.handle('cambiar-pantalla', (e, { id: idPantalla, lado }) => {
  const v = ventanas.get(idDe(e));
  const d = screen.getAllDisplays().find(x => x.id === idPantalla);
  if (!v || !d || asiento?.id === idDe(e)) return null;
  const b = v.getBounds();
  const a = d.workArea;
  const x = lado === 'izquierda' ? a.x + a.width - b.width + 10 : a.x - 10;
  v.setPosition(Math.round(x), Math.round(a.y + a.height - b.height));
  return { ventana: v.getBounds(), area: a };
});

// ---------- IPC: ventana del personaje ----------

ipcMain.handle('obtener-estado', (e) => {
  const id = idDe(e);
  return id ? estadoPublico(id) : estadoAjustes();
});
ipcMain.on('ignorar-mouse', (e, ignorar) => { const v = ventanas.get(idDe(e)); v?.setIgnoreMouseEvents(ignorar, REENVIO_RATON); });
ipcMain.on('mover-ventana', (e, { dx, dy }) => {
  const id = idDe(e);
  const v = ventanas.get(id);
  if (!v) return;
  movidosPorUsuario.add(id); // (Linux: ya no se recoloca al aparecer)
  // Si está sobre una ventana: caminar por el borde actualiza su lugar;
  // arrastrarla hacia arriba o abajo la baja.
  if (asiento?.id === id) {
    if (dy) { asiento = null; ayudante.seguir(0); v.webContents.send('sentada', { activo: false }); }
    else asiento.offset += dx;
  }
  const [x, y] = v.getPosition();
  v.setPosition(Math.round(x + dx), Math.round(y + dy));
});
ipcMain.handle('chat-visible', (e, visible) => { const id = idDe(e); fijarChatVisible(id, visible); if (visible) ultimaUsada = id; return true; });
ipcMain.on('enfocar', (e) => { const id = idDe(e); ultimaUsada = id; ventanas.get(id)?.focus(); });
ipcMain.on('menu-contextual', (e) => {
  if (process.platform === 'linux') {
    if (!menuBandeja) construirMenuBandeja();
    menuBandeja?.popup({ window: BrowserWindow.fromWebContents(e.sender) || undefined });
  } else bandeja?.popUpContextMenu();
});
ipcMain.on('abrir-ajustes', (_e, seccion) => abrirAjustes(seccion));
ipcMain.on('abrir-enlace', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle('obtener-limites', (e) => {
  const v = ventanas.get(idDe(e));
  if (!v) return null;
  const b = v.getBounds();
  const pantalla = screen.getDisplayMatching(b);
  return {
    ventana: b, area: pantalla.workArea, chatAbierto: chatsAbiertos.has(idDe(e)),
    pantallaId: pantalla.id, pantallas: screen.getAllDisplays().map(d => ({ id: d.id, area: d.workArea })),
  };
});
ipcMain.handle('historial', (e) => datos.historialVisible(pid(idDe(e))));
ipcMain.handle('leer-portapapeles', async () => (await sistema.leerPortapapeles()).slice(0, 20000));
ipcMain.handle('capturar-pantalla', async (e) => {
  const v = ventanas.get(idDe(e));
  const display = v ? screen.getDisplayMatching(v.getBounds()) : undefined;
  return sistema.capturarPantalla(display, [...ventanas.values(), ventanaAjustes]);
});
ipcMain.on('pomodoro-detener', () => avisos.detenerPomodoro());

// Captura de una zona: congela la pantalla, deja elegir un rectángulo y lo recorta.
let recorteEnCurso = null;
ipcMain.handle('capturar-zona', async (e) => {
  if (recorteEnCurso) return null;
  const v = ventanas.get(idDe(e));
  const display = v ? screen.getDisplayMatching(v.getBounds()) : screen.getPrimaryDisplay();
  recortando = true;
  try {
    const imagen = await sistema.capturarCompleta(display, [...ventanas.values(), ventanaAjustes]);
    const rect = await new Promise((resolve) => {
      const w = new BrowserWindow({
        ...display.bounds, frame: false, show: false, skipTaskbar: true, resizable: false, movable: false,
        alwaysOnTop: true, backgroundColor: '#000000', enableLargerThanScreen: true,
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
      });
      w.setAlwaysOnTop(true, 'screen-saver');
      recorteEnCurso = { ventana: w, resolve };
      w.loadURL('app://local/recorte.html');
      w.webContents.once('did-finish-load', () => {
        w.webContents.send('recorte-imagen', 'data:image/jpeg;base64,' + imagen.toJPEG(88).toString('base64'));
        setTimeout(() => { if (!w.isDestroyed()) { w.show(); w.focus(); } }, 80);
      });
      w.on('closed', () => { if (recorteEnCurso?.ventana === w) { recorteEnCurso = null; resolve(null); } });
    });
    return rect ? sistema.recortar(imagen, rect) : null;
  } finally {
    recortando = false;
  }
});
ipcMain.on('recorte-listo', (_e, rect) => {
  const r = recorteEnCurso;
  if (!r) return;
  recorteEnCurso = null;
  r.resolve(rect && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) ? rect : null);
  if (!r.ventana.isDestroyed()) r.ventana.close();
});

// Archivos soltados sobre el personaje: se preparan aquí y el chat solo
// guarda un identificador (el contenido no viaja dos veces por IPC).
ipcMain.handle('archivos-soltados', async (_e, rutas) => {
  const salida = [];
  for (const [id, a] of archivosPendientes) if (a.vence < Date.now()) archivosPendientes.delete(id);
  for (const ruta of (Array.isArray(rutas) ? rutas : []).slice(0, 5)) {
    try {
      const a = await sistema.prepararArchivo(String(ruta));
      const id = datos.nuevoId('f');
      archivosPendientes.set(id, { bloque: a.bloque, vence: Date.now() + 30 * 60000 });
      salida.push({ id, nombre: a.nombre, tipo: a.tipo, miniatura: a.miniatura || null });
    } catch (err) { salida.push({ error: err.message }); }
  }
  return salida;
});

ipcMain.handle('monitor-mostrar', (_e, mostrar) => { mostrarMonitor(mostrar); return true; });
ipcMain.on('monitor-menu', () => {
  Menu.buildFromTemplate([
    { label: 'Abrir el Administrador de tareas', click: () => require('child_process').spawn('taskmgr.exe', [], { detached: true, stdio: 'ignore' }).unref() },
    { label: 'Volver a la esquina', click: () => { const a = screen.getPrimaryDisplay().workArea; ventanaMonitor?.setPosition(a.x + a.width - ANCHO_MONITOR - 16, a.y + 16); } },
    { type: 'separator' },
    { label: 'Ocultar panel', click: () => mostrarMonitor(false) },
  ]).popup({ window: ventanaMonitor || undefined });
});

ipcMain.handle('trivia-ia', async (_e, tema) => {
  try { return { ok: true, preguntas: await ia.generarTrivia(tema) }; }
  catch (err) { return { ok: false, error: ia.mensajeDeError(err) }; }
});

// ---------- IPC: chat ----------

ipcMain.handle('chat-enviar', async (e, { texto, adjuntos }) => {
  const id = idDe(e);
  const p = personajeDeVentana(id); // las copias comparten conversación
  if (!p) return { ok: false, error: 'No hay personaje.' };
  ultimaUsada = id;
  peticiones.get(id)?.abort();
  const control = new AbortController();
  peticiones.set(id, control);
  const wc = e.sender;
  const v = ventanas.get(id);
  // Los archivos soltados llegan como identificadores; aquí se cambian por su contenido.
  const archivos = (adjuntos?.archivos || []).map(fid => archivosPendientes.get(fid)?.bloque).filter(Boolean);
  for (const fid of adjuntos?.archivos || []) archivosPendientes.delete(fid);
  try {
    await ia.conversar({
      personaje: p, texto, adjuntos: { ...adjuntos, archivos }, senal: control.signal,
      alTexto: (t) => wc.send('chat-delta', t),
      alExpresion: (x) => wc.send('chat-expresion', x),
      alHerramienta: (nombre) => wc.send('chat-herramienta', nombre),
      ctx: {
        personajeId: id,
        personajeReal: p.id,
        ventana: v,
        mostrarMonitor,
        activarEscena,
        alHabito: celebrarHabito,
        capturar: () => sistema.capturarPantalla(v ? screen.getDisplayMatching(v.getBounds()) : undefined, [...ventanas.values(), ventanaAjustes]),
        avisarCambio: () => ventanaAjustes?.webContents.send('estado', estadoAjustes()),
      },
    });
    return { ok: true };
  } catch (err) {
    if (control.signal.aborted) return { ok: false, cancelado: true };
    registro.anotar('error', 'chat', `${config().proveedor}:`, err?.status || '', err?.message || err);
    return { ok: false, error: ia.mensajeDeError(err) };
  } finally {
    if (peticiones.get(id) === control) peticiones.delete(id);
  }
});
ipcMain.on('chat-cancelar', (e) => peticiones.get(idDe(e))?.abort());
ipcMain.on('chat-reiniciar', (e) => datos.borrarConversacion(pid(idDe(e))));

// ---------- IPC: ajustes ----------

ipcMain.handle('agregar-personaje', async () => {
  const r = await dialog.showOpenDialog(ventanaAjustes, {
    title: 'Elige la imagen del personaje',
    filters: [{ name: 'Imágenes y videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'webm'] }, { name: 'Video WebM con transparencia', extensions: ['webm'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (r.canceled) return { agregados: [] };
  const agregados = r.filePaths.map(f => datos.agregarPersonaje(f, path.parse(f).name.replace(/[-_]+/g, ' ')).id);
  sincronizarVentanas();
  enviarEstado();
  return { agregados };
});

ipcMain.handle('agregar-expresion', async (_e, { id, clave }) => {
  const p = datos.buscarPersonaje(id);
  if (!p || !datos.EXPRESIONES.some(x => x.clave === clave)) return false;
  const r = await dialog.showOpenDialog(ventanaAjustes, {
    title: 'Elige la imagen para esta expresión',
    filters: [{ name: 'Imágenes y videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'webm'] }, { name: 'Video WebM con transparencia', extensions: ['webm'] }],
    properties: ['openFile'],
  });
  if (r.canceled) return false;
  const { archivo } = datos.guardarImagen(r.filePaths[0]);
  datos.borrarImagen(p.expresiones[clave]);
  p.expresiones[clave] = archivo;
  datos.guardar();
  enviarEstado();
  return true;
});

ipcMain.handle('quitar-expresion', (_e, { id, clave }) => {
  const p = datos.buscarPersonaje(id);
  if (!p) return false;
  datos.borrarImagen(p.expresiones[clave]);
  delete p.expresiones[clave];
  datos.guardar();
  enviarEstado();
  return true;
});

ipcMain.handle('editar-personaje', (_e, { id, nombre, personalidad, estilo, temas, favorito, enRotacion }) => {
  const p = datos.buscarPersonaje(id);
  if (!p) return false;
  if (typeof nombre === 'string') p.nombre = nombre.trim().slice(0, 40) || p.nombre;
  if (typeof personalidad === 'string') p.personalidad = personalidad.trim().slice(0, 1500);
  if (typeof estilo === 'string') p.estilo = estilo.trim().slice(0, 500);
  if (typeof temas === 'string') p.temas = temas.trim().slice(0, 500);
  if (typeof favorito === 'boolean') p.favorito = favorito;
  if (typeof enRotacion === 'boolean') p.enRotacion = enRotacion;
  datos.guardar();
  if (typeof favorito === 'boolean' || typeof enRotacion === 'boolean') construirMenuBandeja();
  enviarEstado();
  return true;
});

// Elimina uno o varios personajes (con confirmación). Sus imágenes y videos
// van a la Papelera de reciclaje, por si te equivocas; su conversación y sus
// recuerdos propios se borran. Tus archivos originales nunca se tocan.
async function eliminarPersonajes(ids, { sinConfirmar = false } = {}) {
  const lista = [...new Set(Array.isArray(ids) ? ids : [ids])].map(datos.buscarPersonaje).filter(Boolean);
  if (!lista.length) return { ok: false, eliminados: 0 };
  const varios = lista.length > 1;
  if (!sinConfirmar) {
    const nombres = lista.slice(0, 6).map(p => '• ' + p.nombre).join('\n') + (lista.length > 6 ? `\n… y ${lista.length - 6} más` : '');
    const r = await dialog.showMessageBox(ventanaAjustes, {
      type: 'warning', buttons: [varios ? `Eliminar ${lista.length} personajes` : 'Eliminar', 'Cancelar'], defaultId: 1, cancelId: 1,
      message: varios ? `¿Eliminar ${lista.length} personajes?` : `¿Eliminar a "${lista[0].nombre}"?`,
      detail: (varios ? nombres + '\n\n' : '') + 'Sus imágenes y videos se mandan a la Papelera de reciclaje (puedes recuperarlos desde ahí). Su conversación con el asistente se borra. Tus archivos originales no se tocan.',
    });
    if (r.response !== 0) return { ok: false, cancelado: true, eliminados: 0 };
  }
  let aPapelera = 0;
  for (const p of lista) {
    for (const ruta of datos.eliminarPersonaje(p.id, { conservarArchivos: true })) {
      try { await shell.trashItem(ruta); aPapelera++; }
      catch { try { fs.unlinkSync(ruta); } catch { /* ya no existía */ } }
    }
    proporciones.delete(p.id);
  }
  sincronizarVentanas();
  enviarEstado();
  return { ok: true, eliminados: lista.length, aPapelera };
}
ipcMain.handle('eliminar-personaje', async (_e, id) => (await eliminarPersonajes([id])).ok);
ipcMain.handle('eliminar-personajes', (_e, ids) => eliminarPersonajes(ids));

ipcMain.handle('mostrar-personaje', (_e, { id, mostrar }) => { mostrarPersonaje(id, mostrar); return true; });

ipcMain.on('video-termino', (e) => alTerminarVideo(idDe(e)));
ipcMain.on('fijar-proporcion', (e, proporcion) => fijarProporcion(idDe(e), proporcion));
ipcMain.handle('rotacion-guardar', (_e, r) => { fijarRotacion(r || {}); return true; });
ipcMain.handle('rotacion-ahora', () => ({ cambios: rotarPersonajes(true) }));

ipcMain.handle('guardar-ajustes', (_e, cambios) => {
  const c = config();
  const permitidos = ['proveedor', 'modeloClaude', 'modeloOpenAI', 'modeloChatGPT', 'modeloOllama', 'urlOllama', 'tamano', 'siempreEncima', 'saludosAleatorios',
    'pasear', 'iniciarConWindows', 'ahorro', 'atajo', 'nombreAsistente', 'nombreUsuario', 'bienestar', 'platicarEntreEllos', 'pomodoro', 'voz', 'horarioDescanso',
    'decoraciones', 'subirseVentanas', 'cambiarMonitor', 'permitirRepetidos'];
  if ('pantallaCompleta' in cambios) {
    c.pantallaCompleta = { ocultar: !!cambios.pantallaCompleta?.ocultar };
    aplicarPantallaCompleta(ayudante.pantallaCompleta());
  }
  if ('actualizaciones' in cambios) { c.actualizaciones = { auto: !!cambios.actualizaciones?.auto }; actualizador.programar(); }
  const antes = { tamano: c.tamano, atajo: c.atajo };
  for (const k of permitidos) if (k in cambios) c[k] = cambios[k];
  if (['subirseVentanas', 'pasear', 'ahorro'].some(k => k in cambios)) actualizarVigiaVentanas();
  if ('horarioDescanso' in cambios) {
    const h = cambios.horarioDescanso || {}, hhmm = (v, d) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d;
    c.horarioDescanso = { activo: !!h.activo, inicio: hhmm(h.inicio, '22:00'), fin: hhmm(h.fin, '07:00'), ocultarPersonajes: h.ocultarPersonajes !== false, silenciarAvisos: h.silenciarAvisos !== false };
    avisos.actualizarHorarioSilencio();
    aplicarDescansoProgramado(avisos.dentroDelHorario());
  }
  if ('apiKey' in cambios) datos.guardarApiKey(String(cambios.apiKey || '').trim());
  if ('claveOpenAI' in cambios) datos.guardarClaveOpenAI(String(cambios.claveOpenAI || '').trim());
  datos.guardar();
  aplicarEncima();
  aplicarInicioConWindows();
  if (c.tamano !== antes.tamano) aplicarTamano();
  if (c.atajo !== antes.atajo) registrarAtajo();
  if ('bienestar' in cambios) avisos.programarBienestar();
  enviarEstado();
  return true;
});

ipcMain.handle('probar-ia', async () => {
  const p = datos.config.personajes[0] || { id: '_prueba', nombre: 'Asistente', personalidad: '' };
  let texto = '';
  try {
    await ia.conversar({
      personaje: { ...p, id: '_prueba' }, texto: 'Saluda en una frase corta.',
      alTexto: (t) => { texto += t; }, alExpresion: () => {},
      ctx: { personajeId: null, capturar: async () => { throw new Error('no disponible'); }, avisarCambio: () => {} },
    });
    datos.borrarConversacion('_prueba');
    return { ok: true, texto };
  } catch (e) {
    datos.borrarConversacion('_prueba');
    return { ok: false, error: ia.mensajeDeError(e) };
  }
});

ipcMain.handle('memoria-agregar', (_e, d) => {
  const { texto, personajeId } = typeof d === 'string' ? { texto: d } : (d || {});
  datos.recordarDato(texto, personajeId && datos.buscarPersonaje(personajeId) ? personajeId : null);
  enviarEstado(); return true;
});
ipcMain.handle('memoria-borrar', (_e, id) => { datos.olvidarDato(id); enviarEstado(); return true; });
ipcMain.handle('nota-agregar', (_e, { texto, tipo }) => { datos.agregarNota(texto, tipo); enviarEstado(); return true; });
ipcMain.handle('nota-marcar', (_e, { id, hecho }) => { datos.marcarNota(id, hecho); enviarEstado(); return true; });
ipcMain.handle('nota-borrar', (_e, id) => { datos.borrarNota(id); enviarEstado(); return true; });
ipcMain.handle('recordatorio-cancelar', (_e, id) => { avisos.cancelarRecordatorio(id); enviarEstado(); return true; });
ipcMain.handle('aviso-marcar', (_e, { id, leido }) => { centroAvisos.marcarLeido(id, leido); enviarEstado(); return true; });
ipcMain.handle('aviso-posponer', (_e, { id, minutos }) => { centroAvisos.posponer(id, minutos); enviarEstado(); return true; });
ipcMain.handle('avisos-limpiar', () => { centroAvisos.limpiar(); enviarEstado(); return true; });

// ---------- Diagnóstico ----------

ipcMain.handle('diagnostico-listar', () => ({
  entradas: registro.listar().slice(0, 100),
  info: [
    `Asistente ${app.getVersion()}${app.isPackaged ? '' : ' (desarrollo)'}`,
    `Windows ${require('os').release()} · Electron ${process.versions.electron}`,
    `IA: ${config().proveedor} · personajes en pantalla: ${ventanas.size}`,
    `Ayudante nativo: ${ayudante.disponible() ? 'activo' : 'no disponible'}`,
  ].join('\n'),
}));
ipcMain.handle('diagnostico-abrir', () => { const r = registro.ruta(); if (r) shell.showItemInFolder(r); return true; });
ipcMain.handle('diagnostico-limpiar', () => { registro.limpiar(); return true; });

// ---------- Celular ----------

ipcMain.handle('celular-guardar', (_e, d) => {
  try { celular.guardar(d || {}); enviarEstadoAjustes(); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('celular-probar', async () => {
  try { await celular.enviar('🤖 Asistente', '¡Hola! Así te llegarán los avisos cuando no estés en la PC.'); return { ok: true }; }
  catch (err) { registro.anotar('error', 'celular', err.message); return { ok: false, error: err.message }; }
});
ipcMain.handle('celular-detectar-chat', async () => {
  try { const nombre = await celular.detectarChat(); enviarEstadoAjustes(); return { ok: true, nombre }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- Enfoque y escenas ----------

ipcMain.handle('enfoque-guardar', (_e, d) => {
  enfoque.guardar(d || {});
  enfoque.alPomodoro(avisos.estadoPomodoro());
  enviarEstadoAjustes(); return true;
});
ipcMain.handle('escenas-guardar', (_e, lista) => {
  try { escenas.guardar(lista); construirMenuBandeja(); enviarEstadoAjustes(); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('escena-activar', async (_e, nombre) => ({ ok: true, texto: await activarEscena(nombre) }));

async function activarEscena(nombre) {
  const texto = await escenas.activar(nombre, {
    iniciarPomodoro: () => avisos.iniciarPomodoro(),
    detenerPomodoro: () => avisos.detenerPomodoro(),
    noMolestar,
  });
  if (!texto.startsWith('No encontré')) entregarAviso({ tipo: 'escena', persistente: false, texto: texto.split('\n')[0] });
  enviarEstadoAjustes();
  return texto;
}

// ---------- Hábitos ----------

// Celebra cuando se cumple la meta del día o se llega a una racha especial.
function celebrarHabito(r) {
  const h = r.habito;
  if (r.hito) entregarAviso({ tipo: 'habito', persistente: false, celebrar: true, texto: `🔥 ¡${r.hito} días seguidos con "${h.nombre}"! Eres increíble.` });
  else if (r.cumplioHoy) entregarAviso({ tipo: 'habito', persistente: false, celebrar: true, texto: `${h.emoji} ¡Meta de hoy cumplida: ${h.nombre}! Racha: ${h.racha} día${h.racha === 1 ? '' : 's'}.` });
}
ipcMain.handle('habito-guardar', (_e, d) => {
  try { habitos.guardarHabito(d || {}); enviarEstadoAjustes(); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('habito-borrar', (_e, id) => { habitos.borrar(id); enviarEstadoAjustes(); return true; });
ipcMain.handle('habito-sumar', (_e, { id, cantidad }) => {
  try { const r = habitos.sumar(id, cantidad); celebrarHabito(r); enviarEstadoAjustes(); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- Conversaciones: buscar y exportar ----------

ipcMain.handle('conversaciones-buscar', (_e, q) => datos.buscarEnConversaciones(q));
ipcMain.handle('conversacion-exportar', async (_e, id) => {
  const texto = datos.exportarConversacion(id);
  if (!texto) return { ok: false, error: 'Ese personaje todavía no tiene conversación guardada.' };
  const nombre = (datos.buscarPersonaje(id)?.nombre || 'conversacion').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const r = await dialog.showSaveDialog(ventanaAjustes, {
    title: 'Guardar conversación',
    defaultPath: path.join(app.getPath('documents'), `Conversación con ${nombre}.md`),
    filters: [{ name: 'Texto (Markdown)', extensions: ['md'] }, { name: 'Texto', extensions: ['txt'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelado: true };
  await fs.promises.writeFile(r.filePath, texto, 'utf8');
  return { ok: true, ruta: r.filePath };
});

// ---------- Rutina: clima, resumen de la mañana, cumpleaños ----------

ipcMain.handle('clima-buscar', async (_e, nombre) => {
  try { return { ok: true, ciudades: await clima.buscarCiudad(nombre) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('clima-elegir', (_e, ciudad) => {
  try { clima.elegirCiudad(ciudad); clima.programar(); enviarEstadoAjustes(); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('clima-probar', async () => {
  try { return { ok: true, texto: await clima.resumenCorto() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rutina-guardar', (_e, r = {}) => {
  const c = config();
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (r.resumenManana) {
    c.resumenManana.activo = !!r.resumenManana.activo;
    if (hhmm.test(r.resumenManana.hora)) c.resumenManana.hora = r.resumenManana.hora;
  }
  if (typeof r.alertasClima === 'boolean') { c.clima.alertas = r.alertasClima; clima.programar(); }
  if (typeof r.cumpleanos === 'string') c.cumpleanos = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(r.cumpleanos) ? r.cumpleanos : '';
  if (typeof r.decoraciones === 'boolean') c.decoraciones = r.decoraciones;
  datos.guardar();
  enviarEstado();
  return true;
});
ipcMain.handle('rutina-personalizada-guardar', (_e, r = {}) => {
  const hora = String(r.hora || '');
  const nombre = String(r.nombre || '').trim().slice(0, 40);
  const accion = ['resumen', 'pomodoro', 'chat'].includes(r.accion) ? r.accion : '';
  if (!nombre || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hora) || !accion) return { ok: false };
  config().rutinasPersonalizadas ||= [];
  config().rutinasPersonalizadas.push({ id: require('crypto').randomUUID(), nombre, hora, accion, ultimoDia: '' });
  datos.guardar(); enviarEstadoAjustes(); return { ok: true };
});
ipcMain.handle('rutina-personalizada-borrar', (_e, id) => {
  config().rutinasPersonalizadas = (config().rutinasPersonalizadas || []).filter(r => r.id !== id);
  datos.guardar(); enviarEstadoAjustes(); return true;
});
ipcMain.handle('resumen-ahora', async () => { await resumenDiario(true); return true; });

const fechaClave = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const conLimite = (promesa, ms) => Promise.race([promesa, new Promise(r => setTimeout(() => r(null), ms))]);

// Resumen de la mañana: se arma en tu PC (sin usar la IA): eventos de hoy,
// pendientes, recordatorios, clima y correos sin leer. Los lunes incluye
// el resumen de la semana; en tu cumpleaños, una felicitación.
async function resumenDiario(manual = false) {
  const c = config();
  const ahora = new Date();
  const hora = ahora.getHours();
  const saludo = hora < 12 ? '☀️ ¡Buenos días' : hora < 19 ? '🌤️ ¡Buenas tardes' : '🌙 ¡Buenas noches';
  const nombre = String(c.nombreUsuario || '').trim();
  const partes = [`${saludo}${nombre ? ', ' + nombre : ''}!`];
  const esCumple = c.cumpleanos && c.cumpleanos === fechaClave().slice(5);
  if (esCumple) partes.push('🎂 ¡Feliz cumpleaños! Que tengas un día increíble. 🎉');

  const [eventos, tiempo, correos] = await Promise.all([
    conLimite(calendario.lineasDeHoy().catch(() => null), 10000),
    Number.isFinite(c.clima.lat) ? conLimite(clima.resumenCorto().catch(() => null), 10000) : null,
    c.correo.cuentas.length ? conLimite(correo.recientes({ horas: 16, soloNoLeidos: true }).catch(() => null), 12000) : null,
  ]);
  if (tiempo) partes.push(`🌡️ ${tiempo}`);
  if (eventos) partes.push(eventos.length ? `📅 Hoy tienes:\n${eventos.join('\n')}` : '📅 No tienes eventos hoy.');
  const finHoy = new Date(); finHoy.setHours(23, 59, 59, 999);
  const recordatoriosHoy = c.recordatorios.filter(r => r.cuando <= finHoy.getTime()).sort((a, b) => a.cuando - b.cuando);
  if (recordatoriosHoy.length) partes.push(`⏰ Recordatorios: ${recordatoriosHoy.slice(0, 4).map(r => `${new Date(r.cuando).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })} ${r.mensaje}`).join(' · ')}`);
  const pendientes = c.notas.filter(n => n.tipo === 'pendiente' && !n.hecho);
  if (pendientes.length) partes.push(`☑ ${pendientes.length} pendiente${pendientes.length > 1 ? 's' : ''}: ${pendientes.slice(0, 3).map(n => n.texto.slice(0, 40)).join(', ')}${pendientes.length > 3 ? '…' : ''}`);
  if (correos?.mensajes) {
    const n = correos.mensajes.length;
    if (n) partes.push(`📧 ${n} correo${n > 1 ? 's' : ''} sin leer${n ? ` (de ${[...new Set(correos.mensajes.map(m => m.de))].slice(0, 3).join(', ')})` : ''}.`);
  }
  // Los lunes (o si pasó una semana), resumen semanal.
  const hoy = fechaClave();
  const ultimo = c.resumenManana.ultimoSemanal ? new Date(c.resumenManana.ultimoSemanal + 'T12:00:00') : null;
  if (!manual && (ahora.getDay() === 1 || !ultimo || ahora - ultimo > 7 * 86400000) && c.resumenManana.ultimoSemanal !== hoy) {
    const semana = estadisticas.resumenSemanal();
    if (semana) partes.push(semana);
    c.resumenManana.ultimoSemanal = hoy;
    datos.guardar();
  }
  if (partes.length === 1) partes.push('Hoy no tienes nada agendado. ¡Que sea un gran día!');
  entregarAviso({ tipo: 'resumen', persistente: true, celebrar: !!esCumple, texto: partes.join('\n') });
}

function revisarRutinasPersonalizadas() {
  const ahora = new Date();
  const hoy = fechaClave(ahora);
  const hora = `${String(ahora.getHours()).padStart(2, '0')}:${String(ahora.getMinutes()).padStart(2, '0')}`;
  for (const r of config().rutinasPersonalizadas || []) {
    if (r.hora !== hora || r.ultimoDia === hoy) continue;
    r.ultimoDia = hoy;
    datos.guardar();
    if (r.accion === 'resumen') resumenDiario(true);
    else if (r.accion === 'pomodoro') {
      entregarAviso({ tipo: 'bienestar', persistente: false, texto: `⏱️ Rutina: ${r.nombre}. Empezó tu Pomodoro.` });
      avisos.iniciarPomodoro(config().pomodoro.trabajo, config().pomodoro.descanso);
    } else if (r.accion === 'chat') abrirChatPrincipal();
  }
}
const temporizadorRutinas = setInterval(revisarRutinasPersonalizadas, 15000);
temporizadorRutinas.unref?.();

// ---------- Respaldo y actualizaciones ----------

ipcMain.handle('respaldo-exportar', async () => {
  const r = await dialog.showSaveDialog(ventanaAjustes, {
    title: 'Guardar respaldo del asistente',
    defaultPath: path.join(app.getPath('documents'), `Respaldo asistente ${fechaClave()}.asistente`),
    filters: [{ name: 'Respaldo del asistente', extensions: ['asistente'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelado: true };
  try {
    estadisticas.guardarAhora();
    const res = await require('./respaldo').exportar(r.filePath);
    return { ok: true, ruta: r.filePath, ...res };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('respaldo-importar', async () => {
  const respaldo = require('./respaldo');
  const r = await dialog.showOpenDialog(ventanaAjustes, {
    title: 'Elegir respaldo del asistente', properties: ['openFile'],
    filters: [{ name: 'Respaldo del asistente', extensions: ['asistente', 'json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, cancelado: true };
  try {
    const d = await respaldo.leer(r.filePaths[0]);
    const conf = await dialog.showMessageBox(ventanaAjustes, {
      type: 'warning', buttons: ['Restaurar', 'Cancelar'], defaultId: 1, cancelId: 1,
      message: '¿Restaurar este respaldo?',
      detail: `Respaldo del ${new Date(d.fecha).toLocaleString('es-MX')} con ${d.config.personajes?.length || 0} personajes.\n\nSe reemplazarán los ajustes, la memoria, las notas, los recordatorios y los personajes actuales. Tus claves y cuentas conectadas en esta PC se conservan. El asistente se reiniciará.`,
    });
    if (conf.response !== 0) return { ok: false, cancelado: true };
    await respaldo.restaurar(d);
    setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('actualizacion-buscar', async () => { await actualizador.buscar(); enviarEstadoAjustes(); return actualizador.estado(); });
ipcMain.handle('actualizacion-instalar', () => { actualizador.instalarAhora(); return true; });

ipcMain.handle('calendario-google-conectar', async (_e, datosGoogle) => {
  try { const r = await calendario.conectarGoogle(datosGoogle || {}); if (r.url) shell.openExternal(r.url); enviarEstadoAjustes(); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('calendario-microsoft-conectar', async (_e, clientId) => {
  try { const r = await calendario.iniciarMicrosoft(clientId); shell.openExternal(r.url); enviarEstadoAjustes(); return { ok: true, codigo: r.codigo }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('calendario-cancelar', (_e, provider) => calendario.cancelar(provider));
ipcMain.handle('calendario-actualizar', async () => { try { const eventos = await calendario.actualizarEventos(); enviarEstadoAjustes(); return { ok: true, eventos }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('reunion-preparar', async () => {
  try {
    if (calendario.estadoPublico().google.conectado || calendario.estadoPublico().microsoft.conectado) await calendario.actualizarEventos();
    const ahora = Date.now();
    const reunion = calendario.estadoPublico().eventos
      .filter(e => e.inicio >= ahora && e.inicio <= ahora + 7 * 86400000)
      .sort((a, b) => a.inicio - b.inicio)[0];
    if (!reunion) return { ok: false, error: 'No encontré próximas reuniones en los calendarios conectados.' };
    const palabras = reunion.titulo.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [];
    const coincide = (texto) => palabras.some(p => String(texto || '').toLocaleLowerCase().includes(p));
    const notas = config().notas.filter(n => coincide(n.texto)).slice(0, 3);
    const correos = await correo.recientes({ horas: 72, soloNoLeidos: false }).catch(() => ({ mensajes: [] }));
    const mensajes = (correos.mensajes || []).filter(m => coincide(`${m.asunto} ${m.texto}`)).slice(0, 3);
    const fecha = new Date(reunion.inicio).toLocaleString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    const partes = [`📅 Preparación: ${reunion.titulo}`, `${fecha}${reunion.lugar ? ` · ${reunion.lugar}` : ''}`];
    if (notas.length) partes.push('📝 Notas relacionadas:\n' + notas.map(n => `• ${String(n.texto).slice(0, 140)}`).join('\n'));
    if (mensajes.length) partes.push('✉️ Correos relacionados de los últimos 3 días:\n' + mensajes.map(m => `• ${m.de}: ${m.asunto}`).join('\n'));
    if (!notas.length && !mensajes.length) partes.push('No encontré notas ni correos recientes relacionados.');
    entregarAviso({ tipo: 'resumen', persistente: true, texto: partes.join('\n') });
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('calendario-desconectar', async (_e, provider) => {
  const r = await dialog.showMessageBox(ventanaAjustes, { type: 'question', buttons: ['Desconectar', 'Cancelar'], defaultId: 1, cancelId: 1, message: '¿Desconectar este calendario?', detail: 'Se borrará del equipo el acceso guardado. Puedes conectarlo otra vez cuando quieras.' });
  if (r.response !== 0) return false;
  calendario.desconectar(provider); enviarEstadoAjustes(); return true;
});

ipcMain.handle('comando-ejecutar', async (_e, d = {}) => {
  try {
    let mensaje = '';
    switch (d.accion) {
      case 'chat': abrirChatPrincipal(); break;
      case 'visibilidad': alternarVisibles(); break;
      case 'tareas': abrirAjustes('notas'); break;
      case 'centro': abrirAjustes('avisos'); break;
      case 'correo': abrirAjustes('correo'); break;
      case 'calendario': abrirAjustes('calendario'); break;
      case 'pomodoro': mensaje = avisos.iniciarPomodoro(); break;
      case 'app': mensaje = await sistema.abrirAplicacion(d.texto); if (mensaje.startsWith('No encontré')) return { ok: false, error: mensaje }; break;
      case 'sitio': mensaje = sistema.abrirSitio(d.texto); break;
      case 'nota': datos.agregarNota(d.texto, 'nota'); enviarEstado(); mensaje = 'Nota guardada.'; break;
      case 'recordatorio': avisos.crearRecordatorio({ mensaje: d.texto, cuando: Number(d.cuando), repetir: d.repetir }); enviarEstado(); mensaje = 'Recordatorio programado.'; break;
      case 'zona': {
        // Abre el chat y adjunta una zona de la pantalla.
        abrirChatPrincipal();
        const [, v] = ventanaPrincipal();
        setTimeout(() => v?.webContents.send('reaccion', { tipo: 'capturar-zona' }), 600);
        break;
      }
      case 'escena': mensaje = (await activarEscena(d.texto)).split('\n')[0]; if (mensaje.startsWith('No encontré')) return { ok: false, error: mensaje }; break;
      case 'siguiente': case 'anterior': { const r = navegarPersonaje(d.accion === 'siguiente' ? 1 : -1); if (!r.ok) return { ok: false, error: r.error }; mensaje = 'Ahora: ' + r.nombre; break; }
      case 'monitor': mostrarMonitor(!config().monitor.visible); mensaje = config().monitor.visible ? 'Panel de rendimiento visible.' : 'Panel de rendimiento oculto.'; break;
      case 'juegos': { abrirChatPrincipal(); const [, v] = ventanaPrincipal(); setTimeout(() => v?.webContents.send('juegos'), 600); break; }
      case 'resumen': await resumenDiario(true); break;
      case 'descargas': mensaje = await require('./archivos').ordenarDescargas(ventanaComandos); break;
      default: return { ok: false, error: 'No reconozco esa acción.' };
    }
    return { ok: true, mensaje };
  } catch (e) { return { ok: false, error: e.message || 'No se pudo completar la acción.' }; }
});
ipcMain.handle('conversaciones-borrar', async () => {
  const r = await dialog.showMessageBox(ventanaAjustes, {
    type: 'question', buttons: ['Borrar', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: '¿Borrar todas las conversaciones guardadas?', detail: 'La memoria (datos que recuerda de ti), las notas y los recordatorios no se borran.',
  });
  if (r.response !== 0) return false;
  datos.borrarTodasLasConversaciones();
  for (const v of ventanas.values()) v.webContents.send('chat-borrado');
  return true;
});
ipcMain.handle('platica-ahora', () => platicar());
ipcMain.handle('openai-modelos', async () => {
  try { return { ok: true, modelos: await ia.modelosOpenAI() }; }
  catch (e) { return { ok: false, error: ia.mensajeDeError(e) }; }
});

ipcMain.handle('chatgpt-conectar', async () => {
  try { return await chatgptAuth.conectar(); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('chatgpt-cancelar', () => { chatgptAuth.cancelar(); return true; });
ipcMain.handle('chatgpt-desconectar', () => chatgptAuth.desconectar());
ipcMain.handle('chatgpt-modelos', async () => {
  try { return { ok: true, modelos: await ia.modelosChatGPT() }; }
  catch (e) { return { ok: false, error: e.message }; }
});

// ---------- Correo ----------

// Avisa de correos nuevos: uno por uno (máximo 3) o agrupados si son muchos.
async function avisarCorreos(cuenta, mensajes) {
  const servicio = cuenta.tipo === 'gmail' ? 'Gmail' : 'Hotmail';
  const silenciados = (config().correo.remitentesSilenciados || []).map(s => s.toLocaleLowerCase());
  mensajes = mensajes.filter(m => !require('./filtros').estaSilenciado(m, silenciados));
  if (!mensajes.length) return;
  if (mensajes.length > 3) {
    const remitentes = [...new Set(mensajes.map(m => m.de))].slice(0, 3).join(', ');
    entregarAviso({ tipo: 'correo', persistente: false, texto: `📧 ${mensajes.length} correos nuevos en ${servicio}, de ${remitentes}…` });
    return;
  }
  for (const m of mensajes) {
    let extra = null;
    if (config().correo.resumenIA) {
      try { extra = await ia.resumirCorreo(m); } catch (e) { console.warn('Resumen de correo:', e.message); }
    }
    const texto = `📧 ${extra?.urgente ? '⚠️ ' : ''}${m.de}: ${m.asunto}` + (extra?.resumen ? `\n${extra.resumen}` : '');
    entregarAviso({ tipo: 'correo', persistente: !!extra?.urgente, urgente: !!extra?.urgente, texto });
  }
}

const enviarEstadoAjustes = () => ventanaAjustes?.webContents.send('estado', estadoAjustes());

ipcMain.handle('correo-agregar-gmail', async (_e, { direccion, clave }) => {
  try { await correo.agregarGmail(direccion, clave); return { ok: true }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('correo-iniciar-outlook', async (_e, clientId) => {
  try {
    const r = await correo.iniciarSesionOutlook(clientId);
    shell.openExternal(r.url);
    return { ok: true, ...r };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('correo-cancelar-outlook', () => { correo.cancelarLoginOutlook(); return true; });
ipcMain.handle('correo-quitar', async (_e, id) => {
  const c = config().correo.cuentas.find(x => x.id === id);
  if (!c) return false;
  const r = await dialog.showMessageBox(ventanaAjustes, {
    type: 'question', buttons: ['Quitar', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: `¿Dejar de revisar ${c.direccion}?`,
    detail: 'El asistente borra su acceso guardado. Para revocarlo también del lado del servicio: en Gmail, borra la contraseña de aplicación; en Microsoft, quita la app en account.live.com/consent/Manage.',
  });
  if (r.response !== 0) return false;
  await correo.quitarCuenta(id);
  return true;
});
ipcMain.handle('correo-opciones', (_e, { soloImportantes, resumenIA, remitentesSilenciados }) => {
  if (typeof soloImportantes === 'boolean') config().correo.soloImportantes = soloImportantes;
  if (typeof resumenIA === 'boolean') config().correo.resumenIA = resumenIA;
  if (Array.isArray(remitentesSilenciados)) config().correo.remitentesSilenciados = [...new Set(remitentesSilenciados.map(s => String(s).trim().toLocaleLowerCase()).filter(s => s && s.length <= 160))].slice(0, 100);
  datos.guardar();
  enviarEstadoAjustes();
  return true;
});

// ---------- Modo de prueba: guarda capturas y sale ----------

async function capturasDePrueba(dir) {
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  const guardar = async (win, nombre) => fs.writeFileSync(path.join(dir, nombre), (await win.webContents.capturePage()).toPNG());
  const log = [];
  await esperar(3000);
  if (process.env.ASISTENTE_PRUEBA_RATON) {
    // Sin el gancho global: el cursor sobre la figura hace que la ventana
    // reciba el ratón, y sobre lo transparente lo vuelva a ignorar.
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const [id, v] = [...ventanas][0];
    const cambios = [];
    ipcMain.on('ignorar-mouse', (e, ignorar) => { if (e.sender === v.webContents) cambios.push(ignorar); });
    const b = v.getBounds();
    const { anchoPersonaje } = medidas(id);
    await esperar(1500);
    // Centro de la figura (columna del personaje, a media altura): debe recibir el ratón.
    v.webContents.send('cursor', { dx: 0, dy: 0, lx: Math.round(b.width - anchoPersonaje / 2), ly: Math.round(b.height * 0.55) });
    await esperar(400);
    anotar('sobre la figura -> ignorar', cambios.at(-1));
    // Esquina superior izquierda (transparente): sin mousemove no cambia, pero
    // al salir de la ventana el renderer vuelve a ignorar.
    v.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
    await esperar(400);
    anotar('sobre lo transparente -> ignorar', cambios.at(-1));
    anotar('cambios', cambios);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_AJUSTES) {
    // Rendimiento de Ajustes con muchos personajes (usar con ASISTENTE_PERFIL).
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const js = (code) => ventanaAjustes.webContents.executeJavaScript(code);
    const medir = () => js(`({ fichas: document.querySelectorAll('.ficha').length, videos: document.querySelectorAll('video').length, imagenes: document.querySelectorAll('#lista-personajes img').length, heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576) })`);
    const t0 = Date.now();
    abrirAjustes('personajes');
    while (!ventanaAjustes || !(await js("document.querySelectorAll('.ficha').length").catch(() => 0))) await esperar(50);
    anotar('personajes', config().personajes.length);
    anotar('ms hasta ver la lista', Date.now() - t0);
    await esperar(2000);
    anotar('al abrir', await medir());
    await guardar(ventanaAjustes, 'ajustes-arriba.png');
    let t = Date.now(); await js("document.querySelectorAll('.ficha')[5].click()"); anotar('ms al seleccionar una ficha', Date.now() - t);
    t = Date.now(); enviarEstado(); await esperar(0); anotar('ms enviarEstado (main)', Date.now() - t);
    t = Date.now(); await js("new Promise(r => { const l = document.querySelector('#lista-personajes'); const f = l.querySelectorAll('.ficha'); f[Math.floor(f.length/2)].scrollIntoView(); requestAnimationFrame(() => requestAnimationFrame(r)); })"); anotar('ms al saltar a la mitad', Date.now() - t);
    await esperar(1500);
    anotar('en la mitad', await medir());
    await js("document.querySelectorAll('.ficha')[document.querySelectorAll('.ficha').length-1].scrollIntoView()");
    await esperar(1500);
    anotar('al final', await medir());
    await guardar(ventanaAjustes, 'ajustes-final.png');
    const errores = registro.listar().filter(e => /WebMediaPlayer/.test(e.texto)).length;
    anotar('avisos de demasiados videos', errores);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_NAVEGAR) {
    // Siguiente / anterior y botones sobre el personaje (se restaura al final).
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const antes = { enPantalla: [...config().enPantalla], posiciones: structuredClone(config().posiciones), permitirRepetidos: config().permitirRepetidos, marcas: config().personajes.map(p => ({ id: p.id, enRotacion: p.enRotacion })) };
    try {
      const actual = () => config().enPantalla[0];
      const pies = () => { const id = actual(), b = ventanas.get(id)?.getBounds(); return b ? { izquierdaPersonaje: b.x + b.width - medidas(id).anchoPersonaje, centro: Math.round(b.x + b.width - medidas(id).anchoPersonaje / 2), suelo: b.y + b.height } : null; };
      const a = actual(), piesA = pies();
      const r1 = navegarPersonaje(1); await esperar(1200); const b = actual();
      const r2 = navegarPersonaje(1); await esperar(1200); const c2 = actual();
      const r3 = navegarPersonaje(-1); await esperar(1200);
      anotar('siguiente, siguiente, anterior', { cambioA: r1.ok && b !== a, cambioB: r2.ok && c2 !== b, volvioAB: r3.ok && actual() === b, piesAntes: piesA, piesDespues: pies(), esVideo: [a, b].map(id => datos.esVideo(datos.buscarPersonaje(id)?.archivo)) });
      const r4 = navegarPersonaje(-1); await esperar(1200);
      anotar('anterior otra vez (vuelve al primero)', r4.ok && actual() === a);
      const r5 = navegarPersonaje(-1);
      anotar('anterior sin historial', r5);
      const r6 = navegarPersonaje(1); await esperar(1200);
      anotar('siguiente repite el historial', r6.ok && actual() === b);
      // Botones sobre el personaje.
      const v = ventanas.get(actual());
      await v.webContents.executeJavaScript('mostrarNavegacion()');
      await esperar(400);
      anotar('botones visibles', await v.webContents.executeJavaScript('!navegar.hidden'));
      await guardar(v, 'n1-botones.png');
      const antesClic = actual();
      await v.webContents.executeJavaScript(`document.querySelector('#nav-siguiente').click()`);
      await esperar(1500);
      anotar('clic en ⏭ cambió', actual() !== antesClic);
      anotar('menú de la bandeja: anterior habilitado', (historiales.get(0)?.pos || 0) > 0);
      // Repetidos: con la opción activa y solo 2 personajes en el sorteo, en
      // pantalla (3 lugares) tienen que aparecer copias, cada una en su ventana.
      config().permitirRepetidos = true;
      const ps = config().personajes;
      const sorteo = [ps[0].id, ps[1].id];
      ps.forEach(p => { p.enRotacion = sorteo.includes(p.id); });
      config().enPantalla = [ps[2].id, ps[3].id, ps[4].id];
      sincronizarVentanas(); await esperar(1500);
      let huboRepetidos = false, ventanasOk = true;
      for (let i = 0; i < 4; i++) {
        rotarPersonajes(true); await esperar(1300);
        const pids = pidsEnPantalla();
        if (new Set(pids).size < pids.length) huboRepetidos = true;
        if (ventanas.size !== config().enPantalla.length || new Set(config().enPantalla).size !== config().enPantalla.length) ventanasOk = false;
        if (!pids.every(x => sorteo.includes(x))) ventanasOk = false;
      }
      anotar('repetidos en pantalla', { huboRepetidos, cadaCopiaConSuVentana: ventanasOk, enPantalla: config().enPantalla, estadoParaAjustes: estadoPublico(config().enPantalla[0]).enPantalla });
      const copia = config().enPantalla.find(x => x.includes('~'));
      if (copia) anotar('la copia muestra al personaje correcto', await ventanas.get(copia).webContents.executeJavaScript('estado.personaje.id') === pid(copia));
      // Eliminar un personaje que está dos veces en pantalla quita las dos copias.
      const t = datos.agregarPersonaje(path.join(__dirname, 'icono.png'), 'Prueba copias');
      config().enPantalla = [t.id, t.id + '~copia', config().enPantalla[0]];
      sincronizarVentanas(); await esperar(1500);
      const ventanasAntes = ventanas.size;
      await eliminarPersonajes([t.id], { sinConfirmar: true }); await esperar(1200);
      anotar('eliminar con 2 copias', { ventanasAntes, ventanasDespues: ventanas.size, quedanCopias: config().enPantalla.some(x => pid(x) === t.id) });
    } catch (e) { anotar('ERROR', e.stack || e.message); }
    finally {
      config().permitirRepetidos = antes.permitirRepetidos;
      for (const mk of antes.marcas) { const p = datos.buscarPersonaje(mk.id); if (!p) continue; if (mk.enRotacion === undefined) delete p.enRotacion; else p.enRotacion = mk.enRotacion; }
      Object.assign(config(), { enPantalla: antes.enPantalla, posiciones: antes.posiciones });
      datos.guardar(true);
    }
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_MONITOR) {
    // Panel de rendimiento con temperaturas (se deja como estaba al terminar).
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const antes = config().monitor.visible;
    try {
      mostrarMonitor(true);
      await esperar(8000);
      anotar('medidas', await ayudante.medidaActual());
      anotar('ventana del panel', ventanaMonitor.getBounds());
      anotar('casillas', await ventanaMonitor.webContents.executeJavaScript(`[...document.querySelectorAll('.medida')].map(c => c.querySelector('.nombre').textContent + ': ' + c.querySelector('.valor').textContent).join(' | ')`));
      await guardar(ventanaMonitor, 'm1-panel.png');
      anotar('respuesta para la IA', await require('./herramientas').ejecutar('estado_de_la_pc', { panel: 'sin_cambio' }, { avisarCambio: () => {} }));
    } catch (e) { anotar('ERROR', e.stack || e.message); }
    finally { mostrarMonitor(antes); }
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_ELIMINAR) {
    // Crea 3 personajes temporales, los selecciona en Ajustes y los elimina juntos.
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const totalAntes = config().personajes.length;
    const idsAntes = config().personajes.map(p => p.id);
    const temporales = [1, 2, 3].map(i => datos.agregarPersonaje(path.join(__dirname, 'icono.png'), 'Prueba borrar ' + i));
    try {
      enviarEstado();
      const rutas = temporales.map(p => path.join(datos.DIR_PERSONAJES, p.archivo));
      anotar('creados', { personajes: config().personajes.length, archivosExisten: rutas.every(r => fs.existsSync(r)) });
      abrirAjustes('personajes');
      await esperar(2500);
      const aj = (c) => ventanaAjustes.webContents.executeJavaScript(c);
      await aj(`document.querySelector('#btn-seleccionar').click()`);
      await esperar(400);
      // Marca los 3 temporales tocando sus fichas (como lo haría una persona).
      await aj(`(() => { const ids = ${JSON.stringify(temporales.map(p => p.id))}; const fichas = [...document.querySelectorAll('#lista-personajes .ficha')]; estado.personajes.forEach((p, i) => { if (ids.includes(p.id)) fichas[i].click(); }); fichas.at(-1).scrollIntoView(); })()`);
      await esperar(500);
      anotar('barra', await aj(`({ visible: !document.querySelector('#barra-seleccion').hidden, texto: document.querySelector('#sel-cuenta').textContent, boton: document.querySelector('#sel-eliminar').textContent, agregarOculto: document.querySelector('#btn-agregar').hidden, marcadas: document.querySelectorAll('.ficha.marcada').length })`));
      await guardar(ventanaAjustes, 'e1-seleccion.png');
      const elegidos = await aj('[...marcados]');
      const r = await eliminarPersonajes(elegidos, { sinConfirmar: true });
      await esperar(800);
      anotar('resultado', r);
      anotar('archivos fuera de la carpeta (en la Papelera)', rutas.every(r2 => !fs.existsSync(r2)));
      anotar('tus personajes intactos', { antes: totalAntes, despues: config().personajes.length, mismos: idsAntes.every(id => datos.buscarPersonaje(id)) });
    } catch (e) {
      anotar('ERROR', e.stack || e.message);
      for (const p of temporales) if (datos.buscarPersonaje(p.id)) datos.eliminarPersonaje(p.id);
    }
    datos.guardar(true);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_ROTACION) {
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const antes = {
      enPantalla: [...config().enPantalla], posiciones: structuredClone(config().posiciones), rotacion: { ...config().rotacion },
      marcas: config().personajes.map(p => ({ id: p.id, favorito: p.favorito, enRotacion: p.enRotacion })),
    };
    try {
      const ps = config().personajes;
      // 1) Sorteo: 2 favoritos, 2 excluidos, el resto normal.
      const fuera = ps.filter(p => !config().enPantalla.includes(p.id));
      fuera.forEach(p => { delete p.favorito; delete p.enRotacion; });
      fuera[0].favorito = true; fuera[1].favorito = true;
      fuera[2].enRotacion = false; fuera[3].enRotacion = false;
      const cands = candidatosRotacion();
      anotar('candidatos (sin los 2 excluidos)', cands.length + ' de ' + fuera.length);
      anotar('excluidos fuera del sorteo', !cands.includes(fuera[2].id) && !cands.includes(fuera[3].id));
      const cuenta = new Map();
      for (let i = 0; i < 30000; i++) { const id = cands[sortear(cands)]; cuenta.set(id, (cuenta.get(id) || 0) + 1); }
      const fav = ((cuenta.get(fuera[0].id) || 0) + (cuenta.get(fuera[1].id) || 0)) / 2;
      const normales = cands.filter(id => id !== fuera[0].id && id !== fuera[1].id);
      const normal = normales.reduce((a, id) => a + (cuenta.get(id) || 0), 0) / normales.length;
      anotar('favorito vs normal (veces más)', Math.round(fav / normal * 100) / 100);
      // 2) Al terminar el video (con el video real en pantalla).
      const idAntes = config().enPantalla[0];
      anotar('en pantalla es video', datos.esVideo(datos.buscarPersonaje(idAntes)?.archivo));
      fijarRotacion({ activo: true, modo: 'video' });
      const v = ventanas.get(idAntes);
      const dur = await v.webContents.executeJavaScript('video.duration');
      await v.webContents.executeJavaScript('video.currentTime = Math.max(0, video.duration - 4)'); // cerca del final
      const t0 = Date.now();
      let cambio = false;
      while (Date.now() - t0 < 15000) { await esperar(500); if (config().enPantalla[0] !== idAntes) { cambio = true; break; } }
      anotar('al terminar el video cambió', { cambio, duracionVideo: Math.round(dur), segundos: Math.round((Date.now() - t0) / 100) / 10, nuevoNoExcluido: !(config().enPantalla[0] === fuera[2].id || config().enPantalla[0] === fuera[3].id) });
      anotar('menú de la bandeja', config().rotacion);
      // 3) Ajustes con el botón flotante (bajando la página).
      abrirAjustes('personajes');
      await esperar(2500);
      await ventanaAjustes.webContents.executeJavaScript('document.querySelector("main").scrollTop = 400');
      await esperar(600);
      await guardar(ventanaAjustes, 'p1-personajes.png');
      anotar('botón flotante visible', await ventanaAjustes.webContents.executeJavaScript(`(() => { const b = document.querySelector('#btn-agregar'); const r = b.getBoundingClientRect(); return { dentroDeLaVentana: r.bottom <= innerHeight && r.top >= 0, posicion: getComputedStyle(b).position }; })()`));
      anotar('opciones de cambio', await ventanaAjustes.webContents.executeJavaScript(`[...document.querySelectorAll('#rotacion-p option')].map(o => o.value).join(',') + ' | elegido: ' + document.querySelector('#rotacion-p').value + ' | estrellas: ' + document.querySelectorAll('.ficha .estrella').length + ' | casillas: ' + document.querySelectorAll('.ficha .en-rotacion input').length`));
    } catch (e) { anotar('ERROR', e.stack || e.message); }
    finally {
      for (const mk of antes.marcas) {
        const p = datos.buscarPersonaje(mk.id); if (!p) continue;
        if (mk.favorito === undefined) delete p.favorito; else p.favorito = mk.favorito;
        if (mk.enRotacion === undefined) delete p.enRotacion; else p.enRotacion = mk.enRotacion;
      }
      Object.assign(config(), { enPantalla: antes.enPantalla, posiciones: antes.posiciones, rotacion: antes.rotacion });
      datos.guardar(true);
    }
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join(String.fromCharCode(10)));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_VIDEO) {
    // Agrega un video WebM como personaje temporal, lo revisa y lo borra.
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    const enPantallaAntes = [...config().enPantalla];
    const p = datos.agregarPersonaje(process.env.ASISTENTE_PRUEBA_VIDEO, 'Prueba video');
    try {
      config().enPantalla = [p.id];
      sincronizarVentanas(); enviarEstado();
      await esperar(3500);
      const v = ventanas.get(p.id);
      const js = (c) => v.webContents.executeJavaScript(c);
      anotar('archivo guardado', p.archivo);
      anotar('estado video', await js(`({ modoVideo, pausado: video.paused, ancho: video.videoWidth, alto: video.videoHeight, claseBody: document.body.className, lienzoOculto: getComputedStyle(lienzo).display, animadorPausado: !!animador?.pausado, pixelesSilueta: mascara ? mascara.datos.reduce((a, b) => a + b, 0) : 0 })`));
      anotar('clic en el centro', await js(`(() => { const r = rectFigura(); return sobreFigura(r.left + r.width / 2, r.top + r.height * 0.7); })()`));
      anotar('clic en la esquina', await js(`(() => { const r = rectFigura(); return sobreFigura(r.left + 2, r.top + 2); })()`));
      await guardar(v, 'v1-video.png');
      await js('voltearHacia(-1)'); await esperar(700);
      anotar('volteado', await js(`({ videoVolteado, escala: video.style.getPropertyValue('--escala-video') })`));
      await guardar(v, 'v2-volteado.png');
      await js('voltearHacia(1)');
      await js('dormir()'); await esperar(500);
      anotar('dormido: video en pausa', await js('video.paused'));
      await js('despertar(false)'); await esperar(800);
      anotar('despierto: video reproduciendo', await js('!video.paused'));
      // Consumo del proceso de la ventana con el video reproduciéndose.
      const pid = v.webContents.getOSProcessId();
      const cpu = () => app.getAppMetrics().find(m => m.pid === pid)?.cpu.percentCPUUsage ?? -1;
      const total = () => app.getAppMetrics().reduce((t, m) => t + m.cpu.percentCPUUsage, 0);
      cpu(); total(); await esperar(8000);
      anotar('CPU de la ventana (%)', Math.round(cpu() * 10) / 10);
      anotar('CPU de todo el asistente (%)', Math.round(total() * 10) / 10);
      anotar('recorte y tamaño', await js(`({ recorte: recorteVideo && Object.fromEntries(Object.entries(recorteVideo).map(([k, x]) => [k, Math.round(x * 100) / 100])), marco: [marcoVideo.offsetWidth, marcoVideo.offsetHeight], ventana: [innerWidth, innerHeight], video: [video.videoWidth, video.videoHeight] })`));
      await guardar(v, 'v4-recortado.png');
      abrirAjustes('personajes');
      await esperar(2500);
      await ventanaAjustes.webContents.executeJavaScript(`(() => { seleccionado = ${JSON.stringify(p.id)}; document.querySelector('#editor').dataset.id = ''; pintarPersonajes(); })()`);
      await esperar(2000);
      anotar('info en Ajustes', await ventanaAjustes.webContents.executeJavaScript(`document.querySelector('#editor-info-video').textContent + ' | aviso sin alfa visible: ' + !document.querySelector('#editor-aviso-video').hidden`));
      for (let i = 0; i < 4; i++) { try { await guardar(ventanaAjustes, 'v3-ajustes.png'); break; } catch { ventanaAjustes.focus(); await esperar(800); } }
    } catch (e) { anotar('ERROR', e.stack || e.message); }
    finally {
      datos.eliminarPersonaje(p.id);
      config().enPantalla = enPantallaAntes;
      datos.guardar(true);
    }
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_12) {
    const [id, v] = ventanaPrincipal();
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    // 1) Colores de avisos en el globo
    for (const [tipo, texto] of [['recordatorio', '⏰ Llamar al doctor'], ['correo', '📧 Michelle: Junta del jueves'], ['bienestar', '💧 ¿Un vaso de agua?'], ['calendario', '📅 Reunión en 10 min']]) {
      v.webContents.send('aviso', { tipo, texto, persistente: false, personajeId: id });
      await esperar(1200);
      await guardar(v, 'c-' + tipo + '.png');
      await v.webContents.executeJavaScript('document.querySelector("#globo").hidden = true');
    }
    // 2) Avisos de colores dentro del chat
    v.webContents.send('abrir-chat');
    await esperar(1500);
    for (const [tipo, texto] of [['recordatorio', '⏰ Sacar la ropa'], ['pomodoro', '🍅 ¡Buen trabajo!'], ['clima', '🌧️ Lloverá a las 17:00'], ['habito', '💧 ¡Meta de hoy cumplida!'], ['escena', '💼 Escena Modo trabajo activada']]) {
      v.webContents.send('aviso', { tipo, texto, persistente: false, personajeId: id });
      await esperar(500);
    }
    await esperar(800);
    await guardar(v, 'c-chat.png');
    v.webContents.executeJavaScript('document.querySelector("#btn-cerrar").click()');
    await esperar(800);
    // 3) Diagnóstico
    registro.anotar('aviso', 'prueba', 'Aviso de prueba con sk-ant-abcdefghijklmnop12345');
    anotar('diagnostico entradas', registro.listar().length);
    anotar('registro existe', fs.existsSync(registro.ruta()));
    anotar('clave oculta', !registro.listar()[0].texto.includes('abcdefghijklmnop12345'));
    // 4) Hábitos (se crea uno de prueba y se borra al final)
    habitos.guardarHabito({ nombre: 'Prueba automática', emoji: '🧪', meta: 1 });
    const hid = config().habitos.find(h => h.nombre === 'Prueba automática').id;
    const rh = habitos.sumar(hid, 1); celebrarHabito(rh);
    anotar('habito', { cumplioHoy: rh.cumplioHoy, racha: rh.habito.racha });
    await esperar(1500);
    await guardar(v, 'c-habito.png');
    // 5) Modo enfoque con una ventana simulada
    enfoque.alPomodoro({ fase: 'trabajo' });
    enfoque.alVentana({ titulo: 'Gatitos - YouTube - Google Chrome', programa: 'chrome' });
    await esperar(1500);
    await guardar(v, 'c-enfoque.png');
    enfoque.alPomodoro(null);
    // 6) Escena (Modo descanso: no abre apps)
    anotar('escena', (await activarEscena('descanso')).split('\n')[0]);
    anotar('escena inexistente', (await activarEscena('volar')).slice(0, 40));
    // 7) Buscar en conversaciones
    anotar('buscar conversaciones', datos.buscarEnConversaciones('hola').length + ' resultados');
    // 8) Subirse a una ventana de prueba y seguirla
    pruebaVentanaPropia = true;
    const tamanoAntes = config().tamano;
    config().tamano = 'mediano'; aplicarTamano();
    const area = screen.getPrimaryDisplay().workArea;
    const w = new BrowserWindow({ width: 900, height: 300, x: area.x + 200, y: area.y + area.height - 360, title: 'Ventana de prueba', backgroundColor: '#dfe7ff' });
    w.loadURL('data:text/html,<h1 style="font-family:sans-serif">Ventana de prueba</h1>');
    await esperar(1500);
    app.focus({ steal: true }); w.setAlwaysOnTop(true); w.focus(); w.setAlwaysOnTop(false);
    ayudante.foco('prueba', true);
    await esperar(2500);
    const objetivo = ventanaParaSubirse(id);
    anotar('ventana para subirse', objetivo ? 'sí' : 'no (' + JSON.stringify(ayudante.ventanaActiva()) + ')');
    if (objetivo) {
      const b = v.getBounds();
      asiento = { id, hwnd: objetivo.hwnd, rect: objetivo.rect, offset: 300 };
      colocarSobre(id, objetivo.rect);
      ayudante.seguir(objetivo.hwnd);
      await esperar(800);
      const pies = () => { const vb = v.getBounds(); return vb.y + vb.height; };
      anotar('pies sobre la ventana', { pies: pies(), bordeVentana: w.getBounds().y });
      await guardar(v, 'c-sobre-ventana.png');
      w.setPosition(area.x + 120, area.y + area.height - 330);
      await esperar(1200);
      anotar('la siguió al moverla', { pies: pies(), bordeVentana: w.getBounds().y, x: v.getBounds().x });
      w.close();
      await esperar(1500);
      anotar('al cerrarla bajó', { pies: pies(), suelo: area.y + area.height, sentada: !!asiento });
      void b;
    }
    ayudante.foco('prueba', false);
    pruebaVentanaPropia = false;
    config().tamano = tamanoAntes; aplicarTamano(); datos.guardar(true);
    anotar('monitores', screen.getAllDisplays().length);
    // 9) Explicar selección (usa la IA elegida)
    textoExplicacion = 'The quick brown fox jumps over the lazy dog.';
    abrirVentanaExplicacion();
    await esperar(9000);
    if (ventanaExplicacion) await guardar(ventanaExplicacion, 'c-explicacion.png');
    ventanaExplicacion?.close();
    // 10) Pantallas de Ajustes nuevas
    abrirAjustes('habitos');
    await esperar(2500);
    for (const s of ['habitos', 'celular', 'enfoque', 'diagnostico', 'memoria', 'avisos']) {
      ventanaAjustes.webContents.send('ir-a', s);
      await esperar(900);
      await guardar(ventanaAjustes, 'a-' + s + '.png');
    }
    habitos.borrar(hid);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_PLATICA) {
    // Igual que el botón de Ajustes: genera la plática y captura a los dos personajes.
    const r = await platicar();
    log.push('platicar = ' + JSON.stringify(r));
    await esperar(1800);
    let i = 0;
    for (let paso = 0; paso < 3; paso++) {
      for (const v of ventanas.values()) await guardar(v, `platica-${paso}-${i++}.png`);
      await esperar(3000);
    }
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_NUEVO) {
    // Funciones de la versión 1.1, sin cambiar el volumen, archivos ni ajustes.
    const [id, v] = ventanaPrincipal();
    const anotar = (k, val) => log.push(k + ' = ' + (typeof val === 'string' ? val : JSON.stringify(val)));
    anotar('ventanas', ventanas.size);
    anotar('pantallaCompleta', ayudante.pantallaCompleta());
    anotar('decoracion', await v.webContents.executeJavaScript('document.querySelector("#decoracion").textContent'));
    v.webContents.send('reaccion', { tipo: 'celebrar', texto: '¡Bien hecho! 🎉' });
    await esperar(500);
    await guardar(v, 'n1-celebrar.png');
    await esperar(3500);
    await resumenDiario(true);
    await esperar(5000); // camina hacia el centro antes de mostrar el aviso
    await guardar(v, 'n2-resumen.png');
    await v.webContents.executeJavaScript('document.querySelector("#globo-ok").click()');
    await esperar(800);
    // Simula un aviso de Pomodoro (con botón de juegos) sin iniciar uno real.
    entregarAviso({ tipo: 'pomodoro', persistente: true, celebrar: true, accion: { texto: '🎲 Jugar algo', tipo: 'juegos' }, texto: '🍅 ¡Buen trabajo! Toca descansar 5 minutos.', personajeId: id });
    await esperar(4500);
    await guardar(v, 'n3-pomodoro.png');
    await v.webContents.executeJavaScript('document.querySelector("#globo-accion").click()');
    await esperar(1500);
    await v.webContents.executeJavaScript('[...document.querySelectorAll(".juego-opciones button")].find(b => b.textContent.includes("Trivia") && !b.textContent.includes("IA")).click()');
    await esperar(400);
    await v.webContents.executeJavaScript('document.querySelector(".msg.juego:last-child .juego-opciones button").click()');
    await esperar(600);
    await guardar(v, 'n4-juego.png');
    // Archivos: se preparan como si se hubieran soltado (no se envían a la IA).
    const tmp = path.join(dir, 'prueba.txt');
    fs.writeFileSync(tmp, 'Hola, este es un archivo de prueba.');
    for (const f of [tmp, path.join(__dirname, 'icono.png')]) {
      try { const a = await sistema.prepararArchivo(f); anotar('archivo ' + path.basename(f), { tipo: a.tipo, bloque: a.bloque.type }); } catch (e) { anotar('archivo ERROR', e.message); }
    }
    try { await sistema.prepararArchivo(path.join(__dirname, 'main.exe')); } catch (e) { anotar('archivo no válido', e.message); }
    // Panel de rendimiento (se deja como estaba al terminar).
    const monitorAntes = config().monitor.visible;
    mostrarMonitor(true);
    await esperar(7000);
    await guardar(ventanaMonitor, 'n0-monitor.png');
    anotar('monitor medidas', await ayudante.medidaActual());
    mostrarMonitor(monitorAntes);
    // Captura y recorte de una zona fija (sin ventana de selección).
    const img = await sistema.capturarCompleta(screen.getDisplayMatching(v.getBounds()), [...ventanas.values()]);
    const zona = sistema.recortar(img, { x: 0.25, y: 0.25, w: 0.5, h: 0.4 });
    anotar('zona', { ancho: zona.ancho, alto: zona.alto, kb: Math.round(zona.base64.length * 0.75 / 1024) });
    // Herramientas nuevas (solo lectura).
    const herr = require('./herramientas');
    const ctx = { personajeId: id, ventana: v, avisarCambio: () => {}, capturar: async () => ({ base64: '' }) };
    anotar('buscar_archivos', (await herr.ejecutar('buscar_archivos', { texto: 'LEEME', carpeta: null }, ctx)).split('\n').length - 1 + ' resultados');
    anotar('revisar_calendario', (await herr.ejecutar('revisar_calendario', { dias: 1 }, ctx)).slice(0, 120));
    anotar('consultar_clima', (await herr.ejecutar('consultar_clima', { dias: 1 }, ctx).catch(e => 'ERROR ' + e.message)).slice(0, 120));
    anotar('ver_estadisticas', (await herr.ejecutar('ver_estadisticas', { dias: 3 }, ctx)).split('\n')[0]);
    anotar('estado_de_la_pc', await herr.ejecutar('estado_de_la_pc', { panel: 'sin_cambio' }, ctx));
    anotar('actualizador', actualizador.estado());
    anotar('memoria compartida', datos.memoriaDe(id).length + ' de ' + config().memoria.length);
    abrirAjustes('rutina');
    await esperar(2500);
    await guardar(ventanaAjustes, 'n5-rutina.png');
    for (const s of ['estadisticas', 'general', 'personajes']) {
      ventanaAjustes.webContents.send('ir-a', s);
      await esperar(700);
      if (s === 'general') await ventanaAjustes.webContents.executeJavaScript('document.querySelector("main").scrollTop = 99999');
      if (s === 'personajes') await ventanaAjustes.webContents.executeJavaScript('document.querySelector("#editor-estilo").scrollIntoView()');
      await esperar(400);
      await guardar(ventanaAjustes, `n6-${s}.png`);
    }
    abrirComandos();
    await esperar(1500);
    await guardar(ventanaComandos, 'n7-comandos.png');
    const errores = [];
    for (const w of BrowserWindow.getAllWindows()) {
      const t = await w.webContents.executeJavaScript('window.__errores || []').catch(() => []);
      errores.push(...t);
    }
    anotar('errores en páginas', errores);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_IA) {
    // Muestra la opción de OpenAI en Ajustes sin guardar nada.
    abrirAjustes('ia');
    await esperar(2500);
    await ventanaAjustes.webContents.executeJavaScript(`(() => { const r = document.querySelector('input[value=openai]'); r.checked = true; r.dispatchEvent(new Event('change')); })()`);
    await esperar(500);
    await guardar(ventanaAjustes, 'ia-openai.png');
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_CORREO) {
    // Aviso de correo simulado (sin conectarse a ninguna cuenta).
    const [, v] = ventanaPrincipal();
    await avisarCorreos({ tipo: 'gmail', direccion: 'prueba@gmail.com' }, [
      { de: 'Escuela Primaria', asunto: 'Junta de padres el viernes', fecha: Date.now(), texto: 'Les recordamos la junta...', tipo: 'gmail' },
    ]);
    await esperar(1500);
    await guardar(v, 'correo-aviso.png');
    abrirAjustes('correo');
    await esperar(2500);
    await guardar(ventanaAjustes, 'correo-ajustes.png');
    ventanaAjustes.webContents.executeJavaScript('document.querySelector("main").scrollTop = 99999');
    await esperar(500);
    await guardar(ventanaAjustes, 'correo-ajustes-2.png');
    app.quit();
    return;
  }
  if (process.env.ASISTENTE_PRUEBA_TAMANOS) {
    // Prueba cada tamaño y deja el que tenía el usuario.
    const original = config().tamano;
    const [, v] = ventanaPrincipal();
    log.push('area=' + JSON.stringify(screen.getPrimaryDisplay().workArea));
    for (const [clave] of NOMBRES_TAMANOS) {
      config().tamano = clave;
      aplicarTamano();
      enviarEstado();
      await esperar(1200);
      log.push(clave + ' ' + JSON.stringify(v.getBounds()));
      await guardar(v, `tam-${clave}.png`);
    }
    config().tamano = original;
    aplicarTamano();
    datos.guardar(true);
    fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
    app.quit();
    return;
  }
  const [id, v] = ventanaPrincipal();
  log.push('ventanas=' + ventanas.size + ' ancho=' + v.getBounds().width);
  await guardar(v, '1-personaje.png');
  await v.webContents.executeJavaScript('window.__prueba.expresion("alegria")');
  await esperar(800);
  await guardar(v, '1b-expresion.png');
  entregarAviso({ tipo: 'bienestar', texto: '💧 ¿Un vaso de agua?', persistente: false, personajeId: id });
  avisos.iniciarPomodoro(25, 5);
  await esperar(1500);
  await guardar(v, '1c-aviso-pomodoro.png');
  avisos.detenerPomodoro();
  v.webContents.send('abrir-chat');
  await esperar(1500);
  log.push('ancho con chat=' + v.getBounds().width);
  await v.webContents.executeJavaScript('window.__prueba.adjuntarPortapapelesFalso()');
  await esperar(500);
  await guardar(v, '2-chat.png');
  abrirAjustes();
  await esperar(2000);
  for (const s of ['personajes', 'memoria', 'notas', 'correo', 'bienestar', 'general']) {
    ventanaAjustes.webContents.send('ir-a', s);
    await esperar(500);
    await guardar(ventanaAjustes, `3-ajustes-${s}.png`);
  }
  log.push('atajo=' + atajoActivo);
  log.push('apps=' + (await sistema.listarApps()).length);
  if (process.env.ASISTENTE_PRUEBA_VOZ) {
    const b64 = fs.readFileSync(process.env.ASISTENTE_PRUEBA_VOZ).toString('base64');
    try {
      const r = await v.webContents.executeJavaScript(`window.__prueba.transcribirPrueba("data:audio/wav;base64,${b64}")`);
      log.push('voz=' + JSON.stringify(r));
    } catch (e) { log.push('voz ERROR=' + e.message); }
  }
  fs.writeFileSync(path.join(dir, 'registro.txt'), log.join('\n'));
  app.quit();
}

// ---------- Órdenes desde la terminal ----------
// `asistente --ajustes`, `--comandos`, `--explicar`… con la app ya abierta.
// Sirve para atajos del gestor de ventanas (p. ej. `bind` de Hyprland): con
// XWayland los atajos globales solo funcionan si el Asistente tiene el foco.
const ORDENES_TERMINAL = {
  '--ajustes': () => abrirAjustes(),
  '--personajes': () => abrirAjustes('personajes'),
  '--chat': () => abrirChatPrincipal(),
  '--comandos': () => abrirComandos(),
  '--explicar': () => explicarSeleccion(),
  '--microfono': () => activarMicrofono(),
  '--siguiente': () => navegarPersonaje(1),
  '--anterior': () => navegarPersonaje(-1),
  '--monitor': () => mostrarMonitor(!config().monitor.visible),
  '--ocultar': () => alternarVisibles(),
  '--salir': () => app.quit(),
};
function accionDeTerminal(argv = []) {
  const orden = argv.find(a => ORDENES_TERMINAL[a]);
  if (!orden) return false;
  try { ORDENES_TERMINAL[orden](); } catch (e) { console.warn('Orden', orden, e.message); }
  return true;
}

// ---------- Arranque ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (process.argv.includes('--salir')) {
  app.quit(); // `asistente --salir` sin la app abierta: no hay nada que cerrar
} else {
  // Clic en el icono del escritorio o de la barra de tareas con la app ya
  // abierta: muestra a los personajes y abre el chat.
  app.on('second-instance', (e, argv) => {
    if (!avisos.ocultarPersonajes()) for (const v of ventanas.values()) if (!v.isVisible()) v.showInactive();
    construirMenuBandeja();
    if (!accionDeTerminal(argv)) abrirChatPrincipal();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('asistente-escritorio');
    registrarProtocolo();
    // Permiso de micrófono solo para nuestras páginas (dictado por voz).
    // Y copiar al portapapeles desde la ventana de explicación.
    const PERMITIDOS = ['media', 'clipboard-sanitized-write'];
    session.defaultSession.setPermissionRequestHandler((wc, permiso, cb) => cb(PERMITIDOS.includes(permiso) && wc.getURL().startsWith('app://')));
    session.defaultSession.setPermissionCheckHandler((wc, permiso) => PERMITIDOS.includes(permiso) && !!wc?.getURL().startsWith('app://'));

    // Si estaba activado el inicio con Windows, se actualiza para que apunte
    // a este ejecutable (útil al pasar de la versión de desarrollo a la instalada).
    if (config().iniciarConWindows) aplicarInicioConWindows();
    // Solo en modo desarrollo: el instalador ya no lleva fotos de personajes.
    if (!app.isPackaged) datos.sembrarIniciales();
    else datos.sembrarPrecargados(path.join(process.resourcesPath, 'personajes-precargados'));
    if (!config().enPantalla.length && config().personajes[0]) { config().enPantalla = [config().personajes[0].id]; datos.guardar(); }
    sincronizarVentanas();
    // Primera vez sin personajes (otro equipo): se abre Ajustes para agregar uno.
    if (!config().personajes.length && !process.env.ASISTENTE_CAPTURAS) setTimeout(() => abrirAjustes('personajes'), 1500);

    bandeja = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icono.png')).resize({ width: 16, height: 16 }));
    bandeja.setToolTip('Asistente de escritorio');
    bandeja.on('click', alternarVisibles);
    registrarAtajo();
    construirMenuBandeja();

    avisos.iniciar({
      entregar: entregarAviso,
      pomodoro: (estado) => { for (const v of ventanas.values()) v.webContents.send('pomodoro', estado); enfoque.alPomodoro(estado); construirMenuBandeja(); },
      dormir: (d) => { for (const v of ventanas.values()) v.webContents.send('dormir', d); },
      descanso: aplicarDescansoProgramado,
      platicar,
      activo: (s) => estadisticas.sumarActivo(s),
      pomodoroCompletado: (min) => estadisticas.sumarPomodoro(min),
      resumenDiario: () => resumenDiario().catch(e => console.warn('Resumen:', e.message)),
    });
    // Al terminar un pendiente: se cuenta y el personaje lo celebra.
    datos.ganchos.tareaTerminada = () => {
      estadisticas.sumarTarea();
      const [, v] = ventanaPrincipal();
      if (v?.isVisible()) v.webContents.send('reaccion', { tipo: 'celebrar', texto: ['¡Bien hecho! 🎉', '¡Uno menos! ✨', '¡Eso es! 💪'][Math.floor(Math.random() * 3)] });
    };
    ayudante.iniciar(aplicarPantallaCompleta);
    ayudante.alMedidas((m) => {
      if (!ventanaMonitor || ventanaMonitor.isDestroyed()) return;
      // Una casilla más por cada temperatura disponible: la ventana se ensancha.
      const ancho = ANCHO_MONITOR + (m.temps?.length || 0) * ANCHO_TEMPERATURA;
      const [w] = ventanaMonitor.getSize();
      if (w !== ancho) { const b = ventanaMonitor.getBounds(); ventanaMonitor.setBounds({ x: b.x + b.width - ancho, y: b.y, width: ancho, height: b.height }); } // crece hacia la izquierda
      ventanaMonitor.webContents.send('medidas', m);
    });
    enfoque.iniciar({ entregar: entregarAviso });
    ayudante.alVentana((va) => enfoque.alVentana(va));
    actualizarVigiaVentanas();
    programarRotacion();
    registro.info('arranque', `Asistente ${app.getVersion()} iniciado.`);
    if (config().monitor.visible) crearMonitor();
    clima.iniciar({ entregar: entregarAviso });
    actualizador.iniciar({
      cambio: () => { construirMenuBandeja(); enviarEstadoAjustes(); },
      lista: (version) => entregarAviso({ tipo: 'actualizacion', persistente: false, texto: process.platform === 'linux'
        ? `⬆ Hay una versión nueva (${version}). Actualiza desde el menú de la bandeja o en una terminal con: asistente-actualizar`
        : `⬆ Ya descargué la versión ${version}. Se instalará cuando cierres el asistente (o desde el menú de la bandeja).` }),
    });
    centroAvisos.iniciar({ entregar: entregarAviso, cambio: () => ventanaAjustes?.webContents.send('estado', estadoAjustes()) });
    calendario.iniciar({ entregar: entregarAviso, cambio: enviarEstadoAjustes });
    correo.iniciar({
      nuevos: (cuenta, mensajes) => avisarCorreos(cuenta, mensajes).catch(e => console.warn('Aviso de correo:', e.message)),
      cambio: enviarEstadoAjustes,
      errorLogin: (msj) => ventanaAjustes?.webContents.send('correo-error', msj),
    });
    seguirCursor();
    screen.on('display-removed', () => ventanas.forEach(asegurarVisible));
    if (process.env.ASISTENTE_CAPTURAS) capturasDePrueba(process.env.ASISTENTE_CAPTURAS);
  });

  app.on('will-quit', () => { globalShortcut.unregisterAll(); ayudante.detener(); });
  app.on('before-quit', () => { estadisticas.guardarAhora(); datos.guardar(true); });
  // Sigue en la bandeja aunque se cierre la ventana de ajustes.
  app.on('window-all-closed', () => {});
}
