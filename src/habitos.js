// Hábitos con meta diaria y racha de días seguidos.
// registros: { 'AAAA-MM-DD': cantidad } (se guardan como mucho 400 días).
const datos = require('./datos');

const lista = () => datos.config.habitos;
const clave = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const normal = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const HITOS = [3, 7, 14, 21, 30, 50, 100, 200, 365];

// Días seguidos cumpliendo la meta. Si hoy aún no se cumple, cuenta desde ayer.
function racha(h, hoy = new Date()) {
  const d = new Date(hoy);
  if ((h.registros[clave(d)] || 0) < h.meta) d.setDate(d.getDate() - 1);
  let n = 0;
  while ((h.registros[clave(d)] || 0) >= h.meta && n < 1000) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

function publico(h) {
  return { id: h.id, nombre: h.nombre, emoji: h.emoji, meta: h.meta, unidad: h.unidad, hoy: h.registros[clave()] || 0, racha: racha(h), mejor: h.mejor || 0 };
}

function buscar(nombre) {
  const n = normal(nombre);
  return lista().find(h => normal(h.nombre) === n) || lista().find(h => normal(h.nombre).includes(n) || n.includes(normal(h.nombre))) || null;
}

function guardarHabito({ id, nombre, emoji, meta, unidad }) {
  const n = String(nombre || '').trim().slice(0, 40);
  if (!n) throw new Error('El hábito necesita un nombre.');
  const datosH = { nombre: n, emoji: String(emoji || '').trim().slice(0, 4) || '⭐', meta: Math.max(1, Math.min(100, Math.round(Number(meta) || 1))), unidad: String(unidad || '').trim().slice(0, 20) };
  const existente = id && lista().find(h => h.id === id);
  if (existente) Object.assign(existente, datosH);
  else { if (lista().length >= 30) throw new Error('Puedes tener hasta 30 hábitos.'); lista().push({ id: datos.nuevoId('h'), ...datosH, registros: {}, mejor: 0 }); }
  datos.guardar();
}

function borrar(id) {
  datos.config.habitos = lista().filter(h => h.id !== id);
  datos.guardar();
}

// Suma (o resta, con cantidad negativa) al día de hoy. Devuelve qué celebrar.
function sumar(idONombre, cantidad = 1) {
  const h = lista().find(x => x.id === idONombre) || buscar(idONombre);
  if (!h) throw new Error(`No tengo un hábito llamado "${idONombre}". Hábitos: ${lista().map(x => x.nombre).join(', ') || 'ninguno'}.`);
  const k = clave();
  const antes = h.registros[k] || 0;
  const despues = Math.max(0, Math.min(1000, antes + Math.round(Number(cantidad) || 1)));
  h.registros[k] = despues;
  // Limpieza: como mucho 400 días guardados.
  const dias = Object.keys(h.registros).sort();
  for (const d of dias.slice(0, Math.max(0, dias.length - 400))) delete h.registros[d];
  const r = racha(h);
  const cumplioHoy = antes < h.meta && despues >= h.meta;
  if (r > (h.mejor || 0)) h.mejor = r;
  datos.guardar();
  return { habito: publico(h), cumplioHoy, hito: cumplioHoy && HITOS.includes(r) ? r : 0 };
}

function describir() {
  if (!lista().length) return 'No hay hábitos todavía. El usuario puede crearlos en Ajustes → Hábitos (o pídeme que le explique cómo).';
  return lista().map(publico).map(h =>
    `- ${h.emoji} ${h.nombre}: hoy ${h.hoy}/${h.meta}${h.unidad ? ' ' + h.unidad : ''}${h.hoy >= h.meta ? ' ✅' : ''} · racha ${h.racha} día${h.racha === 1 ? '' : 's'} (mejor: ${h.mejor})`).join('\n');
}

module.exports = { listar: () => lista().map(publico), guardarHabito, borrar, sumar, describir, racha, _clave: clave };
