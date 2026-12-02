const api = window.asistente;
const $ = (s) => document.querySelector(s);
let modo = '';
const defs = {
  app: ['Nombre de la aplicación', 'Ejemplo: Spotify'],
  sitio: ['Dirección del sitio', 'Ejemplo: youtube.com'],
  nota: ['Texto de la nota', 'Escribe una nota o pendiente'],
  recordatorio: ['Mensaje del recordatorio', '¿Qué necesitas recordar?'],
  escena: ['Nombre de la escena', 'Ejemplo: Modo trabajo'],
};
function mostrarModo(accion) {
  modo = accion;
  $('#acciones').hidden = true; $('#buscar').hidden = true; $('.ayuda').hidden = true; $('#formulario').hidden = false;
  $('#etiqueta').textContent = defs[accion][0];
  $('#valor').placeholder = defs[accion][1];
  $('#etiqueta-fecha').hidden = accion !== 'recordatorio';
  $('#etiqueta-repetir').hidden = accion !== 'recordatorio';
  $('#ejecutar').textContent = accion === 'app' || accion === 'sitio' ? 'Abrir' : accion === 'nota' ? 'Guardar' : accion === 'escena' ? 'Activar' : 'Programar';
  if (accion === 'recordatorio') {
    const d = new Date(Date.now() + 30 * 60000); d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    $('#cuando').value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  $('#valor').focus();
}
async function ejecutar(accion) {
  const datos = { accion };
  if (defs[accion]) {
    datos.texto = $('#valor').value.trim();
    if (!datos.texto) { $('#valor').focus(); return; }
    if (accion === 'recordatorio') { datos.cuando = new Date($('#cuando').value).getTime(); datos.repetir = $('#repetir').value; }
  }
  $('#ejecutar').disabled = true;
  const r = await api.comandoEjecutar(datos);
  $('#ejecutar').disabled = false;
  if (!r?.ok) { $('#resultado').textContent = r?.error || 'No se pudo completar la acción.'; $('#resultado').className = 'error'; return; }
  if (r.mensaje) { $('#resultado').textContent = r.mensaje; setTimeout(() => window.close(), 1000); }
  else window.close();
}
document.querySelectorAll('[data-accion]').forEach(b => b.addEventListener('click', () => {
  const a = b.dataset.accion;
  if (defs[a]) mostrarModo(a); else ejecutar(a);
}));
$('#formulario').addEventListener('submit', e => { e.preventDefault(); ejecutar(modo); });
$('#ejecutar').addEventListener('click', e => { e.preventDefault(); ejecutar(modo); });
$('#volver').addEventListener('click', () => { $('#formulario').hidden = true; $('#acciones').hidden = false; $('#buscar').hidden = false; $('.ayuda').hidden = false; $('#buscar').focus(); });
$('#cerrar').addEventListener('click', () => window.close());
$('#buscar').addEventListener('input', () => {
  const q = $('#buscar').value.trim();
  const lower = q.toLocaleLowerCase('es-MX');
  const direct = lower.match(/^(?:app|aplicación|aplicacion)\s+(.+)/i);
  const site = lower.match(/^(?:sitio|web)\s+(.+)/i);
  const note = lower.match(/^(?:nota|pendiente)\s+(.+)/i);
  const reminder = lower.match(/^recordatorio\s+(.+)/i);
  const open = lower.match(/^abrir\s+(.+)/i);
  if (direct) { mostrarModo('app'); $('#valor').value = q.slice(q.indexOf(direct[1])); return; }
  if (site) { mostrarModo('sitio'); $('#valor').value = q.slice(q.indexOf(site[1])); return; }
  if (note) { mostrarModo('nota'); $('#valor').value = q.slice(q.indexOf(note[1])); return; }
  if (reminder) { mostrarModo('recordatorio'); $('#valor').value = q.slice(q.indexOf(reminder[1])); return; }
  if (open) {
    const target = open[1];
    if (/^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(target)) { mostrarModo('sitio'); $('#valor').value = target; }
    else { mostrarModo('app'); $('#valor').value = target; }
    return;
  }
  document.querySelectorAll('[data-accion]').forEach(b => { b.hidden = !!lower && !b.textContent.toLocaleLowerCase('es-MX').includes(lower); });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') window.close(); });
