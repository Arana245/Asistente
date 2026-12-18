// Configuración, personajes, memoria, notas, recordatorios y conversaciones.
// Todo se guarda en %APPDATA%\asistente-escritorio.

const { app, nativeImage, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');

const DATOS = app.getPath('userData');
const DIR_PERSONAJES = path.join(DATOS, 'personajes');
const DIR_CONVERSACIONES = path.join(DATOS, 'conversaciones');
const ARCHIVO_CONFIG = path.join(DATOS, 'config.json');
const DIR_INICIALES = path.join(__dirname, '..', 'personajes-iniciales');

const EXPRESIONES = [
  { clave: 'alegria', nombre: 'Alegría' },
  { clave: 'pensando', nombre: 'Pensando' },
  { clave: 'sorpresa', nombre: 'Sorpresa' },
  { clave: 'tristeza', nombre: 'Tristeza' },
  { clave: 'saludo', nombre: 'Saludando' },
];

const POR_DEFECTO = {
  nombreAsistente: 'Asistente',
  nombreUsuario: '',
  proveedor: 'claude',
  modeloClaude: 'claude-opus-5-5',
  modeloOllama: 'llama3.2',
  urlOllama: 'http://localhost:11434',
  apiKeyCifrada: '',
  modeloOpenAI: 'gpt-5-mini',
  claveOpenAICifrada: '',
  chatgptAuthCifrada: '',
  chatgptHostId: '',
  modeloChatGPT: '',
  tamano: 'mediano',
  siempreEncima: true,
  saludosAleatorios: true,
  pasear: true,
  iniciarConWindows: false,
  atajo: 'Control+Space',
  enPantalla: [],
  posiciones: {},
  personajes: [],
  memoria: [],
  notas: [],
  recordatorios: [],
  rutinasPersonalizadas: [],
  historialAvisos: [],
  horarioDescanso: { activo: false, inicio: '22:00', fin: '07:00', ocultarPersonajes: true, silenciarAvisos: true },
  calendario: {
    google: { clientId: '', clientSecretCifrado: '', refreshTokenCifrado: '', correo: '' },
    microsoft: { clientId: '', refreshTokenCifrado: '', correo: '' },
    notificados: [],
  },
  bienestar: {
    agua: { activo: false, minutos: 60 },
    estirar: { activo: false, minutos: 50 },
    vista: { activo: false, minutos: 20 },
  },
  platicarEntreEllos: true,
  pomodoro: { trabajo: 25, descanso: 5 },
  voz: { modelo: 'base' },
  correo: {
    cuentas: [],            // [{id, tipo: 'gmail'|'outlook', direccion, secretoCifrado}]
    soloImportantes: true,  // Principal (Gmail) / Prioritarios (Outlook)
    remitentesSilenciados: [],
    resumenIA: false,
    outlookClientId: '',
  },
  clima: { ciudad: '', lat: null, lon: null, alertas: true, ultimoAviso: {} },
  resumenManana: { activo: true, hora: '07:00', ultimo: '', ultimoSemanal: '' },
  estadisticas: { dias: {} },
  pantallaCompleta: { ocultar: true },
  monitor: { visible: false, x: null, y: null },
  permitirRepetidos: false, // el mismo personaje puede estar varias veces en pantalla
  rotacion: { activo: false, minutos: 15, modo: 'tiempo' }, // cambiar de personaje al azar ('tiempo' o 'video')
  decoraciones: true,
  cumpleanos: '',           // 'MM-DD'
  actualizaciones: { auto: true },
  ultimoOrden: null,
  // 1.2
  subirseVentanas: true,
  cambiarMonitor: true,
  enfoque: {
    activo: true,
    lista: ['YouTube', 'Facebook', 'Instagram', 'TikTok', 'Netflix', 'Twitter', 'X.com', 'Reddit', 'Twitch', 'Prime Video', 'Disney+', 'steam', 'EpicGamesLauncher'],
  },
  escenas: [
    { id: 'e-trabajo', nombre: 'Modo trabajo', emoji: '💼', apps: [], sitios: [], pomodoro: true, detenerPomodoro: false, silenciarMinutos: 50, reanudarAvisos: false },
    { id: 'e-descanso', nombre: 'Modo descanso', emoji: '☕', apps: [], sitios: [], pomodoro: false, detenerPomodoro: true, silenciarMinutos: 0, reanudarAvisos: true },
  ],
  celular: {
    activo: false, servicio: 'ntfy', servidor: 'https://ntfy.sh', tema: '', ausenteMinutos: 5,
    tipos: { recordatorio: true, calendario: true, correo: true, pomodoro: false },
    telegramTokenCifrado: '', telegramChatId: '',
  },
  habitos: [],
};

let config = cargar();

function cargar() {
  let c;
  try { c = JSON.parse(fs.readFileSync(ARCHIVO_CONFIG, 'utf8')); } catch { c = {}; }
  c = { ...structuredClone(POR_DEFECTO), ...c };
  c.bienestar = { ...structuredClone(POR_DEFECTO.bienestar), ...c.bienestar };
  c.correo = { ...structuredClone(POR_DEFECTO.correo), ...c.correo };
  c.horarioDescanso = { ...structuredClone(POR_DEFECTO.horarioDescanso), ...c.horarioDescanso };
  c.calendario = { ...structuredClone(POR_DEFECTO.calendario), ...c.calendario };
  c.calendario.google = { ...structuredClone(POR_DEFECTO.calendario.google), ...c.calendario.google };
  c.calendario.microsoft = { ...structuredClone(POR_DEFECTO.calendario.microsoft), ...c.calendario.microsoft };
  for (const k of ['clima', 'resumenManana', 'estadisticas', 'pantallaCompleta', 'actualizaciones', 'monitor', 'enfoque', 'celular', 'rotacion']) {
    c[k] = { ...structuredClone(POR_DEFECTO[k]), ...(c[k] || {}) };
  }
  c.celular.tipos = { ...structuredClone(POR_DEFECTO.celular.tipos), ...(c.celular.tipos || {}) };
  if (!Array.isArray(c.escenas)) c.escenas = structuredClone(POR_DEFECTO.escenas);
  if (!Array.isArray(c.habitos)) c.habitos = [];
  c.historialAvisos ||= [];
  c.rutinasPersonalizadas ||= [];
  c.calendario.notificados ||= [];
  // Migración desde la primera versión (un solo personaje activo).
  if (c.personajeActivo && !c.enPantalla.length) c.enPantalla = [c.personajeActivo];
  if (c.posicion && c.personajeActivo && !c.posiciones[c.personajeActivo]) c.posiciones[c.personajeActivo] = c.posicion;
  delete c.personajeActivo; delete c.posicion;
  for (const p of c.personajes) p.expresiones ||= {};
  return c;
}

let temporizadorGuardar = null;
function guardar(inmediato) {
  clearTimeout(temporizadorGuardar);
  const escribir = () => {
    fs.mkdirSync(DATOS, { recursive: true });
    const tmp = ARCHIVO_CONFIG + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
    fs.renameSync(tmp, ARCHIVO_CONFIG);
  };
  if (inmediato) escribir(); else temporizadorGuardar = setTimeout(escribir, 300);
}

// Sustituye toda la configuración (restaurar un respaldo) y la guarda ya.
function reemplazarConfig(nueva) {
  fs.writeFileSync(ARCHIVO_CONFIG + '.tmp', JSON.stringify(nueva, null, 2));
  fs.renameSync(ARCHIVO_CONFIG + '.tmp', ARCHIVO_CONFIG);
  config = cargar();
  conversaciones.clear();
}

const nuevoId = (prefijo) => prefijo + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- Clave de API ----------

function leerApiKey() {
  if (config.apiKeyCifrada && safeStorage.isEncryptionAvailable()) {
    try { return safeStorage.decryptString(Buffer.from(config.apiKeyCifrada, 'base64')); } catch { /* ignorar */ }
  }
  return process.env.ANTHROPIC_API_KEY || '';
}
function guardarApiKey(clave) {
  if (!clave) { config.apiKeyCifrada = ''; return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('El cifrado de Windows no está disponible.');
  config.apiKeyCifrada = safeStorage.encryptString(clave).toString('base64');
}

function leerClaveOpenAI() {
  return descifrar(config.claveOpenAICifrada) || process.env.OPENAI_API_KEY || '';
}
function guardarClaveOpenAI(clave) {
  config.claveOpenAICifrada = clave ? cifrar(clave) : '';
}

function leerCredencialesChatGPT() {
  const json = descifrar(config.chatgptAuthCifrada);
  try { return json ? JSON.parse(json) : null; } catch { return null; }
}
function guardarCredencialesChatGPT(cred) {
  config.chatgptAuthCifrada = cifrar(JSON.stringify(cred));
  guardar(true);
}
function borrarCredencialesChatGPT() {
  config.chatgptAuthCifrada = '';
  guardar(true);
}
function obtenerHostIdChatGPT() {
  if (!config.chatgptHostId) {
    config.chatgptHostId = 'urn:uuid:' + require('crypto').randomUUID();
    guardar(true);
  }
  return config.chatgptHostId;
}

// Cifrado genérico (DPAPI de Windows, ligado a tu usuario) para credenciales.
function cifrar(texto) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('El cifrado de Windows no está disponible.');
  return safeStorage.encryptString(texto).toString('base64');
}
function descifrar(b64) {
  if (!b64) return '';
  try { return safeStorage.decryptString(Buffer.from(b64, 'base64')); } catch { return ''; }
}

// ---------- Personajes ----------

const buscarPersonaje = (id) => config.personajes.find(p => p.id === id) || null;

// Recorta el espacio transparente y reduce la imagen a un alto razonable.
function procesarImagen(rutaOrigen) {
  let img = nativeImage.createFromPath(rutaOrigen);
  if (img.isEmpty()) throw new Error('No se pudo leer la imagen. Usa PNG, JPG o WEBP.');
  const { width, height } = img.getSize();
  const bmp = img.toBitmap();
  let minX = width, minY = height, maxX = -1, maxY = -1, transparentes = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (bmp[(y * width + x) * 4 + 3] > 16) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      } else transparentes++;
    }
  }
  const transparente = transparentes > width * height * 0.02;
  if (maxX >= 0 && transparente) {
    const m = Math.round(Math.max(width, height) * 0.01);
    const x = Math.max(0, minX - m), y = Math.max(0, minY - m);
    img = img.crop({ x, y, width: Math.min(width, maxX + m + 1) - x, height: Math.min(height, maxY + m + 1) - y });
  }
  if (img.getSize().height > 1000) img = img.resize({ height: 1000, quality: 'best' });
  return { imagen: img, transparente };
}

// ---------- Videos (WebM, idealmente VP9 con canal alfa) ----------
// No se procesan: se copian tal cual. Se revisa que sea un WebM de verdad
// (firma EBML) y que no sea enorme.
const MAX_VIDEO = 60 * 1024 * 1024;
const esVideo = (archivo) => /\.webm$/i.test(String(archivo || ''));

function guardarVideo(rutaOrigen) {
  const st = fs.statSync(rutaOrigen);
  if (st.size > MAX_VIDEO) throw new Error('El video es muy grande (máximo 60 MB). Prueba con uno más corto o de menor resolución (720 px de alto es suficiente).');
  const fd = fs.openSync(rutaOrigen, 'r');
  const firma = Buffer.alloc(4);
  try { fs.readSync(fd, firma, 0, 4, 0); } finally { fs.closeSync(fd); }
  if (!firma.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) throw new Error('El archivo no es un video WebM válido.');
  const archivo = nuevoId('v') + '.webm';
  fs.copyFileSync(rutaOrigen, path.join(DIR_PERSONAJES, archivo));
  // La transparencia se comprueba al mostrarlo (Ajustes avisa si no tiene alfa).
  return { archivo, transparente: true };
}

function guardarImagen(rutaOrigen) {
  fs.mkdirSync(DIR_PERSONAJES, { recursive: true });
  if (esVideo(rutaOrigen)) return guardarVideo(rutaOrigen);
  const { imagen, transparente } = procesarImagen(rutaOrigen);
  const archivo = nuevoId('i') + '.png';
  fs.writeFileSync(path.join(DIR_PERSONAJES, archivo), imagen.toPNG());
  return { archivo, transparente };
}

function borrarImagen(archivo) {
  if (!archivo) return;
  try { fs.unlinkSync(path.join(DIR_PERSONAJES, archivo)); } catch { /* ya no existe */ }
}

function agregarPersonaje(rutaOrigen, nombre) {
  const { archivo, transparente } = guardarImagen(rutaOrigen);
  const p = {
    id: nuevoId('p'),
    nombre: nombre || 'Personaje ' + (config.personajes.length + 1),
    personalidad: 'Amable, alegre y servicial. Habla de forma cercana y natural.',
    archivo, transparente, expresiones: {},
  };
  config.personajes.push(p);
  if (!config.enPantalla.length) config.enPantalla = [p.id];
  guardar();
  return p;
}

// Quita un personaje. Devuelve las rutas de sus archivos; con conservarArchivos
// no los borra (el proceso principal los manda a la Papelera de reciclaje).
function eliminarPersonaje(id, { conservarArchivos = false } = {}) {
  const p = buscarPersonaje(id);
  if (!p) return [];
  const archivos = [p.archivo, ...Object.values(p.expresiones || {})].filter(Boolean);
  if (!conservarArchivos) archivos.forEach(borrarImagen);
  config.memoria = config.memoria.filter(m => m.personajeId !== id); // sus recuerdos propios
  config.personajes = config.personajes.filter(x => x.id !== id);
  // Quita también sus copias en pantalla ("id~xxxx") y sus posiciones.
  config.enPantalla = config.enPantalla.filter(x => x.split('~')[0] !== id);
  for (const k of Object.keys(config.posiciones)) if (k.split('~')[0] === id) delete config.posiciones[k];
  borrarConversacion(id);
  if (!config.enPantalla.length && config.personajes[0]) config.enPantalla = [config.personajes[0].id];
  guardar();
  return archivos.map(a => path.join(DIR_PERSONAJES, a));
}

function sembrarIniciales() {
  if (config.personajes.length || !fs.existsSync(DIR_INICIALES)) return;
  fs.readdirSync(DIR_INICIALES).filter(f => /\.(png|jpe?g|webp|webm)$/i.test(f)).sort().forEach((f, i) => {
    try { agregarPersonaje(path.join(DIR_INICIALES, f), 'Personaje ' + (i + 1)); }
    catch (e) { console.error('No se pudo importar', f, e); }
  });
}

// Compilación personal con personajes incluidos: la primera vez (si todavía
// no hay personajes) se copian del paquete con sus nombres, personalidades,
// expresiones, favoritos y selección para el cambio al azar. Solo una vez:
// si luego borras personajes, no vuelven a aparecer.
const CAMPOS_PERSONAJE = ['id', 'nombre', 'personalidad', 'estilo', 'temas', 'archivo', 'expresiones', 'favorito', 'enRotacion', 'proporcion', 'transparente'];
function sembrarPrecargados(dir) {
  if (config.personajes.length || config.precargadosImportados) return 0;
  let paquete;
  try { paquete = JSON.parse(fs.readFileSync(path.join(dir, 'personajes.json'), 'utf8')); } catch { return 0; }
  fs.mkdirSync(DIR_PERSONAJES, { recursive: true });
  const nombreSeguro = (n) => /^[\w.-]{1,80}$/.test(n) && !n.includes('..');
  let importados = 0;
  for (const original of paquete.personajes || []) {
    const p = {};
    for (const k of CAMPOS_PERSONAJE) if (original[k] !== undefined) p[k] = original[k];
    const archivos = [p.archivo, ...Object.values(p.expresiones || {})];
    if (!p.id || !p.archivo || !archivos.every(a => nombreSeguro(String(a)))) continue;
    try {
      for (const a of archivos) fs.copyFileSync(path.join(dir, a), path.join(DIR_PERSONAJES, a));
      p.expresiones ||= {};
      config.personajes.push(p);
      importados++;
    } catch (e) { console.warn('No se pudo importar el personaje', p.nombre, e.message); }
  }
  const ids = new Set(config.personajes.map(p => p.id));
  config.enPantalla = (paquete.enPantalla || []).filter(id => ids.has(id)).slice(0, 6);
  if (!config.enPantalla.length && config.personajes[0]) config.enPantalla = [config.personajes[0].id];
  if (paquete.rotacion) config.rotacion = { ...config.rotacion, ...paquete.rotacion };
  if (typeof paquete.permitirRepetidos === 'boolean') config.permitirRepetidos = paquete.permitirRepetidos;
  config.precargadosImportados = true;
  guardar(true);
  return importados;
}

// URL interna (protocolo app://) de una imagen de personaje.
function urlImagen(archivo) {
  if (!archivo) return null;
  let v = 0;
  try { v = Math.round(fs.statSync(path.join(DIR_PERSONAJES, archivo)).mtimeMs); } catch { /* sin archivo */ }
  return `app://local/personajes/${archivo}?v=${v}`;
}

function personajePublico(p) {
  if (!p) return null;
  const expresiones = {};
  for (const [k, a] of Object.entries(p.expresiones || {})) expresiones[k] = urlImagen(a);
  return { id: p.id, nombre: p.nombre, personalidad: p.personalidad, estilo: p.estilo || '', temas: p.temas || '', transparente: p.transparente, url: urlImagen(p.archivo), video: esVideo(p.archivo), favorito: !!p.favorito, enRotacion: p.enRotacion !== false, expresiones };
}

// ---------- Memoria (datos sobre el usuario) ----------
// personajeId vacío = memoria compartida por todos los personajes.

function memoriaDe(personajeId) {
  return config.memoria.filter(m => !m.personajeId || m.personajeId === personajeId);
}

function recordarDato(texto, personajeId = null) {
  const t = String(texto || '').trim().slice(0, 300);
  if (!t) throw new Error('El dato está vacío.');
  if (config.memoria.some(m => m.texto.toLowerCase() === t.toLowerCase() && (m.personajeId || null) === (personajeId || null))) return null;
  const m = { id: nuevoId('m'), texto: t, fecha: Date.now(), ...(personajeId ? { personajeId } : {}) };
  config.memoria.push(m);
  if (config.memoria.length > 200) config.memoria.shift();
  guardar();
  return m;
}
function olvidarDato(id) {
  const antes = config.memoria.length;
  config.memoria = config.memoria.filter(m => m.id !== id);
  guardar();
  return config.memoria.length < antes;
}

// ---------- Notas y pendientes ----------

function agregarNota(texto, tipo = 'nota') {
  const t = String(texto || '').trim().slice(0, 1000);
  if (!t) throw new Error('La nota está vacía.');
  const n = { id: nuevoId('n'), texto: t, tipo: tipo === 'pendiente' ? 'pendiente' : 'nota', hecho: false, fecha: Date.now() };
  config.notas.push(n);
  guardar();
  return n;
}
// Se llama al terminar un pendiente (estadísticas y celebración).
const ganchos = { tareaTerminada: null };

function marcarNota(id, hecho) {
  const n = config.notas.find(x => x.id === id);
  if (!n) return false;
  const antes = n.hecho;
  n.hecho = !!hecho;
  guardar();
  if (n.hecho && !antes && n.tipo === 'pendiente') ganchos.tareaTerminada?.(n);
  return true;
}
function borrarNota(id) {
  const antes = config.notas.length;
  config.notas = config.notas.filter(n => n.id !== id);
  guardar();
  return config.notas.length < antes;
}

// ---------- Conversaciones ----------
// Con los modelos actuales de Claude el historial debe crecer solo agregando
// al final: no se editan mensajes anteriores ni el "system" a mitad de una
// conversación. Al cargar del disco o al recortar, se quitan todos los
// bloques de razonamiento (eso sí está permitido) para poder resumir y acortar.

const conversaciones = new Map();
const MAX_MENSAJES = 60;

const rutaConversacion = (id) => path.join(DIR_CONVERSACIONES, id + '.json');

function quitarRazonamiento(mensajes) {
  const salida = [];
  for (const m of mensajes) {
    if (!Array.isArray(m.content)) { salida.push(m); continue; }
    let content = m.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    if (!content.length) content = [{ type: 'text', text: '…' }];
    salida.push({ role: m.role, content });
  }
  return salida;
}

// Sustituye imágenes antiguas por un texto corto (ahorra espacio y tokens).
function quitarImagenes(mensajes) {
  return mensajes.map(m => {
    if (!Array.isArray(m.content)) return m;
    const content = m.content.map(b => {
      if (b.type === 'image') return { type: 'text', text: '[imagen omitida]' };
      if (b.type === 'document') return { type: 'text', text: `[documento omitido: ${b.title || 'PDF'}]` };
      if (b.type === 'tool_result' && Array.isArray(b.content)) {
        return { ...b, content: b.content.map(c => c.type === 'image' ? { type: 'text', text: '[imagen omitida]' } : c) };
      }
      return b;
    });
    return { role: m.role, content };
  });
}

function esTurnoDeUsuario(m) {
  return m.role === 'user' && (typeof m.content === 'string' || !m.content.some(b => b.type === 'tool_result'));
}

function obtenerConversacion(id) {
  if (conversaciones.has(id)) return conversaciones.get(id);
  let conv = null;
  try {
    const d = JSON.parse(fs.readFileSync(rutaConversacion(id), 'utf8'));
    conv = { sistema: d.sistema, mensajes: quitarRazonamiento(d.mensajes || []), personalidad: d.personalidad };
  } catch { /* no hay */ }
  if (conv) conversaciones.set(id, conv);
  return conv;
}

function nuevaConversacion(id, sistema, personalidad) {
  const conv = { sistema, mensajes: [], personalidad };
  conversaciones.set(id, conv);
  return conv;
}

// Si la conversación es muy larga, se quita el razonamiento y las imágenes
// y se conservan los últimos turnos completos.
function recortarSiHaceFalta(conv) {
  if (conv.mensajes.length <= MAX_MENSAJES) return;
  let m = quitarImagenes(quitarRazonamiento(conv.mensajes));
  let inicio = m.length - 40;
  while (inicio < m.length && !esTurnoDeUsuario(m[inicio])) inicio++;
  conv.mensajes = m.slice(inicio);
}

function guardarConversacion(id) {
  const conv = conversaciones.get(id);
  if (!conv) return;
  fs.mkdirSync(DIR_CONVERSACIONES, { recursive: true });
  const datos = { sistema: conv.sistema, personalidad: conv.personalidad, mensajes: quitarImagenes(conv.mensajes), actualizado: Date.now() };
  fs.writeFile(rutaConversacion(id), JSON.stringify(datos), () => {});
}

function borrarConversacion(id) {
  conversaciones.delete(id);
  try { fs.unlinkSync(rutaConversacion(id)); } catch { /* no había */ }
}

function borrarTodasLasConversaciones() {
  conversaciones.clear();
  try { fs.rmSync(DIR_CONVERSACIONES, { recursive: true, force: true }); } catch { /* nada */ }
}

// Texto visible de la conversación (para mostrarlo al reabrir el chat).
function historialVisible(id) {
  const conv = obtenerConversacion(id);
  return conv ? textoDeMensajes(conv.mensajes).slice(-30) : [];
}

// Conversación sin cargarla en memoria (para buscar y exportar todas).
function leerConversacion(id) {
  if (conversaciones.has(id)) return conversaciones.get(id);
  try { return JSON.parse(fs.readFileSync(rutaConversacion(id), 'utf8')); } catch { return null; }
}

function idsDeConversaciones() {
  const ids = new Set(conversaciones.keys());
  try { for (const f of fs.readdirSync(DIR_CONVERSACIONES)) if (f.endsWith('.json')) ids.add(f.slice(0, -5)); } catch { /* sin carpeta */ }
  ids.delete('_prueba'); ids.delete('_rapido');
  return [...ids];
}

// Busca un texto en todas las conversaciones; devuelve fragmentos.
function buscarEnConversaciones(consulta, max = 40) {
  const q = String(consulta || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const salida = [];
  for (const id of idsDeConversaciones()) {
    const conv = leerConversacion(id);
    if (!conv) continue;
    const nombre = buscarPersonaje(id)?.nombre || 'Personaje eliminado';
    for (const m of textoDeMensajes(conv.mensajes || [])) {
      const i = m.texto.toLowerCase().indexOf(q);
      if (i === -1) continue;
      const desde = Math.max(0, i - 60);
      salida.push({ personajeId: id, personaje: nombre, rol: m.rol, fragmento: (desde ? '…' : '') + m.texto.slice(desde, i + q.length + 80).replace(/\s+/g, ' ') + (i + q.length + 80 < m.texto.length ? '…' : '') });
      if (salida.length >= max) return salida;
    }
  }
  return salida;
}

// Conversación de un personaje como texto Markdown (para guardarla en un archivo).
function exportarConversacion(id) {
  const conv = leerConversacion(id);
  const p = buscarPersonaje(id);
  if (!conv) return null;
  const quien = p?.nombre || 'Asistente';
  const usuario = String(config.nombreUsuario || '').trim() || 'Tú';
  const lineas = [`# Conversación con ${quien}`, '', `Exportada el ${new Date().toLocaleString('es-MX')}.`, ''];
  for (const m of textoDeMensajes(conv.mensajes || [])) lineas.push(`**${m.rol === 'user' ? usuario : quien}:** ${m.texto}`, '');
  return lineas.join('\n');
}

function textoDeMensajes(mensajes) {
  const salida = [];
  for (const m of mensajes) {
    if (m.role === 'system') continue;
    if (typeof m.content === 'string') { salida.push({ rol: m.role, texto: m.content }); continue; }
    // Los bloques que empiezan con "<" son contexto añadido por la app
    // (<contexto>, <portapapeles>), no lo que escribió el usuario.
    const texto = m.content.filter(b => b.type === 'text' && !b.text.startsWith('<')).map(b => b.text).join('\n').trim();
    if (!texto) continue;
    if (m.role === 'user') salida.push({ rol: 'user', texto });
    else salida.push({ rol: 'assistant', texto: texto.replace(/^\s*\[[a-zñ]+\]\s*/i, '') });
  }
  return salida;
}

module.exports = {
  DATOS, DIR_PERSONAJES, DIR_CONVERSACIONES, EXPRESIONES,
  get config() { return config; },
  guardar, nuevoId, reemplazarConfig, ganchos, memoriaDe, esVideo,
  leerApiKey, guardarApiKey, leerClaveOpenAI, guardarClaveOpenAI, cifrar, descifrar,
  leerCredencialesChatGPT, guardarCredencialesChatGPT, borrarCredencialesChatGPT, obtenerHostIdChatGPT,
  buscarPersonaje, agregarPersonaje, eliminarPersonaje, sembrarIniciales, sembrarPrecargados, guardarImagen, borrarImagen, personajePublico, urlImagen,
  recordarDato, olvidarDato,
  agregarNota, marcarNota, borrarNota,
  obtenerConversacion, nuevaConversacion, recortarSiHaceFalta, guardarConversacion, borrarConversacion, borrarTodasLasConversaciones, historialVisible,
  buscarEnConversaciones, exportarConversacion, idsDeConversaciones,
};
