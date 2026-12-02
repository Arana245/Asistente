// Selección de una zona de la pantalla sobre una captura congelada.
const api = window.asistente;
const fondo = document.getElementById('fondo');
const velo = document.getElementById('velo');
const zona = document.getElementById('zona');
let inicio = null;

api.alRecorteImagen((url) => { fondo.src = url; });

function rect(e) {
  const x = Math.min(inicio.x, e.clientX), y = Math.min(inicio.y, e.clientY);
  return { x, y, w: Math.abs(e.clientX - inicio.x), h: Math.abs(e.clientY - inicio.y) };
}

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) { api.recorteListo(null); return; }
  inicio = { x: e.clientX, y: e.clientY };
  velo.style.display = 'none';
  zona.style.display = 'block';
  Object.assign(zona.style, { left: inicio.x + 'px', top: inicio.y + 'px', width: '0', height: '0' });
});
window.addEventListener('mousemove', (e) => {
  if (!inicio) return;
  const r = rect(e);
  Object.assign(zona.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
});
window.addEventListener('mouseup', (e) => {
  if (!inicio) return;
  const r = rect(e);
  inicio = null;
  if (r.w < 8 || r.h < 8) { zona.style.display = 'none'; velo.style.display = 'block'; return; }
  const W = window.innerWidth, H = window.innerHeight;
  api.recorteListo({ x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H });
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.recorteListo(null); });
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.recorteListo(null); });
