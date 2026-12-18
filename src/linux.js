// Equivalentes para Linux de lo que en Windows hace el ayudante nativo
// (ayudante.exe) o PowerShell. Solo se usa cuando process.platform es 'linux'.
// - Rendimiento: CPU, memoria, disco y red desde /proc; uso de GPU AMD desde
//   /sys; temperaturas desde los sensores del kernel (/sys/class/hwmon), que
//   en Linux sí se pueden leer sin permisos especiales (incluida la del CPU).
// - Música y volumen: playerctl y pactl (PipeWire o PulseAudio).
// - Aplicaciones: los accesos .desktop del sistema, de flatpak y del usuario.
// - Inicio automático: ~/.config/autostart.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const leer = (ruta) => { try { return fs.readFileSync(ruta, 'utf8'); } catch { return ''; } };
const listar = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

// ---------- Rendimiento ----------

let previo = null; // { hora, cpu: {idle,total}, discos: {nombre: ticks}, red: {nombre: bytes} }

function muestraCpu() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  return { idle, total };
}

function memoria() {
  const t = leer('/proc/meminfo');
  const v = (k) => Number((new RegExp('^' + k + ':\\s+(\\d+)', 'm').exec(t) || [])[1]);
  const total = v('MemTotal'), libre = v('MemAvailable');
  return total && libre ? (1 - libre / total) * 100 : (1 - os.freemem() / os.totalmem()) * 100;
}

// Discos físicos (sin particiones): milisegundos ocupados (campo io_ticks).
function muestraDiscos() {
  const r = {};
  for (const l of leer('/proc/diskstats').split('\n')) {
    const c = l.trim().split(/\s+/);
    const nombre = c[2];
    if (!nombre || !/^(sd[a-z]+|nvme\d+n\d+|vd[a-z]+|mmcblk\d+)$/.test(nombre)) continue;
    r[nombre] = Number(c[12]) || 0;
  }
  return r;
}

// Interfaces de red (sin la local): bytes recibidos + enviados.
function muestraRed() {
  const r = {};
  for (const l of leer('/proc/net/dev').split('\n').slice(2)) {
    const [nombre, datos] = l.split(':');
    if (!datos || nombre.trim() === 'lo') continue;
    const c = datos.trim().split(/\s+/).map(Number);
    r[nombre.trim()] = (c[0] || 0) + (c[8] || 0);
  }
  return r;
}

// Uso de GPU: AMD lo expone en /sys; para NVIDIA se usa nvidia-smi si existe.
function usoGpuAmd() {
  let max = null;
  for (const card of listar('/sys/class/drm')) {
    if (!/^card\d+$/.test(card)) continue;
    const texto = leer(`/sys/class/drm/${card}/device/gpu_busy_percent`).trim();
    const v = Number(texto);
    if (texto && Number.isFinite(v)) max = Math.max(max ?? 0, v);
  }
  return max;
}

// NVIDIA: en vez de arrancar nvidia-smi en cada medida (cada 2 s, costoso),
// se deja uno abierto que informa solo cada 2 s (-lms) mientras el panel lo
// pida, y se cierra a los 10 s sin uso.
let hayNvidiaSmi = null;
let procesoNv = null, ultimaNv = null, usoNv = 0;
function nvidia() {
  usoNv = Date.now();
  if (hayNvidiaSmi === false) return null;
  if (!procesoNv) {
    const p = spawn('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits', '-lms', '2000'], { stdio: ['ignore', 'pipe', 'ignore'] });
    procesoNv = p;
    p.on('error', (e) => { if (e.code === 'ENOENT') hayNvidiaSmi = false; procesoNv = null; });
    p.on('exit', () => { if (procesoNv === p) procesoNv = null; });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      const l = d.trim().split('\n').pop();
      const [uso, temp] = l.split(',').map(x => Number(x.trim()));
      if (Number.isFinite(uso)) { hayNvidiaSmi = true; ultimaNv = { uso, temp }; }
    });
    const vigia = setInterval(() => {
      if (Date.now() - usoNv > 10000) { clearInterval(vigia); try { p.kill(); } catch { /* ya cerrado */ } if (procesoNv === p) procesoNv = null; ultimaNv = null; }
    }, 5000);
    vigia.unref?.();
  }
  return ultimaNv;
}

// Temperaturas de los sensores del kernel. Se toma el primer sensor de cada
// chip y se le pone un nombre entendible.
const NOMBRES_SENSOR = [
  [/^(k10temp|coretemp|zenpower|cpu_thermal|cpu-thermal|x86_pkg_temp)$/, 'CPU'],
  [/^(amdgpu|radeon|nouveau|i915)$/, 'GPU'],
  [/^nvme$/, 'Disco'],
  [/^(acpitz|pch_.*)$/, 'Placa'],
];
// Qué archivo leer de cada sensor se busca una vez por minuto; en cada
// medida solo se lee ese archivo.
let sensores = null, horaSensores = 0;
function buscarSensores() {
  const vistas = {};
  const r = [];
  for (const h of listar('/sys/class/hwmon')) {
    const base = `/sys/class/hwmon/${h}`;
    const chip = leer(`${base}/name`).trim();
    const nombre = (NOMBRES_SENSOR.find(([re]) => re.test(chip)) || [])[1];
    if (!nombre) continue;
    // Preferir el sensor del encapsulado (Tctl / Package / edge), si existe.
    let entrada = 'temp1_input';
    for (const f of listar(base)) {
      const m = /^temp(\d+)_label$/.exec(f);
      if (m && /^(Tctl|Tdie|Package id 0|edge|Composite)$/i.test(leer(`${base}/${f}`).trim())) { entrada = `temp${m[1]}_input`; break; }
    }
    vistas[nombre] = (vistas[nombre] || 0) + 1;
    r.push({ nombre: vistas[nombre] > 1 ? `${nombre} ${vistas[nombre]}` : nombre, ruta: `${base}/${entrada}` });
  }
  return r;
}
function temperaturas() {
  if (!sensores || Date.now() - horaSensores > 60000) { sensores = buscarSensores(); horaSensores = Date.now(); }
  const salida = [];
  for (const s of sensores) {
    const v = Number(leer(s.ruta).trim()) / 1000;
    if (Number.isFinite(v) && v > 0 && v < 130) salida.push({ nombre: s.nombre, valor: Math.round(v) });
  }
  return salida;
}

// Una medida completa (cada llamada compara con la anterior).
async function medir() {
  const ahora = Date.now();
  const cpu = muestraCpu(), discos = muestraDiscos(), red = muestraRed();
  const m = { cpu: 0, memoria: memoria(), disco: 0, red: 0, gpu: 0, temps: temperaturas(), hora: ahora };
  if (previo) {
    const seg = Math.max(0.5, (ahora - previo.hora) / 1000);
    m.cpu = Math.max(0, Math.min(100, (1 - (cpu.idle - previo.cpu.idle) / Math.max(1, cpu.total - previo.cpu.total)) * 100));
    for (const [d, ticks] of Object.entries(discos)) if (previo.discos[d] !== undefined) m.disco = Math.max(m.disco, Math.min(100, (ticks - previo.discos[d]) / (seg * 10)));
    for (const [i, bytes] of Object.entries(red)) {
      if (previo.red[i] === undefined) continue;
      const mbps = Number(leer(`/sys/class/net/${i}/speed`).trim());
      if (mbps > 0) m.red = Math.max(m.red, Math.min(100, ((bytes - previo.red[i]) * 8) / (seg * mbps * 1e6) * 100));
    }
  }
  previo = { hora: ahora, cpu, discos, red };
  const amd = usoGpuAmd();
  if (amd !== null) m.gpu = amd;
  const nv = nvidia();
  if (nv) {
    if (Number.isFinite(nv.uso)) m.gpu = Math.max(m.gpu, nv.uso);
    if (Number.isFinite(nv.temp) && !m.temps.some(t => t.nombre.startsWith('GPU'))) m.temps.push({ nombre: 'GPU', valor: nv.temp });
  }
  return m;
}

// ---------- Música y volumen ----------

function tecla(nombre, veces = 1) {
  const n = Math.max(1, Math.min(25, Math.round(veces) || 1));
  const playerctl = { play: 'play-pause', siguiente: 'next', anterior: 'previous', detener: 'stop' };
  if (playerctl[nombre]) { spawn('playerctl', [playerctl[nombre]], { stdio: 'ignore' }).on('error', () => {}); return; }
  const args = nombre === 'silenciar' ? ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']
    : ['set-sink-volume', '@DEFAULT_SINK@', `${nombre === 'subir' ? '+' : '-'}${2 * n}%`];
  spawn('pactl', args, { stdio: 'ignore' }).on('error', () => {});
}

// ---------- Aplicaciones (.desktop) ----------

const CARPETAS_APPS = [
  '/usr/share/applications', '/usr/local/share/applications',
  '/var/lib/flatpak/exports/share/applications',
  path.join(os.homedir(), '.local/share/applications'),
  path.join(os.homedir(), '.local/share/flatpak/exports/share/applications'),
];

function listarApps() {
  const apps = new Map();
  const idioma = (process.env.LANG || 'es').slice(0, 2);
  for (const dir of CARPETAS_APPS) {
    for (const f of listar(dir)) {
      if (!f.endsWith('.desktop')) continue;
      const texto = leer(path.join(dir, f));
      const entrada = (texto.split(/^\[/m).find(s => s.startsWith('Desktop Entry]')) || '');
      const campo = (k) => (new RegExp('^' + k.replace(/[[\]]/g, '\\$&') + '=(.*)$', 'm').exec(entrada) || [])[1];
      if (campo('Type') !== 'Application' || campo('NoDisplay') === 'true' || campo('Hidden') === 'true') continue;
      const nombre = campo(`Name[${idioma}]`) || campo('Name');
      if (nombre) apps.set(f, { Name: nombre, AppID: f.replace(/\.desktop$/, ''), ruta: path.join(dir, f) });
    }
  }
  return [...apps.values()];
}

function abrirApp(app) {
  // gtk-launch abre por id; si no está, gio launch abre el archivo .desktop.
  const p = spawn('gtk-launch', [app.AppID], { detached: true, stdio: 'ignore' });
  p.on('error', () => spawn('gio', ['launch', app.ruta], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref());
  p.unref();
}

// ---------- Inicio automático ----------

function inicioAutomatico(activo, ejecutable, args = []) {
  const dir = path.join(os.homedir(), '.config', 'autostart');
  const archivo = path.join(dir, 'asistente-escritorio.desktop');
  if (!activo) { try { fs.unlinkSync(archivo); } catch { /* no existía */ } return; }
  fs.mkdirSync(dir, { recursive: true });
  const comillas = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
  fs.writeFileSync(archivo, [
    '[Desktop Entry]', 'Type=Application', 'Name=Asistente',
    `Exec=${[ejecutable, ...args].map(comillas).join(' ')}`,
    'X-GNOME-Autostart-enabled=true', '',
  ].join('\n'));
}

// ---------- Hyprland ----------
// Con XWayland, el programa solo sabe dónde está el ratón cuando pasa por
// encima de una de sus ventanas, y los personajes dejan pasar los clics:
// nunca se enteraría de que el ratón está encima. Hyprland sí lo sabe y lo
// dice por su socket (lo mismo que `hyprctl cursorpos`).
const net = require('net');
const esHyprland = !!process.env.HYPRLAND_INSTANCE_SIGNATURE;

function socketHyprland() {
  const firma = process.env.HYPRLAND_INSTANCE_SIGNATURE;
  const candidatos = [
    process.env.ASISTENTE_HYPR_SOCKET, // (pruebas)
    process.env.XDG_RUNTIME_DIR && path.join(process.env.XDG_RUNTIME_DIR, 'hypr', firma, '.socket.sock'),
    path.join('/tmp/hypr', firma, '.socket.sock'),
  ].filter(Boolean);
  return candidatos.find(p => fs.existsSync(p)) || null;
}

let rutaSocket;
// Manda una orden al socket de Hyprland (lo mismo que `hyprctl <orden>`) y
// devuelve la respuesta en texto ('' si no se pudo).
function hyprctl(orden) {
  if (!esHyprland) return Promise.resolve('');
  if (rutaSocket === undefined) rutaSocket = socketHyprland();
  if (!rutaSocket) return Promise.resolve('');
  return new Promise((resolve) => {
    let texto = '';
    const s = net.createConnection(rutaSocket);
    const fin = () => { s.destroy(); resolve(texto); };
    s.setTimeout(800, fin);
    s.on('connect', () => s.write(orden));
    s.on('data', (d) => { texto += d; });
    s.on('end', fin);
    s.on('error', fin);
  });
}

async function cursorHyprland() {
  try { const { x, y } = JSON.parse(await hyprctl('j/cursorpos')); return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null; }
  catch { return null; }
}

// Ventanas de personaje que Hyprland conoce: { título: cliente }.
async function clientesPropios() {
  try {
    const r = {};
    for (const c of JSON.parse(await hyprctl('j/clients'))) if (c.title?.startsWith('asistente-personaje')) r[c.title] = c;
    return r;
  } catch { return {}; }
}

// Pone a un personaje como debe estar, sin depender de las reglas de
// hyprland.conf: flotando, fijo en todos los escritorios, sin borde, sombra,
// desenfoque ni atenuado, y en la posición y el tamaño exactos que pide la app.
// (Los nombres de las propiedades cambiaron entre versiones de Hyprland: se
// mandan las variantes conocidas; las que no existen se ignoran.)
const PROPIEDADES = [
  'noborder 1', 'forcenoborder 1', 'bordersize 0', 'rounding 0',
  'noblur 1', 'forcenoblur 1', 'noshadow 1', 'forcenoshadow 1',
  'nodim 1', 'forcenodim 1', 'noanim 1', 'forcenoanims 1',
];
// Lo que ya se sabe de cada ventana, para no pedirle a Hyprland la lista de
// todas las ventanas (j/clients) en cada movimiento: al arrastrar a un
// personaje eran decenas de consultas por segundo.
// título -> { address, floating, pinned, geo: 'x y w h', hora }
const conocidas = new Map();
const REVISAR_CADA = 15000; // cada tanto se vuelve a preguntar (por si el usuario la cambió)

async function acomodarEnHyprland(titulo, b) {
  if (!esHyprland) return false;
  let info = conocidas.get(titulo);
  if (!info || Date.now() - info.hora > REVISAR_CADA) {
    const c = (await clientesPropios())[titulo];
    if (!c) return false;
    const nueva = !info || info.address !== c.address;
    info = {
      address: c.address, floating: !!c.floating, pinned: !!c.pinned,
      geo: c.at && c.size ? `${c.at[0]} ${c.at[1]} ${c.size[0]} ${c.size[1]}` : '',
      hora: Date.now(), preparada: nueva ? false : info.preparada,
    };
    conocidas.set(titulo, info);
  }
  const dir = `address:${info.address}`;
  if (!info.preparada) {
    // Una sola vez por ventana y una por una: si una propiedad no existe en
    // esta versión de Hyprland, las demás igual se aplican.
    info.preparada = true;
    for (const p of PROPIEDADES) await hyprctl(`setprop ${dir} ${p}`);
  }
  const ordenes = [];
  if (!info.floating) { ordenes.push(`dispatch setfloating ${dir}`); info.floating = true; }
  if (!info.pinned) { ordenes.push(`dispatch pin ${dir}`); info.pinned = true; }
  const x = Math.round(b.x), y = Math.round(b.y), w = Math.round(b.width), h = Math.round(b.height);
  const geo = `${x} ${y} ${w} ${h}`;
  if (geo !== info.geo) {
    if (info.geo.split(' ').slice(2).join(' ') !== `${w} ${h}`) ordenes.push(`dispatch resizewindowpixel exact ${w} ${h},${dir}`);
    ordenes.push(`dispatch movewindowpixel exact ${x} ${y},${dir}`);
    info.geo = geo;
  }
  // Todo junto en una sola conexión (lo mismo que `hyprctl --batch`).
  if (ordenes.length) await hyprctl(ordenes.length === 1 ? ordenes[0] : '[[BATCH]]' + ordenes.join(';'));
  return true;
}

function olvidarEnHyprland(titulo) { conocidas.delete(titulo); }

module.exports = { medir, tecla, listarApps, abrirApp, inicioAutomatico, temperaturas, esHyprland, cursorHyprland, acomodarEnHyprland, olvidarEnHyprland, hyprctl };
