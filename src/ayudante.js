// Comunicación con el ayudante nativo (nativo/ayudante.exe): detección de
// pantalla completa y teclas multimedia. Si no está disponible, la pantalla
// completa no se detecta y las teclas usan PowerShell como respaldo.
const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');

let proceso = null;
let alCambio = () => {};
let pantallaCompleta = false;
let reintentos = 0;
let alMedidas = () => {};
let ultimasMedidas = null;
const interesados = new Set(); // quién necesita medidas ('panel', 'herramienta'…)
const interesadosFoco = new Set(); // quién necesita saber la ventana activa ('enfoque', 'ventanas')
let alVentana = () => {};
let alRect = () => {};
let esperandoCopia = null;
let ventanaActiva = null;

// En Linux no hay ayudante.exe: el rendimiento y las teclas multimedia se
// resuelven con ./linux (lee /proc y /sys; usa playerctl y pactl).
const LINUX = process.platform === 'linux';
let temporizadorLinux = null;
function actualizarMedidorLinux() {
  if (!LINUX) return;
  if (interesados.size && !temporizadorLinux) {
    const linux = require('./linux');
    const tic = () => linux.medir().then(m => { ultimasMedidas = m; alMedidas(m); }).catch(e => console.warn('Medidas:', e.message));
    tic();
    temporizadorLinux = setInterval(tic, 2000);
  } else if (!interesados.size && temporizadorLinux) { clearInterval(temporizadorLinux); temporizadorLinux = null; }
}

// "ventana:<hwnd>|<programa>|<l,t,r,b>|<max>|<título>" → objeto
function leerVentana(l) {
  const partes = l.slice(8).split('|');
  const [izq, arr, der, abj] = (partes[2] || '0,0,0,0').split(',').map(Number);
  return { hwnd: Number(partes[0]), programa: partes[1] || '', rect: { x: izq, y: arr, width: der - izq, height: abj - arr }, maximizada: partes[3] === '1', titulo: partes.slice(4).join('|') };
}

function ruta() {
  const r = app.isPackaged
    ? path.join(process.resourcesPath, 'ayudante.exe')
    : path.join(__dirname, '..', 'nativo', 'ayudante.exe');
  return fs.existsSync(r) ? r : null;
}

function iniciar(fn) {
  alCambio = fn || alCambio;
  if (LINUX) return; // en Linux se usa ./linux (no hay ayudante.exe)
  const exe = ruta();
  if (!exe) { console.warn('Ayudante nativo no disponible.'); return; }
  proceso = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  if (interesados.size) proceso.stdin.write('medir:1\n');
  if (interesadosFoco.size) proceso.stdin.write('foco:1\n');
  let resto = '';
  proceso.stdout.setEncoding('utf8');
  proceso.stdout.on('data', (d) => {
    resto += d;
    const lineas = resto.split(/\r?\n/);
    resto = lineas.pop();
    for (const l of lineas) {
      if (l.startsWith('medidas:')) {
        const [cpu, memoria, disco, red, gpu] = l.slice(8).split(';').map(Number);
        // Se avisa al llegar la línea de temperaturas, que viene justo después.
        ultimasMedidas = { cpu, memoria, disco, red, gpu, temps: ultimasMedidas?.temps || [], hora: Date.now() };
        continue;
      }
      if (l.startsWith('temps:')) {
        // "temps:GPU=48;Placa=35" → [{ nombre: 'GPU', valor: 48 }, …]
        const temps = l.slice(6).split(';').filter(Boolean).map(p => { const [nombre, v] = p.split('='); return { nombre, valor: Number(v) }; }).filter(t => Number.isFinite(t.valor));
        if (ultimasMedidas) { ultimasMedidas.temps = temps; alMedidas(ultimasMedidas); }
        continue;
      }
      if (l.startsWith('ventana:')) { ventanaActiva = leerVentana(l); try { alVentana(ventanaActiva); } catch (e) { console.warn('Ventana activa:', e.message); } continue; }
      if (l.startsWith('rect:')) {
        const [h, r, estado] = l.slice(5).split('|');
        const [izq, arr, der, abj] = r.split(',').map(Number);
        try { alRect({ hwnd: Number(h), rect: { x: izq, y: arr, width: der - izq, height: abj - arr }, estado }); } catch (e) { console.warn('Seguir ventana:', e.message); }
        continue;
      }
      if (l === 'copiado') { esperandoCopia?.(); esperandoCopia = null; continue; }
      const m = /^pantalla:(\d+)/.exec(l);
      if (!m) continue;
      const activo = m[1] !== '0';
      if (activo !== pantallaCompleta) { pantallaCompleta = activo; alCambio(activo); }
    }
  });
  proceso.on('exit', () => {
    proceso = null;
    if (pantallaCompleta) { pantallaCompleta = false; alCambio(false); }
    // Si se cerró inesperadamente, se reintenta pocas veces.
    if (reintentos++ < 3) setTimeout(() => iniciar(), 10000);
  });
}

const TECLAS = new Set(['play', 'siguiente', 'anterior', 'detener', 'subir', 'bajar', 'silenciar']);
// Códigos de las mismas teclas para el respaldo con PowerShell.
const CARACTER = { play: 179, siguiente: 176, anterior: 177, detener: 178, subir: 175, bajar: 174, silenciar: 173 };

function tecla(nombre, veces = 1) {
  if (!TECLAS.has(nombre)) throw new Error('Tecla no válida.');
  const n = Math.max(1, Math.min(25, Math.round(veces) || 1));
  if (LINUX) { require('./linux').tecla(nombre, n); return; }
  if (proceso?.stdin.writable) {
    proceso.stdin.write(`${nombre}\n`.repeat(n));
    return;
  }
  const keys = `[char]${CARACTER[nombre]}`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$w = New-Object -ComObject WScript.Shell; 1..${n} | ForEach-Object { $w.SendKeys(${keys}) }`], { windowsHide: true });
}

// Uso de la PC: el ayudante solo mide mientras alguien lo pide.
function medir(quien, activo) {
  const antes = interesados.size;
  if (activo) interesados.add(quien); else interesados.delete(quien);
  if (!!antes !== !!interesados.size && proceso?.stdin.writable) proceso.stdin.write(interesados.size ? 'medir:1\n' : 'medir:0\n');
  actualizarMedidorLinux();
}

// Una lectura puntual (para la IA): espera a que llegue una medida nueva.
async function medidaActual() {
  if (!proceso && !LINUX) throw new Error('El medidor de rendimiento no está disponible.');
  if (ultimasMedidas && Date.now() - ultimasMedidas.hora < 3000) return ultimasMedidas;
  medir('consulta', true);
  const desde = Date.now();
  try {
    while (Date.now() - desde < 9000) {
      await new Promise(r => setTimeout(r, 300));
      if (ultimasMedidas && ultimasMedidas.hora > desde + 1500) return ultimasMedidas;
    }
    throw new Error('No se pudo medir el rendimiento.');
  } finally { medir('consulta', false); }
}

// Ventana activa: el ayudante solo la vigila mientras alguien la necesita.
function foco(quien, activo) {
  const antes = interesadosFoco.size;
  if (activo) interesadosFoco.add(quien); else interesadosFoco.delete(quien);
  if (!!antes !== !!interesadosFoco.size && proceso?.stdin.writable) proceso.stdin.write(interesadosFoco.size ? 'foco:1\n' : 'foco:0\n');
  if (!interesadosFoco.size) ventanaActiva = null;
}

// Sigue una ventana (0 = dejar de seguir).
function seguir(hwnd) { if (proceso?.stdin.writable) proceso.stdin.write(`seguir:${Math.trunc(Number(hwnd)) || 0}\n`); }

// Copia la selección del programa activo (pulsa Ctrl+C cuando sueltas el atajo).
function copiarSeleccion() {
  if (!proceso?.stdin.writable) return Promise.reject(new Error('El ayudante nativo no está disponible.'));
  return new Promise((resolve) => {
    const t = setTimeout(() => { esperandoCopia = null; resolve(); }, 2500);
    esperandoCopia = () => { clearTimeout(t); resolve(); };
    proceso.stdin.write('copiar\n');
  });
}

function detener() { reintentos = 99; try { proceso?.stdin.end(); } catch { /* ya cerrado */ } }

module.exports = {
  iniciar, tecla, detener, medir, medidaActual, foco, seguir, copiarSeleccion,
  alMedidas: (fn) => { alMedidas = fn; },
  alVentana: (fn) => { alVentana = fn; },
  alRect: (fn) => { alRect = fn; },
  ventanaActiva: () => ventanaActiva,
  disponible: () => !!proceso || LINUX,
  pantallaCompleta: () => pantallaCompleta,
};
