// Actualizaciones automáticas desde las versiones publicadas en GitHub
// (github.com/Arana245/Asistente/releases). Revisa al arrancar y cada 6
// horas; descarga en segundo plano y se instala al cerrar el asistente.
// Solo funciona en la versión instalada (no en modo desarrollo).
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

async function buscar() {
  if (!app.isPackaged) { cambiar({ fase: 'error', error: 'Las actualizaciones solo funcionan en la versión instalada.' }); return estado; }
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

function instalarAhora() { if (estado.fase === 'lista') cargar().quitAndInstall(true, true); }

module.exports = { iniciar, programar, buscar, instalarAhora, estado: () => ({ ...estado, actual: app.getVersion() }) };
