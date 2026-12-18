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
// Dónde está el socket de Hyprland. Normalmente lo dice la variable
// HYPRLAND_INSTANCE_SIGNATURE, pero si la app la abre algo que no la pasa
// (un inicio automático, un lanzador…) falta: entonces se busca la sesión de
// Hyprland más reciente en /run/user/<uid>/hypr (o /tmp/hypr).
function socketHyprland() {
  const firma = process.env.HYPRLAND_INSTANCE_SIGNATURE;
  const runtime = process.env.XDG_RUNTIME_DIR || (typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : null);
  const candidatos = [process.env.ASISTENTE_HYPR_SOCKET]; // (pruebas)
  if (firma) candidatos.push(runtime && path.join(runtime, 'hypr', firma, '.socket.sock'), path.join('/tmp/hypr', firma, '.socket.sock'));
  const directo = candidatos.filter(Boolean).find(p => fs.existsSync(p));
  if (directo) return directo;
  for (const base of [runtime && path.join(runtime, 'hypr'), '/tmp/hypr'].filter(Boolean)) {
    const sesiones = listar(base)
      .map(d => path.join(base, d, '.socket.sock'))
      .filter(p => fs.existsSync(p))
      .map(p => { try { return { p, hora: fs.statSync(path.dirname(p)).mtimeMs }; } catch { return null; } })
      .filter(Boolean)
      .sort((a, b) => b.hora - a.hora);
    if (sesiones.length) return sesiones[0].p;
  }
  return null;
}

const esHyprland = process.platform === 'linux' || process.env.ASISTENTE_HYPR_SOCKET
  ? !!process.env.HYPRLAND_INSTANCE_SIGNATURE || !!socketHyprland()
  : false;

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

// Hyprland 0.55 y posteriores reciben las órdenes en Lua
// ("dispatch hl.dsp.window.move({ … })"); las versiones anteriores, en texto
// ("dispatch movewindowpixel exact …"). Se empieza con texto y, si Hyprland
// responde con un error de Lua, se cambia a Lua y se recuerda. Para cada orden
// hay varias formas posibles (la documentación de Lua todavía cambia): se usa
// la primera que Hyprland acepte ("ok") y se recuerda cuál fue.
let sintaxis = 'texto';
const esOk = (r) => /^\s*ok\b/i.test(r);
const esErrorLua = (r) => /hl\.dispatch|expected near|in lua/i.test(r);

// Sin borde, sombra, desenfoque ni atenuado. Los nombres cambiaron entre
// versiones: se mandan las variantes conocidas y se ignoran las que no existan.
const PROPIEDADES = [
  'noborder 1', 'forcenoborder 1', 'bordersize 0', 'rounding 0',
  'noblur 1', 'forcenoblur 1', 'noshadow 1', 'forcenoshadow 1',
  'nodim 1', 'forcenodim 1', 'noanim 1', 'forcenoanims 1',
];
const PROPIEDADES_LUA = [['border_size', '0'], ['rounding', '0'], ['no_blur', 'true'], ['no_shadow', 'true'], ['no_dim', 'true'], ['no_anim', 'true']];
const ACCIONES_LUA = ['set', 'enable', 'on']; // "fijar" sin alternar (según la versión)

const FORMAS = {
  texto: {
    flotar: (w) => [`dispatch setfloating ${w}`],
    fijar: (w) => [`dispatch pin ${w}`], // alterna: solo se manda si no está fijo
    tamano: (w, a, h) => [`dispatch resizewindowpixel exact ${a} ${h},${w}`],
    mover: (w, x, y) => [`dispatch movewindowpixel exact ${x} ${y},${w}`],
    propiedades: (w) => PROPIEDADES.map(p => `setprop ${w} ${p}`),
  },
  lua: {
    flotar: (w) => ACCIONES_LUA.map(a => `dispatch hl.dsp.window.float({ action = "${a}", window = "${w}" })`),
    fijar: (w) => ACCIONES_LUA.map(a => `dispatch hl.dsp.window.pin({ action = "${a}", window = "${w}" })`),
    tamano: (w, a, h) => [`dispatch hl.dsp.window.resize({ x = ${a}, y = ${h}, relative = false, window = "${w}" })`],
    mover: (w, x, y) => [`dispatch hl.dsp.window.move({ x = ${x}, y = ${y}, relative = false, window = "${w}" })`],
    propiedades: (w) => PROPIEDADES_LUA.flatMap(([p, v]) => [
      `dispatch hl.dsp.window.set_prop({ window = "${w}", prop = "${p}", value = ${v} })`,
      `dispatch hl.dsp.set_prop({ window = "${w}", prop = "${p}", value = ${v} })`,
    ]),
  },
};
const elegida = { texto: {}, lua: {} }; // operación -> índice de la forma que funcionó

// Manda una orden probando sus formas; true si Hyprland la aceptó.
async function ordenar(op, ...args) {
  const formas = FORMAS[sintaxis][op](...args);
  const desde = elegida[sintaxis][op] ?? 0;
  for (let i = desde; i < formas.length; i++) {
    const r = await hyprctl(formas[i]);
    if (esOk(r)) { elegida[sintaxis][op] = i; return true; }
    if (sintaxis === 'texto' && esErrorLua(r)) { sintaxis = 'lua'; return ordenar(op, ...args); }
  }
  return false;
}
// Las propiedades: todas las variantes, sin importar cuáles fallen.
async function ponerPropiedades(w) {
  for (const o of FORMAS[sintaxis].propiedades(w)) {
    const r = await hyprctl(o);
    if (sintaxis === 'texto' && esErrorLua(r)) { sintaxis = 'lua'; return ponerPropiedades(w); }
  }
}

// Lo que ya se sabe de cada ventana, para no pedirle a Hyprland la lista de
// todas las ventanas (j/clients) en cada movimiento: al arrastrar a un
// personaje eran decenas de consultas por segundo.
// título -> { address, floating, pinned, geo: 'x y w h', hora, preparada }
const conocidas = new Map();
const REVISAR_CADA = 15000; // cada tanto se vuelve a preguntar (por si el usuario la cambió)

// Pone a un personaje como debe estar, sin depender de las reglas de la
// configuración de Hyprland: flotando, fijo en todos los escritorios, sin
// borde ni efectos, y en la posición y el tamaño exactos que pide la app.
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
  const w = `address:${info.address}`;
  if (!info.floating && await ordenar('flotar', w)) info.floating = true;
  if (!info.pinned && await ordenar('fijar', w)) info.pinned = true;
  if (!info.preparada) { info.preparada = true; await ponerPropiedades(w); }
  const x = Math.round(b.x), y = Math.round(b.y), ancho = Math.round(b.width), alto = Math.round(b.height);
  const geo = `${x} ${y} ${ancho} ${alto}`;
  if (geo !== info.geo) {
    if (info.geo.split(' ').slice(2).join(' ') !== `${ancho} ${alto}`) await ordenar('tamano', w, ancho, alto);
    await ordenar('mover', w, x, y);
    info.geo = geo;
  }
  return true;
}

function olvidarEnHyprland(titulo) { conocidas.delete(titulo); }

const sintaxisHyprland = () => sintaxis; // (para pruebas y diagnóstico)

module.exports = { socketHyprland, sintaxisHyprland, medir, tecla, listarApps, abrirApp, inicioAutomatico, temperaturas, esHyprland, cursorHyprland, acomodarEnHyprland, olvidarEnHyprland, hyprctl };
