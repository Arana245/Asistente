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
app.setPath('userData', path.join(app.getPath('appData'), 'asistente-escritorio'));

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
const TAMANOS = { pequeno: 360, mediano: 480, grande: 620, extragrande: 780, dobleextragrande: 960 };
const NOMBRES_TAMANOS = [
  ['pequeno', 'Pequeño'], ['mediano', 'Mediano'], ['grande', 'Grande'],
  ['extragrande', 'Extra grande'], ['dobleextragrande', 'Doble extra grande'],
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
      const contenido = await fs.promises.readFile(archivo);
      return new Response(contenido, {
        headers: { 'Content-Type': TIPOS[path.extname(archivo).toLowerCase()] || 'application/octet-stream' },
      });
    } catch {
      return new Response('No encontrado', { status: 404 });
    }
  });
}

// ---------- Ventanas de personajes ----------

function medidas() {
  const disponible = screen.getPrimaryDisplay().workArea.height - 40; // 40 px para el globo
  const alto = Math.min(TAMANOS[config().tamano] || TAMANOS.mediano, disponible);
  const anchoPersonaje = Math.round(alto * 0.62);
  return { anchoPersonaje, alto: alto + 40 };
}

function idDe(evento) {
  for (const [id, v] of ventanas) if (!v.isDestroyed() && v.webContents.id === evento.sender.id) return id;
  return null;
}

function crearVentana(id) {
  const { anchoPersonaje, alto } = medidas();
  const area = screen.getPrimaryDisplay().workArea;
  let { x, y } = config().posiciones[id] || {};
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
  v.setIgnoreMouseEvents(true, { forward: true });
  v.loadURL('app://local/index.html?id=' + encodeURIComponent(id));
  v.once('ready-to-show', () => {
    if (avisos.ocultarPersonajes()) { ocultosHorarioDescanso.add(id); v.hide(); }
    else if (enPantallaCompleta && config().pantallaCompleta.ocultar) { ocultosPantallaCompleta.add(id); v.hide(); }
    else v.showInactive();
  });

  let temporizador = null;
  v.on('move', () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => {
      if (v.isDestroyed()) return;
      const b = v.getBounds();
      // Se guarda la posición del personaje (sin el espacio del chat).
      const xPersonaje = chatsAbiertos.has(id) ? b.x + ANCHO_CHAT : b.x;
      config().posiciones[id] = { x: xPersonaje, y: b.y };
      datos.guardar();
    }, 800);
  });
  v.on('closed', () => { ventanas.delete(id); chatsAbiertos.delete(id); });
  ventanas.set(id, v);
  asegurarVisible(v);
  return v;
}

function sincronizarVentanas() {
  const deseados = new Set(config().enPantalla.filter(id => datos.buscarPersonaje(id)));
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
  const { anchoPersonaje, alto } = medidas();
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
    const { anchoPersonaje, alto } = medidas();
    const b = v.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const ancho = chatsAbiertos.has(id) ? anchoPersonaje + ANCHO_CHAT : anchoPersonaje;
    const y = Math.min(Math.max(area.y, b.y + b.height - alto), area.y + area.height - alto);
    v.setBounds({ x: b.x + b.width - ancho, y, width: ancho, height: alto });
  }
}

function estadoPublico(id) {
  const c = config();
  return {
    nombreAsistente: c.nombreAsistente, nombreUsuario: c.nombreUsuario,
    personaje: datos.personajePublico(datos.buscarPersonaje(id)),
    personajes: c.personajes.map(datos.personajePublico),
    enPantalla: c.enPantalla,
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
    anchoPersonaje: medidas().anchoPersonaje, anchoChat: ANCHO_CHAT,
  };
}

function estadoAjustes() {
  const c = config();
  return {
    ...estadoPublico(null), memoria: c.memoria, notas: c.notas, recordatorios: c.recordatorios,
    correo: correo.estadoPublico(), calendario: calendario.estadoPublico(), historialAvisos: centroAvisos.listar(),
    clima: { ciudad: c.clima.ciudad, alertas: c.clima.alertas, configurado: Number.isFinite(c.clima.lat) },
    resumenManana: c.resumenManana, estadisticas: estadisticas.ultimosDias(7),
    rutinasPersonalizadas: c.rutinasPersonalizadas || [],
    actualizaciones: { ...c.actualizaciones, ...actualizador.estado(), instalada: app.isPackaged },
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
const ANCHO_MONITOR = 380, ALTO_MONITOR = 54;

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

function construirMenuBandeja() {
  if (!bandeja) return;
  const c = config();
  const algunaVisible = [...ventanas.values()].some(v => v.isVisible());
  const pomo = avisos.estadoPomodoro();
  const act = actualizador.estado();
  const menu = Menu.buildFromTemplate([
    ...(act.fase === 'lista' ? [{ label: `⬆ Reiniciar para actualizar a la versión ${act.version}`, click: () => actualizador.instalarAhora() }, { type: 'separator' }] : []),
    { label: avisos.ocultarPersonajes() ? 'Personajes ocultos · horario activo' : algunaVisible ? 'Ocultar' : 'Mostrar', enabled: !avisos.ocultarPersonajes(), click: alternarVisibles },
    { label: 'Comandos rápidos  (Ctrl + Shift + K)', click: abrirComandos },
    { label: 'Centro de avisos', click: () => abrirAjustes('avisos') },
    { label: 'Calendario', click: () => abrirAjustes('calendario') },
    { label: 'Abrir chat', click: abrirChatPrincipal },
    { type: 'separator' },
    {
      label: 'Personajes en pantalla',
      submenu: [
        ...c.personajes.map(p => ({
          label: p.nombre, type: 'checkbox', checked: c.enPantalla.includes(p.id),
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
    { label: 'Panel de rendimiento', type: 'checkbox', checked: !!c.monitor.visible, click: (i) => mostrarMonitor(i.checked) },
    { label: 'Modo ahorro de energía', type: 'checkbox', checked: !!c.ahorro, click: (i) => { c.ahorro = i.checked; datos.guardar(); enviarEstado(); } },
    { label: 'Pasear por la pantalla', type: 'checkbox', checked: c.pasear, click: (i) => { c.pasear = i.checked; datos.guardar(); enviarEstado(); } },
    { label: 'Siempre encima', type: 'checkbox', checked: c.siempreEncima, click: (i) => { c.siempreEncima = i.checked; datos.guardar(); aplicarEncima(); enviarEstado(); } },
    { label: 'Ajustes…', click: () => abrirAjustes() },
    { type: 'separator' },
    { label: 'Salir', click: () => app.quit() },
  ]);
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

function mostrarPersonaje(id, mostrar) {
  const c = config();
  c.enPantalla = c.enPantalla.filter(x => x !== id);
  if (mostrar) c.enPantalla.push(id);
  datos.guardar();
  sincronizarVentanas();
  enviarEstado();
}

// Registra (o quita) el arranque con Windows apuntando al ejecutable actual:
// el instalado si existe, o Electron + la carpeta del proyecto en desarrollo.
function aplicarInicioConWindows() {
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
}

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

function entregarAviso(aviso) {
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
    const p = datos.buscarPersonaje(id);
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
  const [a, b] = ids.sort(() => Math.random() - 0.5).slice(0, 2).map(datos.buscarPersonaje);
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
// Cuatro veces por segundo; solo se envía a las ventanas cerca del cursor.
// También se manda la posición dentro de la ventana: así el personaje deja
// de ser "transparente al ratón" cuando arrastras un archivo encima (en un
// arrastre de Windows la página no recibe movimientos del ratón).
// En modo ahorro solo se envía cuando el cursor está dentro de la ventana.

function seguirCursor() {
  const lejos = new Set();
  setInterval(() => {
    if (!ventanas.size) return;
    const ahorro = config().ahorro;
    const c = screen.getCursorScreenPoint();
    const { anchoPersonaje } = medidas();
    for (const [id, v] of ventanas) {
      if (!v.isVisible()) continue;
      const b = v.getBounds();
      const dentro = c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
      const local = dentro ? { lx: c.x - b.x, ly: c.y - b.y } : {};
      if (ahorro) { if (dentro) v.webContents.send('cursor', { dx: 9999, dy: 9999, ...local }); continue; }
      const dx = Math.round(c.x - (b.x + b.width - anchoPersonaje / 2));
      const dy = Math.round(c.y - (b.y + b.height * 0.25));
      const cerca = Math.abs(dx) < 500 && Math.abs(dy) < 500;
      if (cerca) { lejos.delete(id); v.webContents.send('cursor', { dx, dy, ...local }); }
      else if (!lejos.has(id)) { lejos.add(id); v.webContents.send('cursor', { dx: 9999, dy: 9999 }); }
    }
  }, 250);
}

// ---------- IPC: ventana del personaje ----------

ipcMain.handle('obtener-estado', (e) => {
  const id = idDe(e);
  return id ? estadoPublico(id) : estadoAjustes();
});
ipcMain.on('ignorar-mouse', (e, ignorar) => { const v = ventanas.get(idDe(e)); v?.setIgnoreMouseEvents(ignorar, { forward: true }); });
ipcMain.on('mover-ventana', (e, { dx, dy }) => {
  const v = ventanas.get(idDe(e));
  if (!v) return;
  const [x, y] = v.getPosition();
  v.setPosition(Math.round(x + dx), Math.round(y + dy));
});
ipcMain.handle('chat-visible', (e, visible) => { const id = idDe(e); fijarChatVisible(id, visible); if (visible) ultimaUsada = id; return true; });
ipcMain.on('enfocar', (e) => { const id = idDe(e); ultimaUsada = id; ventanas.get(id)?.focus(); });
ipcMain.on('menu-contextual', () => bandeja?.popUpContextMenu());
ipcMain.on('abrir-ajustes', (_e, seccion) => abrirAjustes(seccion));
ipcMain.on('abrir-enlace', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle('obtener-limites', (e) => {
  const v = ventanas.get(idDe(e));
  if (!v) return null;
  const b = v.getBounds();
  return { ventana: b, area: screen.getDisplayMatching(b).workArea, chatAbierto: chatsAbiertos.has(idDe(e)) };
});
ipcMain.handle('historial', (e) => datos.historialVisible(idDe(e)));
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
  const p = datos.buscarPersonaje(id);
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
        ventana: v,
        mostrarMonitor,
        capturar: () => sistema.capturarPantalla(v ? screen.getDisplayMatching(v.getBounds()) : undefined, [...ventanas.values(), ventanaAjustes]),
        avisarCambio: () => ventanaAjustes?.webContents.send('estado', estadoAjustes()),
      },
    });
    return { ok: true };
  } catch (err) {
    if (control.signal.aborted) return { ok: false, cancelado: true };
    return { ok: false, error: ia.mensajeDeError(err) };
  } finally {
    if (peticiones.get(id) === control) peticiones.delete(id);
  }
});
ipcMain.on('chat-cancelar', (e) => peticiones.get(idDe(e))?.abort());
ipcMain.on('chat-reiniciar', (e) => datos.borrarConversacion(idDe(e)));

// ---------- IPC: ajustes ----------

ipcMain.handle('agregar-personaje', async () => {
  const r = await dialog.showOpenDialog(ventanaAjustes, {
    title: 'Elige la imagen del personaje',
    filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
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
    filters: [{ name: 'Imágenes', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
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

ipcMain.handle('editar-personaje', (_e, { id, nombre, personalidad, estilo, temas }) => {
  const p = datos.buscarPersonaje(id);
  if (!p) return false;
  if (typeof nombre === 'string') p.nombre = nombre.trim().slice(0, 40) || p.nombre;
  if (typeof personalidad === 'string') p.personalidad = personalidad.trim().slice(0, 1500);
  if (typeof estilo === 'string') p.estilo = estilo.trim().slice(0, 500);
  if (typeof temas === 'string') p.temas = temas.trim().slice(0, 500);
  datos.guardar();
  enviarEstado();
  return true;
});

ipcMain.handle('eliminar-personaje', async (_e, id) => {
  const p = datos.buscarPersonaje(id);
  if (!p) return false;
  const r = await dialog.showMessageBox(ventanaAjustes, {
    type: 'question', buttons: ['Eliminar', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: `¿Eliminar a "${p.nombre}"?`,
    detail: 'Se borrarán sus imágenes y su conversación guardadas en el asistente (tus archivos originales no se tocan).',
  });
  if (r.response !== 0) return false;
  datos.eliminarPersonaje(id);
  sincronizarVentanas();
  enviarEstado();
  return true;
});

ipcMain.handle('mostrar-personaje', (_e, { id, mostrar }) => { mostrarPersonaje(id, mostrar); return true; });

ipcMain.handle('guardar-ajustes', (_e, cambios) => {
  const c = config();
  const permitidos = ['proveedor', 'modeloClaude', 'modeloOpenAI', 'modeloChatGPT', 'modeloOllama', 'urlOllama', 'tamano', 'siempreEncima', 'saludosAleatorios',
    'pasear', 'iniciarConWindows', 'ahorro', 'atajo', 'nombreAsistente', 'nombreUsuario', 'bienestar', 'platicarEntreEllos', 'pomodoro', 'voz', 'horarioDescanso',
    'decoraciones'];
  if ('pantallaCompleta' in cambios) {
    c.pantallaCompleta = { ocultar: !!cambios.pantallaCompleta?.ocultar };
    aplicarPantallaCompleta(ayudante.pantallaCompleta());
  }
  if ('actualizaciones' in cambios) { c.actualizaciones = { auto: !!cambios.actualizaciones?.auto }; actualizador.programar(); }
  const antes = { tamano: c.tamano, atajo: c.atajo };
  for (const k of permitidos) if (k in cambios) c[k] = cambios[k];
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
  // Se compara con el nombre y con la dirección del remitente (un correo
  // completo o un dominio, p. ej. "promociones.ejemplo.com").
  const silenciado = (m) => {
    const nombre = String(m.de || '').toLocaleLowerCase(), dir = String(m.deDireccion || '');
    return silenciados.some(s => dir === s || dir.endsWith('@' + s) || dir.endsWith('.' + s) || (s.length > 3 && nombre.includes(s)));
  };
  mensajes = mensajes.filter(m => !silenciado(m));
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
    entregarAviso({ tipo: 'correo', persistente: !!extra?.urgente, texto });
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

// ---------- Arranque ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Clic en el icono del escritorio o de la barra de tareas con la app ya
  // abierta: muestra a los personajes y abre el chat.
  app.on('second-instance', () => {
    if (!avisos.ocultarPersonajes()) for (const v of ventanas.values()) if (!v.isVisible()) v.showInactive();
    construirMenuBandeja();
    abrirChatPrincipal();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('asistente-escritorio');
    registrarProtocolo();
    // Permiso de micrófono solo para nuestras páginas (dictado por voz).
    session.defaultSession.setPermissionRequestHandler((wc, permiso, cb) => cb(permiso === 'media' && wc.getURL().startsWith('app://')));
    session.defaultSession.setPermissionCheckHandler((wc, permiso) => permiso === 'media' && !!wc?.getURL().startsWith('app://'));

    // Si estaba activado el inicio con Windows, se actualiza para que apunte
    // a este ejecutable (útil al pasar de la versión de desarrollo a la instalada).
    if (config().iniciarConWindows) aplicarInicioConWindows();
    datos.sembrarIniciales();
    if (!config().enPantalla.length && config().personajes[0]) { config().enPantalla = [config().personajes[0].id]; datos.guardar(); }
    sincronizarVentanas();

    bandeja = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icono.png')).resize({ width: 16, height: 16 }));
    bandeja.setToolTip('Asistente de escritorio');
    bandeja.on('click', alternarVisibles);
    registrarAtajo();
    construirMenuBandeja();

    avisos.iniciar({
      entregar: entregarAviso,
      pomodoro: (estado) => { for (const v of ventanas.values()) v.webContents.send('pomodoro', estado); construirMenuBandeja(); },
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
    ayudante.alMedidas((m) => { if (ventanaMonitor && !ventanaMonitor.isDestroyed()) ventanaMonitor.webContents.send('medidas', m); });
    if (config().monitor.visible) crearMonitor();
    clima.iniciar({ entregar: entregarAviso });
    actualizador.iniciar({
      cambio: () => { construirMenuBandeja(); enviarEstadoAjustes(); },
      lista: (version) => entregarAviso({ tipo: 'actualizacion', persistente: false, texto: `⬆ Ya descargué la versión ${version}. Se instalará cuando cierres el asistente (o desde el menú de la bandeja).` }),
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
