// Estadísticas de concentración: tiempo frente a la PC, Pomodoros y
// pendientes terminados por día. Se acumulan en memoria y se guardan cada
// 5 minutos (y al salir), para no escribir el disco a cada rato.
const datos = require('./datos');

const DIAS_GUARDADOS = 90;
let sucio = false;
let temporizador = null;

const clave = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const tabla = () => (datos.config.estadisticas.dias ||= {});

function dia(d) {
  const t = tabla(), k = clave(d);
  return (t[k] ||= { activo: 0, pomodoros: 0, minutosPomodoro: 0, tareas: 0 });
}

function marcar() {
  sucio = true;
  if (!temporizador) temporizador = setTimeout(guardarAhora, 5 * 60000);
}
function guardarAhora() {
  clearTimeout(temporizador); temporizador = null;
  if (!sucio) return;
  sucio = false;
  const t = tabla(), claves = Object.keys(t).sort();
  for (const k of claves.slice(0, Math.max(0, claves.length - DIAS_GUARDADOS))) delete t[k];
  datos.guardar();
}

const sumarActivo = (segundos) => { dia().activo += segundos; marcar(); };
const sumarPomodoro = (minutos) => { const d = dia(); d.pomodoros++; d.minutosPomodoro += minutos; marcar(); };
const sumarTarea = () => { dia().tareas++; marcar(); };

function ultimosDias(n = 7) {
  const salida = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const v = tabla()[clave(d)] || { activo: 0, pomodoros: 0, minutosPomodoro: 0, tareas: 0 };
    salida.push({ fecha: clave(d), ...v });
  }
  return salida;
}

const horas = (s) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

function describir(n = 7) {
  const l = ultimosDias(Math.max(1, Math.min(30, Math.round(n) || 7)));
  const t = l.reduce((a, d) => ({ activo: a.activo + d.activo, pomodoros: a.pomodoros + d.pomodoros, tareas: a.tareas + d.tareas }), { activo: 0, pomodoros: 0, tareas: 0 });
  return [
    `Últimos ${l.length} días: ${horas(t.activo)} frente a la PC, ${t.pomodoros} Pomodoros y ${t.tareas} pendientes terminados.`,
    ...l.map(d => `- ${new Date(d.fecha + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' })}: ${horas(d.activo)}, ${d.pomodoros} 🍅, ${d.tareas} ☑`),
  ].join('\n');
}

// Resumen amable de la semana pasada (de lunes a domingo).
function resumenSemanal() {
  const l = ultimosDias(8).slice(0, 7); // los 7 días anteriores a hoy
  const t = l.reduce((a, d) => ({ activo: a.activo + d.activo, pomodoros: a.pomodoros + d.pomodoros, tareas: a.tareas + d.tareas }), { activo: 0, pomodoros: 0, tareas: 0 });
  if (!t.activo && !t.pomodoros && !t.tareas) return '';
  const mejor = l.reduce((a, d) => d.pomodoros > a.pomodoros ? d : a, l[0]);
  let texto = `📊 Tu semana: ${horas(t.activo)} frente a la PC, ${t.pomodoros} Pomodoros y ${t.tareas} pendientes terminados.`;
  if (mejor.pomodoros > 0) texto += ` Tu mejor día fue el ${new Date(mejor.fecha + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'long' })} (${mejor.pomodoros} 🍅).`;
  texto += t.pomodoros >= 10 ? ' ¡Excelente constancia! 🎉' : ' ¡Vamos por una gran semana! 💪';
  return texto;
}

module.exports = { sumarActivo, sumarPomodoro, sumarTarea, ultimosDias, describir, resumenSemanal, guardarAhora };
