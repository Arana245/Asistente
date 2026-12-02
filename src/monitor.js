// Panel de rendimiento: muestra lo que mide el ayudante nativo cada 2 s.
const api = window.asistente;
const celdas = {};
document.querySelectorAll('.medida').forEach(d => { celdas[d.dataset.clave] = d; });

api.alMedidas((m) => {
  for (const [clave, celda] of Object.entries(celdas)) {
    const v = Math.max(0, Math.min(100, Number(m[clave]) || 0));
    celda.querySelector('.valor').textContent = Math.round(v) + '%';
    celda.style.setProperty('--uso', (v / 100).toFixed(2));
    celda.classList.toggle('alto', v >= 90);
  }
});
document.getElementById('cerrar').addEventListener('click', () => api.monitorMostrar(false));
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.monitorMenu(); });
