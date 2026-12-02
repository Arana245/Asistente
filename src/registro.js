// Registro de errores y avisos: se guarda en %APPDATA%\asistente-escritorio\
// registro.log (máximo ~512 KB; al llenarse se rota a registro.anterior.log)
// y se muestra en Ajustes → Diagnóstico. Así ningún fallo pasa en silencio.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 512 * 1024;
const MAX_MEMORIA = 200;
let archivo = null;
const recientes = []; // { fecha, nivel, origen, texto }
let alNuevo = () => {};

// Quita datos sensibles que pudieran colarse en un mensaje de error.
function limpiar(texto) {
  return String(texto)
    .replace(/(sk-(?:ant-)?[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1…')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1…')
    .replace(/(gh[opsu]_)[A-Za-z0-9]+/g, '$1…')
    .replace(/("?(?:password|clave|token|secret)"?\s*[:=]\s*)"?[^"\s,}]+/gi, '$1…')
    .slice(0, 2000);
}

function aTexto(partes) {
  return partes.map(p => p instanceof Error ? (p.stack || p.message) : typeof p === 'object' ? (() => { try { return JSON.stringify(p); } catch { return String(p); } })() : String(p)).join(' ');
}

function anotar(nivel, origen, ...partes) {
  const e = { fecha: Date.now(), nivel, origen, texto: limpiar(aTexto(partes)) };
  recientes.push(e);
  if (recientes.length > MAX_MEMORIA) recientes.shift();
  if (archivo) {
    try {
      const st = fs.existsSync(archivo) ? fs.statSync(archivo) : null;
      if (st && st.size > MAX_BYTES) fs.renameSync(archivo, archivo.replace(/\.log$/, '.anterior.log'));
      fs.appendFileSync(archivo, `${new Date(e.fecha).toISOString()} [${nivel}] (${origen}) ${e.texto}\n`);
    } catch { /* sin disco: solo en memoria */ }
  }
  try { alNuevo(e); } catch { /* nada */ }
}

// Captura console.warn/error, errores no atrapados y promesas rechazadas.
function iniciar(dirDatos) {
  archivo = path.join(dirDatos, 'registro.log');
  try { fs.mkdirSync(dirDatos, { recursive: true }); } catch { /* existe */ }
  const warn = console.warn.bind(console), error = console.error.bind(console);
  // Los avisos internos de Electron sobre funciones obsoletas no aportan nada al usuario.
  const interno = (a) => typeof a[0] === 'string' && /^\(electron\) .*deprecated/i.test(a[0]);
  console.warn = (...a) => { warn(...a); if (!interno(a)) anotar('aviso', 'principal', ...a); };
  console.error = (...a) => { error(...a); anotar('error', 'principal', ...a); };
  process.on('uncaughtException', (e) => { error(e); anotar('error', 'principal', 'Error no atrapado:', e); });
  process.on('unhandledRejection', (e) => { anotar('error', 'principal', 'Promesa rechazada:', e); });
}

module.exports = {
  iniciar, anotar,
  info: (origen, ...p) => anotar('info', origen, ...p),
  listar: () => [...recientes].reverse(),
  ruta: () => archivo,
  alNuevo: (fn) => { alNuevo = fn; },
  limpiar: () => { recientes.length = 0; try { if (archivo) fs.writeFileSync(archivo, ''); } catch { /* nada */ } },
  _limpiarTexto: limpiar,
};
