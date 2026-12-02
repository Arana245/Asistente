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

function ruta() {
  const r = app.isPackaged
    ? path.join(process.resourcesPath, 'ayudante.exe')
    : path.join(__dirname, '..', 'nativo', 'ayudante.exe');
  return fs.existsSync(r) ? r : null;
}

function iniciar(fn) {
  alCambio = fn || alCambio;
  const exe = ruta();
  if (!exe) { console.warn('Ayudante nativo no disponible.'); return; }
  proceso = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  if (interesados.size) proceso.stdin.write('medir:1\n');
  let resto = '';
  proceso.stdout.setEncoding('utf8');
  proceso.stdout.on('data', (d) => {
    resto += d;
    const lineas = resto.split(/\r?\n/);
    resto = lineas.pop();
    for (const l of lineas) {
      if (l.startsWith('medidas:')) {
        const [cpu, memoria, disco, red, gpu] = l.slice(8).split(';').map(Number);
        ultimasMedidas = { cpu, memoria, disco, red, gpu, hora: Date.now() };
        alMedidas(ultimasMedidas);
        continue;
      }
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
}

// Una lectura puntual (para la IA): espera a que llegue una medida nueva.
async function medidaActual() {
  if (!proceso) throw new Error('El medidor de rendimiento no está disponible.');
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

function detener() { reintentos = 99; try { proceso?.stdin.end(); } catch { /* ya cerrado */ } }

module.exports = {
  iniciar, tecla, detener, medir, medidaActual,
  alMedidas: (fn) => { alMedidas = fn; },
  disponible: () => !!proceso,
  pantallaCompleta: () => pantallaCompleta,
};
