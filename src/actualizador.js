// Actualizaciones automáticas desde las versiones publicadas en GitHub
// (github.com/Arana245/Asistente/releases). Revisa al arrancar y cada 6
// horas; descarga en segundo plano y se instala al cerrar el asistente.
// Solo funciona en la versión instalada (no en modo desarrollo).
// En Linux (paquete de Arch) no se instala sola: avisa de la versión nueva y
// la instala el comando `asistente-actualizar` (se abre en una terminal).
const { app } = require('electron');
const datos = require('./datos');

let actualizador = null;
let hooks = null;
let temporizador = null;
const estado = { fase: 'inactivo', version: '', error: '' }; // inactivo|buscando|descargando|lista|al-dia|error

function cambiar(cambios) { Object.assign(estado, cambios); hooks?.cambio?.(); }

function cargar() {
  if (actualizador) return actualizador;
  // Se carga solo cuando hace falta (ahorra memoria al arrancar).
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  autoUpdater.on('checking-for-update', () => cambiar({ fase: 'buscando', error: '' }));
  autoUpdater.on('update-not-available', () => cambiar({ fase: 'al-dia' }));
  autoUpdater.on('update-available', (i) => cambiar({ fase: 'descargando', version: i.version }));
  autoUpdater.on('update-downloaded', (i) => {
    cambiar({ fase: 'lista', version: i.version });
    hooks?.lista?.(i.version);
  });
  autoUpdater.on('error', (e) => cambiar({ fase: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }));
  actualizador = autoUpdater;
  return actualizador;
}

const LINUX = process.platform === 'linux';
const REPO = 'Arana245/Asistente';

// "1.10.0" > "1.9.2"
function esMasNueva(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

// La última versión publicada (sigue la redirección de /releases/latest; no
// usa la API de GitHub, que tiene límite de consultas).
async function buscarLinux() {
  cambiar({ fase: 'buscando', error: '' });
  try {
    const r = await fetch(`https://github.com/${REPO}/releases/latest`, { method: 'HEAD', redirect: 'follow' });
    const version = (/\/tag\/v?([\d.]+)$/.exec(r.url) || [])[1];
    if (!version) throw new Error('No encontré la última versión en GitHub.');
    if (esMasNueva(version, app.getVersion())) {
      const avisar = estado.version !== version || estado.fase !== 'lista';
      cambiar({ fase: 'lista', version });
      if (avisar) hooks?.lista?.(version);
    } else cambiar({ fase: 'al-dia' });
  } catch (e) { cambiar({ fase: 'error', error: String(e?.message || e).slice(0, 200) }); }
  return estado;
}

// Abre una terminal con `asistente-actualizar` (la primera que exista).
function abrirTerminalActualizar() {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const existe = (p) => (process.env.PATH || '').split(':').some(d => d && fs.existsSync(path.join(d, p)));
  const orden = ['asistente-actualizar'];
  const terminales = [
    process.env.TERMINAL && [process.env.TERMINAL, '-e', ...orden],
    ['kitty', ...orden], ['foot', ...orden], ['alacritty', '-e', ...orden], ['wezterm', 'start', '--', ...orden],
    ['ghostty', '-e', ...orden], ['gnome-terminal', '--', ...orden], ['konsole', '-e', ...orden], ['xterm', '-e', ...orden],
  ].filter(Boolean);
  const t = terminales.find(([exe]) => existe(exe));
  if (!t) return false;
  spawn(t[0], t.slice(1), { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  return true;
}

async function buscar() {
  if (!app.isPackaged) { cambiar({ fase: 'error', error: 'Las actualizaciones solo funcionan en la versión instalada.' }); return estado; }
  if (LINUX) return buscarLinux();
  try { await cargar().checkForUpdates(); } catch (e) { cambiar({ fase: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }); }
  return estado;
}

function programar() {
  clearTimeout(temporizador);
  if (!datos.config.actualizaciones?.auto || !app.isPackaged) return;
  temporizador = setTimeout(() => buscar().finally(programar), 6 * 3600000);
}

function iniciar(g) {
  hooks = g;
  if (!datos.config.actualizaciones?.auto || !app.isPackaged) return;
  // Primera revisión tras 2 minutos para no competir con el arranque.
  temporizador = setTimeout(() => buscar().finally(programar), 2 * 60000);
}

function instalarAhora() {
  if (estado.fase !== 'lista') return;
  if (LINUX) { if (!abrirTerminalActualizar()) cambiar({ error: 'Abre una terminal y ejecuta: asistente-actualizar' }); return; }
  cargar().quitAndInstall(true, true);
}

module.exports = { esMasNueva, iniciar, programar, buscar, instalarAhora, estado: () => ({ ...estado, actual: app.getVersion() }) };
