// Archivos y carpetas: abrir carpetas conocidas, buscar archivos por nombre,
// abrir un archivo y ordenar Descargas (siempre con confirmación y con
// opción de deshacer).
const { app, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const datos = require('./datos');

const CARPETAS = {
  descargas: 'downloads', documentos: 'documents', escritorio: 'desktop',
  imagenes: 'pictures', musica: 'music', videos: 'videos', inicio: 'home',
};
const normal = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

const ALIAS = { fotos: 'imagenes', downloads: 'descargas', desktop: 'escritorio', documents: 'documentos', pictures: 'imagenes', music: 'musica', canciones: 'musica', peliculas: 'videos', usuario: 'inicio' };

function rutaCarpeta(nombre) {
  let n = normal(nombre).replace(/^(mi|mis|la|las|el|los)\s+/, '').replace(/^carpeta( de)?\s+/, '');
  n = ALIAS[n] || n;
  const clave = Object.keys(CARPETAS).find(k => n === k || n.startsWith(k.slice(0, 5)));
  if (clave) return app.getPath(CARPETAS[clave]);
  // Ruta completa escrita por el usuario.
  if (path.isAbsolute(String(nombre))) return path.normalize(String(nombre));
  return null;
}

async function abrirCarpeta(nombre) {
  const ruta = rutaCarpeta(nombre);
  if (!ruta) return `No sé qué carpeta es "${nombre}". Puedo abrir Descargas, Documentos, Escritorio, Imágenes, Música, Videos o una ruta completa.`;
  const st = await fs.promises.stat(ruta).catch(() => null);
  if (!st?.isDirectory()) return `No existe la carpeta ${ruta}.`;
  const error = await shell.openPath(ruta);
  return error ? `No pude abrir la carpeta: ${error}` : `Abrí la carpeta ${ruta}.`;
}

// Carpetas que no vale la pena revisar (pesadas o del sistema).
const OMITIR = new Set(['node_modules', '.git', 'appdata', '$recycle.bin', 'windows', 'program files', 'program files (x86)', '.cache', '.vscode', '__pycache__']);

// Búsqueda por nombre en las carpetas del usuario, con límites de tiempo,
// profundidad y cantidad para no cargar la PC.
async function buscarArchivos(texto, carpeta) {
  const palabras = normal(texto).split(/\s+/).filter(Boolean);
  if (!palabras.length) throw new Error('Falta qué buscar.');
  const raices = carpeta ? [rutaCarpeta(carpeta)].filter(Boolean)
    : ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'].map(k => app.getPath(k));
  const onedrive = process.env.OneDrive;
  if (!carpeta && onedrive && !raices.some(r => r.startsWith(onedrive))) raices.push(onedrive);
  const fin = Date.now() + 6000;
  const resultados = [];
  let revisados = 0;
  const vistos = new Set();

  async function recorrer(dir, profundidad) {
    if (profundidad > 7 || Date.now() > fin || revisados > 60000 || resultados.length >= 60) return;
    const real = path.resolve(dir).toLowerCase();
    if (vistos.has(real)) return;
    vistos.add(real);
    let entradas;
    try { entradas = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    const subcarpetas = [];
    for (const e of entradas) {
      revisados++;
      const nombre = normal(e.name);
      if (e.isDirectory()) {
        if (!OMITIR.has(nombre) && !nombre.startsWith('.')) subcarpetas.push(path.join(dir, e.name));
        if (palabras.every(p => nombre.includes(p))) resultados.push({ ruta: path.join(dir, e.name), carpeta: true });
      } else if (palabras.every(p => nombre.includes(p))) {
        resultados.push({ ruta: path.join(dir, e.name), carpeta: false });
      }
    }
    for (const s of subcarpetas) await recorrer(s, profundidad + 1);
  }
  for (const r of raices) await recorrer(r, 0);

  // Más recientes primero.
  const conInfo = await Promise.all(resultados.slice(0, 60).map(async (r) => {
    const st = await fs.promises.stat(r.ruta).catch(() => null);
    return st ? { ...r, fecha: st.mtimeMs, tamano: st.size } : null;
  }));
  const lista = conInfo.filter(Boolean).sort((a, b) => b.fecha - a.fecha).slice(0, 20);
  if (!lista.length) return `No encontré archivos con "${texto}"${Date.now() > fin ? ' (la búsqueda se detuvo por tiempo; prueba indicando la carpeta)' : ''}.`;
  const tam = (b) => b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`;
  return 'Encontré:\n' + lista.map(r => `- ${r.carpeta ? '📁' : '📄'} ${r.ruta} (${new Date(r.fecha).toLocaleDateString('es-MX')}${r.carpeta ? '' : ', ' + tam(r.tamano)})`).join('\n');
}

// Extensiones que ejecutan programas: no se abren desde aquí (las apps se
// abren con abrir_aplicacion). Evita que un texto malicioso lance algo.
const PELIGROSAS = /\.(exe|msi|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|reg|jar|cpl|msc|pif|application|appref-ms|url)$/i;

async function abrirArchivo(ruta) {
  const r = path.normalize(String(ruta || ''));
  if (!path.isAbsolute(r)) throw new Error('Necesito la ruta completa del archivo (búscalo primero con buscar_archivos).');
  if (PELIGROSAS.test(r)) return 'Por seguridad no abro programas ni accesos directos desde aquí. Si es una aplicación, pídeme abrirla por su nombre.';
  const st = await fs.promises.stat(r).catch(() => null);
  if (!st) return `No existe ${r}.`;
  const error = await shell.openPath(r);
  return error ? `No pude abrirlo: ${error}` : `Abrí ${path.basename(r)}.`;
}

// ---------- Ordenar Descargas ----------

const CATEGORIAS = [
  ['Imágenes', /\.(jpe?g|png|gif|webp|bmp|heic|svg|tiff?|ico|avif)$/i],
  ['Videos', /\.(mp4|mkv|mov|avi|wmv|webm|m4v|flv)$/i],
  ['Música', /\.(mp3|wav|flac|m4a|aac|ogg|wma|opus)$/i],
  ['Documentos', /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|rtf|csv|md|epub)$/i],
  ['Comprimidos', /\.(zip|rar|7z|tar|gz|bz2|xz|iso)$/i],
  ['Instaladores', /\.(exe|msi|msix|appx|appxbundle)$/i],
];
const INCOMPLETOS = /\.(crdownload|part|partial|tmp|download|opdownload)$/i;

async function planDescargas() {
  const dir = app.getPath('downloads');
  const entradas = await fs.promises.readdir(dir, { withFileTypes: true });
  const plan = [];
  const nombresCategorias = new Set([...CATEGORIAS.map(c => c[0]), 'Otros']);
  for (const e of entradas) {
    if (!e.isFile() || INCOMPLETOS.test(e.name) || e.name.startsWith('.') || /^desktop\.ini$/i.test(e.name)) continue;
    const origen = path.join(dir, e.name);
    const st = await fs.promises.stat(origen).catch(() => null);
    if (!st || Date.now() - st.mtimeMs < 2 * 60000) continue; // se está descargando
    const cat = CATEGORIAS.find(([, re]) => re.test(e.name))?.[0] || 'Otros';
    plan.push({ origen, categoria: cat });
  }
  return { dir, plan, nombresCategorias };
}

async function destinoLibre(dir, nombre) {
  const { name, ext } = path.parse(nombre);
  let destino = path.join(dir, nombre), n = 1;
  while (await fs.promises.access(destino).then(() => true, () => false)) destino = path.join(dir, `${name} (${++n})${ext}`);
  return destino;
}

async function ordenarDescargas(ventanaPadre) {
  const { dir, plan } = await planDescargas();
  if (!plan.length) return 'Tu carpeta de Descargas ya está ordenada (no hay archivos sueltos).';
  const cuenta = {};
  for (const p of plan) cuenta[p.categoria] = (cuenta[p.categoria] || 0) + 1;
  const resumen = Object.entries(cuenta).map(([c, n]) => `• ${c}: ${n}`).join('\n');
  const r = await dialog.showMessageBox(ventanaPadre || undefined, {
    type: 'question', buttons: ['Ordenar', 'Cancelar'], defaultId: 1, cancelId: 1,
    title: 'Ordenar Descargas',
    message: `¿Mover ${plan.length} archivos de Descargas a subcarpetas por tipo?`,
    detail: resumen + '\n\nNo se borra nada. Puedes deshacerlo pidiéndole al asistente “deshaz el orden de Descargas”.',
  });
  if (r.response !== 0) return 'El usuario canceló: no se movió ningún archivo.';
  const movidos = [];
  for (const p of plan) {
    try {
      const carpeta = path.join(dir, p.categoria);
      await fs.promises.mkdir(carpeta, { recursive: true });
      const destino = await destinoLibre(carpeta, path.basename(p.origen));
      await fs.promises.rename(p.origen, destino);
      movidos.push({ de: p.origen, a: destino });
    } catch { /* archivo en uso: se deja donde está */ }
  }
  datos.config.ultimoOrden = { fecha: Date.now(), movidos };
  datos.guardar();
  return `Listo: moví ${movidos.length} de ${plan.length} archivos.\n${resumen}`;
}

async function deshacerOrden() {
  const u = datos.config.ultimoOrden;
  if (!u?.movidos?.length) return 'No hay un orden reciente que deshacer.';
  let n = 0;
  for (const m of u.movidos) {
    try {
      const destino = await destinoLibre(path.dirname(m.de), path.basename(m.de));
      await fs.promises.rename(m.a, destino);
      n++;
    } catch { /* ya no existe o se movió */ }
  }
  datos.config.ultimoOrden = null;
  datos.guardar();
  return `Regresé ${n} archivos a Descargas.`;
}

module.exports = { abrirCarpeta, buscarArchivos, abrirArchivo, ordenarDescargas, deshacerOrden };
