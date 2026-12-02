// Simula el módulo "electron" para probar la lógica sin abrir ventanas.
// Todo se guarda en una carpeta temporal: nunca toca tus datos reales.
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'asistente-pruebas-'));
const nada = () => {};

const electron = {
  app: { getPath: () => DIR, isPackaged: false, getVersion: () => '0.0.0-prueba', on: nada },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (t) => Buffer.from('cifrado:' + t),
    decryptString: (b) => b.toString().replace(/^cifrado:/, ''),
  },
  powerMonitor: { getSystemIdleTime: () => 0, on: nada },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getAllDisplays: () => [] },
  shell: { openPath: async () => '', openExternal: nada, showItemInFolder: nada },
  clipboard: { readText: () => '' },
  dialog: { showMessageBox: async () => ({ response: 1 }) },
  desktopCapturer: { getSources: async () => [] },
};

const resolverOriginal = Module._resolveFilename;
Module._resolveFilename = function (pedido, ...resto) {
  if (pedido === 'electron') return 'electron';
  return resolverOriginal.call(this, pedido, ...resto);
};
require.cache.electron = { id: 'electron', filename: 'electron', loaded: true, exports: electron };

module.exports = { DIR, electron };
