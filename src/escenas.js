// Escenas: un solo comando que abre varias apps y sitios, inicia un Pomodoro
// y pausa los avisos por un rato ("modo trabajo", "modo descanso"…).
const datos = require('./datos');
const sistema = require('./sistema');

const lista = () => datos.config.escenas;
const normal = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^(el |la |modo )+/, '').trim();

function buscar(nombre) {
  const n = normal(nombre);
  if (!n) return null;
  return lista().find(e => normal(e.nombre) === n) || lista().find(e => normal(e.nombre).includes(n) || n.includes(normal(e.nombre))) || null;
}

function limpiarEscena(e) {
  const texto = (v, max) => String(v || '').trim().slice(0, max);
  const lineas = (v) => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map(s => texto(s, 200)).filter(Boolean).slice(0, 12);
  return {
    id: texto(e.id, 40) || datos.nuevoId('e'),
    nombre: texto(e.nombre, 40) || 'Escena',
    emoji: texto(e.emoji, 4) || '✨',
    apps: lineas(e.apps),
    sitios: lineas(e.sitios),
    pomodoro: !!e.pomodoro,
    detenerPomodoro: !!e.detenerPomodoro,
    silenciarMinutos: Math.max(0, Math.min(480, Math.round(Number(e.silenciarMinutos) || 0))),
    reanudarAvisos: !!e.reanudarAvisos,
  };
}

function guardar(nuevas) {
  if (!Array.isArray(nuevas)) throw new Error('Formato no válido.');
  datos.config.escenas = nuevas.slice(0, 20).map(limpiarEscena);
  datos.guardar();
}

// ctx: { iniciarPomodoro(), detenerPomodoro(), noMolestar(minutos) }
async function activar(nombre, ctx) {
  const e = buscar(nombre);
  if (!e) return `No encontré la escena "${nombre}". Escenas guardadas: ${lista().map(x => x.nombre).join(', ') || 'ninguna'}.`;
  const hecho = [];
  for (const a of e.apps) {
    try { const r = await sistema.abrirAplicacion(a); hecho.push(r.startsWith('No encontré') ? `⚠ ${r}` : r); }
    catch (err) { hecho.push(`⚠ ${a}: ${err.message}`); }
  }
  for (const s of e.sitios) {
    try { sistema.abrirSitio(s); hecho.push(`Abrí ${s}`); } catch (err) { hecho.push(`⚠ ${s}: ${err.message}`); }
  }
  if (e.detenerPomodoro) hecho.push(ctx.detenerPomodoro());
  if (e.pomodoro) hecho.push(ctx.iniciarPomodoro());
  if (e.silenciarMinutos) { ctx.noMolestar(e.silenciarMinutos); hecho.push(`Avisos en pausa ${e.silenciarMinutos} min.`); }
  if (e.reanudarAvisos) { ctx.noMolestar(0); hecho.push('Avisos reanudados.'); }
  return `${e.emoji} Escena "${e.nombre}" activada.\n` + hecho.map(h => '- ' + h).join('\n');
}

module.exports = { activar, guardar, buscar, lista: () => lista().map(e => ({ ...e })) };
