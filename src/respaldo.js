// Respaldo y restauración en un solo archivo (.asistente): ajustes, memoria,
// notas, recordatorios, estadísticas, personajes (con sus imágenes) y
// conversaciones. Las claves, contraseñas y sesiones NO se incluyen: están
// cifradas con tu cuenta de Windows y no servirían en otra PC.
const fs = require('fs');
const path = require('path');
const datos = require('./datos');

const FORMATO = 'asistente-respaldo';

function sinSecretos(config) {
  const c = structuredClone(config);
  for (const k of ['apiKeyCifrada', 'claveOpenAICifrada', 'chatgptAuthCifrada', 'chatgptHostId']) c[k] = '';
  if (c.correo) c.correo.cuentas = [];
  if (c.calendario?.google) Object.assign(c.calendario.google, { clientSecretCifrado: '', refreshTokenCifrado: '', correo: '' });
  if (c.calendario?.microsoft) Object.assign(c.calendario.microsoft, { refreshTokenCifrado: '', correo: '' });
  if (c.celular) Object.assign(c.celular, { telegramTokenCifrado: '', telegramChatId: '' });
  return c;
}

async function exportar(destino) {
  const config = datos.config;
  const imagenes = {};
  const archivos = new Set();
  for (const p of config.personajes) {
    archivos.add(p.archivo);
    Object.values(p.expresiones || {}).forEach(a => archivos.add(a));
  }
  for (const a of archivos) {
    if (!a) continue;
    try { imagenes[a] = (await fs.promises.readFile(path.join(datos.DIR_PERSONAJES, a))).toString('base64'); } catch { /* falta */ }
  }
  const conversaciones = {};
  try {
    for (const f of await fs.promises.readdir(datos.DIR_CONVERSACIONES)) {
      if (f.endsWith('.json')) conversaciones[f.slice(0, -5)] = JSON.parse(await fs.promises.readFile(path.join(datos.DIR_CONVERSACIONES, f), 'utf8'));
    }
  } catch { /* sin conversaciones */ }
  const contenido = { formato: FORMATO, version: 1, fecha: new Date().toISOString(), config: sinSecretos(config), imagenes, conversaciones };
  await fs.promises.writeFile(destino, JSON.stringify(contenido));
  return { personajes: config.personajes.length, imagenes: Object.keys(imagenes).length };
}

// Lee y valida un respaldo; devuelve un resumen para pedir confirmación.
async function leer(origen) {
  let d;
  try { d = JSON.parse(await fs.promises.readFile(origen, 'utf8')); } catch { throw new Error('El archivo no es un respaldo válido del asistente.'); }
  if (d?.formato !== FORMATO || typeof d.config !== 'object') throw new Error('El archivo no es un respaldo válido del asistente.');
  return d;
}

const nombreSeguro = (n) => /^[\w.-]{1,80}$/.test(n) && !n.includes('..');

async function restaurar(d) {
  // Imágenes y conversaciones (solo nombres de archivo seguros).
  await fs.promises.mkdir(datos.DIR_PERSONAJES, { recursive: true });
  for (const [nombre, b64] of Object.entries(d.imagenes || {})) {
    if (nombreSeguro(nombre) && /\.(png|webm)$/i.test(nombre)) await fs.promises.writeFile(path.join(datos.DIR_PERSONAJES, nombre), Buffer.from(String(b64), 'base64'));
  }
  await fs.promises.mkdir(datos.DIR_CONVERSACIONES, { recursive: true });
  for (const [id, conv] of Object.entries(d.conversaciones || {})) {
    if (nombreSeguro(id)) await fs.promises.writeFile(path.join(datos.DIR_CONVERSACIONES, id + '.json'), JSON.stringify(conv));
  }
  // Se conservan las claves y cuentas conectadas de esta PC.
  const actual = datos.config;
  const nueva = d.config;
  for (const k of ['apiKeyCifrada', 'claveOpenAICifrada', 'chatgptAuthCifrada', 'chatgptHostId']) nueva[k] = actual[k];
  nueva.correo = { ...(nueva.correo || {}), cuentas: actual.correo.cuentas };
  nueva.calendario = actual.calendario;
  if (nueva.celular && actual.celular) Object.assign(nueva.celular, { telegramTokenCifrado: actual.celular.telegramTokenCifrado, telegramChatId: actual.celular.telegramChatId });
  datos.reemplazarConfig(nueva);
}

module.exports = { exportar, leer, restaurar, _sinSecretos: sinSecretos };
