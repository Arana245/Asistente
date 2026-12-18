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

// Captura a resolución completa (para recortar una zona después).
async function capturarCompleta(display, ventanasAOcultar = []) {
  const d = display || screen.getPrimaryDisplay();
  const ancho = Math.round(d.size.width * d.scaleFactor), alto = Math.round(d.size.height * d.scaleFactor);
  const visibles = ventanasAOcultar.filter(v => v && !v.isDestroyed() && v.isVisible());
  visibles.forEach(v => v.setOpacity(0));
  try {
    await new Promise(r => setTimeout(r, 120));
    const fuentes = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: ancho, height: alto } });
    const fuente = fuentes.find(f => String(f.display_id) === String(d.id)) || fuentes[0];
    if (!fuente) throw new Error('No se pudo capturar la pantalla.');
    return fuente.thumbnail;
  } finally {
    visibles.forEach(v => { if (!v.isDestroyed()) v.setOpacity(1); });
  }
}

// Recorta un rectángulo (en proporciones 0–1 de la imagen) y lo reduce a ≤ 1568 px.
function recortar(imagen, { x, y, w, h }) {
  const t = imagen.getSize();
  const r = {
    x: Math.max(0, Math.round(x * t.width)), y: Math.max(0, Math.round(y * t.height)),
    width: Math.round(w * t.width), height: Math.round(h * t.height),
  };
  r.width = Math.min(r.width, t.width - r.x); r.height = Math.min(r.height, t.height - r.y);
  if (r.width < 8 || r.height < 8) throw new Error('La zona elegida es demasiado pequeña.');
  let img = imagen.crop(r);
  const escala = Math.min(1, 1568 / Math.max(r.width, r.height));
  if (escala < 1) img = img.resize({ width: Math.round(r.width * escala), height: Math.round(r.height * escala), quality: 'best' });
  const s = img.getSize();
  return { base64: img.toJPEG(85).toString('base64'), ancho: s.width, alto: s.height };
}

// ---------- Archivos soltados sobre el personaje ----------
// Se convierten en un bloque listo para la IA: imagen, PDF o texto.

const EXT_IMAGEN = /\.(png|jpe?g|webp|gif|bmp)$/i;
const EXT_TEXTO = /\.(txt|md|markdown|csv|tsv|json|xml|html?|css|js|mjs|ts|tsx|jsx|py|java|c|cpp|h|cs|go|rs|rb|php|sql|ps1|sh|bat|ini|cfg|conf|toml|yaml|yml|log|srt|vtt)$/i;
const MAX_PDF = 20 * 1024 * 1024;
const MAX_TEXTO = 200 * 1024;

async function prepararArchivo(ruta) {
  const fs = require('fs');
  const path = require('path');
  const nombre = path.basename(ruta);
  const st = await fs.promises.stat(ruta).catch(() => null);
  if (!st?.isFile()) throw new Error(`"${nombre}" no es un archivo.`);
  if (EXT_IMAGEN.test(nombre)) {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromPath(ruta);
    if (img.isEmpty()) throw new Error(`No pude leer la imagen "${nombre}".`);
    const t = img.getSize();
    const escala = Math.min(1, 1568 / Math.max(t.width, t.height));
    if (escala < 1) img = img.resize({ width: Math.round(t.width * escala), height: Math.round(t.height * escala), quality: 'best' });
    return { tipo: 'imagen', nombre, bloque: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img.toJPEG(85).toString('base64') } }, miniatura: img.resize({ height: 56 }).toDataURL() };
  }
  if (/\.pdf$/i.test(nombre)) {
    if (st.size > MAX_PDF) throw new Error(`"${nombre}" es muy grande (máximo 20 MB).`);
    const data = (await fs.promises.readFile(ruta)).toString('base64');
    return { tipo: 'pdf', nombre, bloque: { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data }, title: nombre.slice(0, 200) } };
  }
  if (EXT_TEXTO.test(nombre)) {
    const buf = await fs.promises.readFile(ruta);
    const texto = buf.subarray(0, MAX_TEXTO).toString('utf8');
    const recortado = buf.length > MAX_TEXTO ? '\n[… archivo recortado por tamaño]' : '';
    return { tipo: 'texto', nombre, bloque: { type: 'text', text: `<archivo nombre="${nombre.replace(/"/g, '')}">\n${texto}${recortado}\n</archivo>` } };
  }
  throw new Error(`Todavía no sé leer archivos como "${nombre}". Puedo con imágenes, PDF y archivos de texto.`);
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
  if (process.platform === 'linux') {
    // En Linux: los accesos .desktop del sistema, de flatpak y del usuario.
    cacheApps = require('./linux').listarApps();
    cacheHora = Date.now();
    return Promise.resolve(cacheApps);
  }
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
    return `No encontré una aplicación llamada "${nombre}" en ${process.platform === 'linux' ? 'tus aplicaciones' : 'el menú Inicio'}.`;
  }
  const elegida = candidatos[0].a;
  if (process.platform === 'linux') { require('./linux').abrirApp(elegida); return `Abrí "${elegida.Name}".`; }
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

module.exports = { capturarPantalla, capturarCompleta, recortar, prepararArchivo, leerPortapapeles, abrirAplicacion, abrirSitio, buscarEnInternet, listarApps };
