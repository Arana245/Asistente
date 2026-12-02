// Ventanita para explicar, traducir, resumir o corregir el texto seleccionado.
const api = window.asistente;
const $ = (s) => document.querySelector(s);
const respuesta = $('#respuesta');
let texto = '';
let modo = 'explicar';
let completo = '';

function pedir(m) {
  modo = m;
  document.querySelectorAll('#modos button').forEach(b => b.classList.toggle('activo', b.dataset.modo === m));
  completo = '';
  respuesta.textContent = '';
  respuesta.classList.remove('error');
  $('#copiar').hidden = true;
  $('#estado').textContent = 'Pensando…';
  api.explicacionAccion({ modo: m });
}

api.alExplicacion((d) => {
  if (d.tipo === 'texto') {
    texto = d.texto || '';
    $('#original').textContent = texto || '';
    if (!texto) {
      respuesta.textContent = d.aviso || 'No encontré texto seleccionado. Selecciona algo en cualquier programa y vuelve a pulsar Ctrl + Shift + E.';
      $('#estado').textContent = '';
      return;
    }
    pedir('explicar');
  } else if (d.tipo === 'delta') {
    completo += d.t;
    respuesta.textContent = completo;
  } else if (d.tipo === 'fin') {
    $('#estado').textContent = '';
    $('#copiar').hidden = !completo;
  } else if (d.tipo === 'error') {
    respuesta.textContent = d.error;
    respuesta.classList.add('error');
    $('#estado').textContent = '';
  }
});

document.querySelectorAll('#modos button').forEach(b => b.addEventListener('click', () => { if (texto) pedir(b.dataset.modo); }));
$('#cerrar').addEventListener('click', () => api.explicacionCerrar());
$('#copiar').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(completo); $('#estado').textContent = '✓ Copiado'; } catch { $('#estado').textContent = 'No se pudo copiar.'; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.explicacionCerrar(); });
