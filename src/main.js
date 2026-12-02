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
let bandeja = null;
let ultimaUsada = null;
let atajoActivo = null;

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
  v.once('ready-to-show', () => { if (avisos.ocultarPersonajes()) { ocultosHorarioDescanso.add(id); v.hide(); } else v.showInactive(); });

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
    anchoPersonaje: medidas().anchoPersonaje, anchoChat: ANCHO_CHAT,
  };
}

function estadoAjustes() {
  const c = config();
  return { ...estadoPublico(null), memoria: c.memoria, notas: c.notas, recordatorios: c.recordatorios, correo: correo.estadoPublico(), calendario: calendario.estadoPublico(), historialAvisos: centroAvisos.listar() };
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
  const menu = Menu.buildFromTemplate([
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

function entregarAviso(aviso) {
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
  if (aviso.tipo !== 'bienestar' && Notification.isSupported()) {
    const p = datos.buscarPersonaje(id);
    const n = new Notification({ title: p ? p.nombre : 'Asistente', body: aviso.texto, silent: false });
    n.on('click', () => { if (v && !avisos.ocultarPersonajes()) { v.showInactive(); v.webContents.send('abrir-chat'); } });
    n.show();
  }
}

async function platicar() {
  const ids = config().enPantalla.filter(id => ventanas.has(id) && ventanas.get(id).isVisible());
  if (ids.length < 2 || chatsAbiertos.size) return;
  const [a, b] = ids.sort(() => Math.random() - 0.5).slice(0, 2).map(datos.buscarPersonaje);
  let lineas;
  try { lineas = await ia.generarDialogo(a, b); } catch (e) { console.warn('Plática:', e.message); return; }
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

function seguirCursor() {
  const lejos = new Set();
  setInterval(() => {
    if (!ventanas.size) return;
    if (config().ahorro) return;
    const c = screen.getCursorScreenPoint();
    const { anchoPersonaje } = medidas();
    for (const [id, v] of ventanas) {
      if (!v.isVisible()) continue;
      const b = v.getBounds();
      const dx = Math.round(c.x - (b.x + b.width - anchoPersonaje / 2));
      const dy = Math.round(c.y - (b.y + b.height * 0.25));
      const cerca = Math.abs(dx) < 500 && Math.abs(dy) < 500;
      if (cerca) { lejos.delete(id); v.webContents.send('cursor', { dx, dy }); }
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
  try {
    await ia.conversar({
      personaje: p, texto, adjuntos, senal: control.signal,
      alTexto: (t) => wc.send('chat-delta', t),
      alExpresion: (x) => wc.send('chat-expresion', x),
      alHerramienta: (nombre) => wc.send('chat-herramienta', nombre),
      ctx: {
        personajeId: id,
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

ipcMain.handle('editar-personaje', (_e, { id, nombre, personalidad }) => {
  const p = datos.buscarPersonaje(id);
  if (!p) return false;
  if (typeof nombre === 'string') p.nombre = nombre.trim().slice(0, 40) || p.nombre;
  if (typeof personalidad === 'string') p.personalidad = personalidad.trim().slice(0, 1500);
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
    'pasear', 'iniciarConWindows', 'ahorro', 'atajo', 'nombreAsistente', 'nombreUsuario', 'bienestar', 'platicarEntreEllos', 'pomodoro', 'voz', 'horarioDescanso'];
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

ipcMain.handle('memoria-agregar', (_e, t) => { datos.recordarDato(t); enviarEstado(); return true; });
ipcMain.handle('memoria-borrar', (_e, id) => { datos.olvidarDato(id); enviarEstado(); return true; });
ipcMain.handle('nota-agregar', (_e, { texto, tipo }) => { datos.agregarNota(texto, tipo); enviarEstado(); return true; });
ipcMain.handle('nota-marcar', (_e, { id, hecho }) => { datos.marcarNota(id, hecho); enviarEstado(); return true; });
ipcMain.handle('nota-borrar', (_e, id) => { datos.borrarNota(id); enviarEstado(); return true; });
ipcMain.handle('recordatorio-cancelar', (_e, id) => { avisos.cancelarRecordatorio(id); enviarEstado(); return true; });
ipcMain.handle('aviso-marcar', (_e, { id, leido }) => { centroAvisos.marcarLeido(id, leido); enviarEstado(); return true; });
ipcMain.handle('aviso-posponer', (_e, { id, minutos }) => { centroAvisos.posponer(id, minutos); enviarEstado(); return true; });
ipcMain.handle('avisos-limpiar', () => { centroAvisos.limpiar(); enviarEstado(); return true; });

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
      case 'recordatorio': avisos.crearRecordatorio({ mensaje: d.texto, cuando: Number(d.cuando) }); enviarEstado(); mensaje = 'Recordatorio programado.'; break;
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
ipcMain.handle('platica-ahora', () => { platicar(); return true; });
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
ipcMain.handle('correo-opciones', (_e, { soloImportantes, resumenIA }) => {
  if (typeof soloImportantes === 'boolean') config().correo.soloImportantes = soloImportantes;
  if (typeof resumenIA === 'boolean') config().correo.resumenIA = resumenIA;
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

  app.on('will-quit', () => globalShortcut.unregisterAll());
  // Sigue en la bandeja aunque se cierre la ventana de ajustes.
  app.on('window-all-closed', () => {});
}
