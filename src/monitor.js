// Panel de rendimiento: muestra lo que mide el ayudante nativo cada 2 s.
// Las temperaturas disponibles (por ejemplo, la de la tarjeta de video) se
// agregan como casillas extra.
const api = window.asistente;
const panel = document.getElementById('panel');
const cerrar = document.getElementById('cerrar');
const celdas = {};
document.querySelectorAll('.medida').forEach(d => { celdas[d.dataset.clave] = d; });
const celdasTemp = new Map(); // nombre -> celda

function pintar(celda, texto, nivel, alto) {
  celda.querySelector('.valor').textContent = texto;
  celda.style.setProperty('--uso', Math.max(0, Math.min(1, nivel)).toFixed(2));
  celda.classList.toggle('alto', alto);
}

api.alMedidas((m) => {
  for (const [clave, celda] of Object.entries(celdas)) {
    const v = Math.max(0, Math.min(100, Number(m[clave]) || 0));
    pintar(celda, Math.round(v) + '%', v / 100, v >= 90);
  }
  // Temperaturas: amarillo desde 70 °C y rojo desde 85 °C.
  const vistas = new Set();
  for (const t of m.temps || []) {
    vistas.add(t.nombre);
    let celda = celdasTemp.get(t.nombre);
    if (!celda) {
      celda = document.createElement('div');
      celda.className = 'medida temperatura';
      celda.innerHTML = '<span class="valor"></span><span class="nombre"></span>';
      celda.querySelector('.nombre').textContent = t.nombre + ' °C';
      celda.title = 'Temperatura de ' + (t.nombre.startsWith('GPU') ? 'la tarjeta de video' : 'la placa base (zona térmica)');
      panel.insertBefore(celda, cerrar);
      celdasTemp.set(t.nombre, celda);
    }
    pintar(celda, Math.round(t.valor) + '°', (t.valor - 45) / 45, t.valor >= 85);
  }
  for (const [nombre, celda] of celdasTemp) if (!vistas.has(nombre)) { celda.remove(); celdasTemp.delete(nombre); }
});
cerrar.addEventListener('click', () => api.monitorMostrar(false));
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.monitorMenu(); });
