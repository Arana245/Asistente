// Historial local de avisos y repetición de avisos pospuestos.
const datos = require('./datos');
let hooks = null;
const temporizadores = new Map();
const lista = () => datos.config.historialAvisos;
function cambio() { datos.guardar(); hooks?.cambio?.(); }
function entregarPospuesto(n) {
  if (!n.pospuestaHasta || n.pospuestaHasta > Date.now()) { programar(n); return; }
  n.pospuestaHasta = 0;
  if (n.expira && n.expira <= Date.now()) { n.leido = true; cambio(); return; }
  n.leido = false; cambio();
  hooks?.entregar?.({ id: n.id, tipo: n.tipo, texto: n.texto, persistente: n.persistente, personajeId: n.personajeId, historialId: n.id });
}
function programar(n) {
  clearTimeout(temporizadores.get(n.id));
  if (!n.pospuestaHasta) { temporizadores.delete(n.id); return; }
  const espera = Math.min(2147480000, Math.max(0, n.pospuestaHasta - Date.now()));
  temporizadores.set(n.id, setTimeout(() => entregarPospuesto(n), espera));
}
function registrar(aviso, posponerHasta = 0) {
  if (aviso.historialId) return lista().find(n => n.id === aviso.historialId) || null;
  const n = { id: datos.nuevoId('a'), tipo: String(aviso.tipo || 'aviso'), texto: String(aviso.texto || '').slice(0, 800), persistente: !!aviso.persistente, personajeId: aviso.personajeId || null, fecha: Date.now(), leido: false, expira: Number(aviso.expira) || 0, pospuestaHasta: posponerHasta || 0 };
  lista().push(n);
  if (lista().length > 150) {
    const removidos = lista().splice(0, lista().length - 150);
    for (const viejo of removidos) { clearTimeout(temporizadores.get(viejo.id)); temporizadores.delete(viejo.id); }
  }
  if (n.pospuestaHasta) programar(n);
  cambio(); return n;
}
function posponer(id, minutos = 10) {
  const n = lista().find(x => x.id === id);
  if (!n) return false;
  const m = [5, 10, 30, 60].includes(Number(minutos)) ? Number(minutos) : 10;
  return posponerHasta(id, Date.now() + m * 60000);
}
function posponerHasta(id, cuando) {
  const n = lista().find(x => x.id === id);
  if (!n || !Number.isFinite(Number(cuando))) return false;
  n.pospuestaHasta = Math.max(Date.now() + 1000, Number(cuando)); n.leido = true; programar(n); cambio(); return true;
}
function marcarLeido(id, leido = true) {
  const n = lista().find(x => x.id === id); if (!n) return false;
  n.leido = !!leido; cambio(); return true;
}
function limpiar() {
  for (const t of temporizadores.values()) clearTimeout(t);
  temporizadores.clear(); datos.config.historialAvisos = []; cambio(); return true;
}
function iniciar(g) {
  hooks = g;
  for (const n of lista()) if (n.pospuestaHasta) programar(n);
}
module.exports = { iniciar, registrar, posponer, posponerHasta, marcarLeido, limpiar, listar: () => [...lista()].sort((a, b) => b.fecha - a.fecha) };
