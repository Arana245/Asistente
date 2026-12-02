// Acciones sobre la computadora: captura de pantalla, portapapeles, abrir
// aplicaciones, sitios y búsquedas.

const { desktopCapturer, clipboard, shell, screen } = require('electron');
const { execFile, spawn } = require('child_process');

// ---------- Pantalla ----------

// Captura el monitor indicado, ocultando antes las ventanas del asistente.
// Devuelve { base64, ancho, alto } en JPEG, con el lado mayor ≤ 1568 px
// (el tamaño máximo que Claude aprovecha sin reescalar).
async function capturarPantalla(display, ventanasAOcultar = []) {
  const d = display || screen.getPrimaryDisplay();
  const escala = Math.min(1, 1568 / Math.max(d.size.width * d.scaleFactor, d.size.height * d.scaleFactor));
  const ancho = Math.round(d.size.width * d.scaleFactor * escala);
  const alto = Math.round(d.size.height * d.scaleFactor * escala);

  const visibles = ventanasAOcultar.filter(v => v && !v.isDestroyed() && v.isVisible());
  visibles.forEach(v => v.setOpacity(0));
  try {
    await new Promise(r => setTimeout(r, 120));
    const fuentes = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: ancho, height: alto } });
    const fuente = fuentes.find(f => String(f.display_id) === String(d.id)) || fuentes[0];
    if (!fuente) throw new Error('No se pudo capturar la pantalla.');
    return { base64: fuente.thumbnail.toJPEG(80).toString('base64'), ancho, alto };
  } finally {
    visibles.forEach(v => { if (!v.isDestroyed()) v.setOpacity(1); });
  }
}

// ---------- Portapapeles ----------

// En versiones recientes de Electron readText puede devolver una promesa.
async function leerPortapapeles() {
  const t = await clipboard.readText();
  return String(t ?? '').trim();
}

// ---------- Aplicaciones ----------

let cacheApps = null;
let cacheHora = 0;

// Lista de apps del menú Inicio (incluye las de la Microsoft Store).
function listarApps() {
  if (cacheApps && Date.now() - cacheHora < 10 * 60 * 1000) return Promise.resolve(cacheApps);
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'],
      { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        try {
          const lista = JSON.parse(stdout);
          cacheApps = (Array.isArray(lista) ? lista : [lista]).filter(a => a && a.Name && a.AppID);
          cacheHora = Date.now();
        } catch { cacheApps = cacheApps || []; }
        resolve(cacheApps);
      });
  });
}

const normalizar = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

async function abrirAplicacion(nombre) {
  const buscado = normalizar(String(nombre || ''));
  if (!buscado) throw new Error('Falta el nombre de la aplicación.');
  const apps = await listarApps();
  const puntuar = (a) => {
    const n = normalizar(a.Name);
    if (n === buscado) return 100;
    if (n.startsWith(buscado)) return 80;
    if (n.split(' ').includes(buscado)) return 70;
    if (n.includes(buscado)) return 50;
    if (buscado.includes(n) && n.length > 3) return 40;
    return 0;
  };
  const candidatos = apps.map(a => ({ a, p: puntuar(a) })).filter(x => x.p > 0).sort((x, y) => y.p - x.p || x.a.Name.length - y.a.Name.length);
  if (!candidatos.length) {
    return `No encontré una aplicación llamada "${nombre}" en el menú Inicio.`;
  }
  const elegida = candidatos[0].a;
  // explorer.exe shell:AppsFolder\<AppID> abre cualquier app del menú Inicio.
  spawn('explorer.exe', ['shell:AppsFolder\\' + elegida.AppID], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return `Abrí "${elegida.Name}".`;
}

function abrirSitio(url) {
  let u;
  try { u = new URL(String(url).trim().includes('://') ? String(url).trim() : 'https://' + String(url).trim()); }
  catch { throw new Error('La dirección no es válida.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Solo puedo abrir direcciones web (http o https).');
  shell.openExternal(u.href);
  return `Abrí ${u.href}`;
}

function buscarEnInternet(consulta) {
  const q = String(consulta || '').trim();
  if (!q) throw new Error('La búsqueda está vacía.');
  shell.openExternal('https://www.google.com/search?q=' + encodeURIComponent(q));
  return `Abrí la búsqueda de "${q}" en el navegador.`;
}

module.exports = { capturarPantalla, leerPortapapeles, abrirAplicacion, abrirSitio, buscarEnInternet, listarApps };
