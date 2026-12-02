// Modo enfoque: durante el tiempo de trabajo de un Pomodoro, si la ventana
// activa coincide con una distracción de la lista, el personaje lo recuerda
// con cariño (como máximo cada 3 minutos). Solo se vigila la ventana activa
// mientras hay un Pomodoro de trabajo en marcha.
const datos = require('./datos');
const ayudante = require('./ayudante');

const conf = () => datos.config.enfoque;
const ESPERA = 3 * 60000;
let hooks = null;
let activo = false;
let ultimoAviso = 0;

const MENSAJES = [
  (n) => `🍅 Ey, estás en un Pomodoro. ¿Seguro que ${n} no puede esperar un ratito?`,
  (n) => `🍅 ${n} seguirá ahí cuando termines. ¡Tú puedes!`,
  (n) => `🍅 Te pillé con ${n} 👀 Vuelve al trabajo, ya falta poco.`,
];

// Busca en la lista una distracción que aparezca en el título o el programa.
function distraccion(v, lista = conf().lista) {
  if (!v) return null;
  const titulo = String(v.titulo || '').toLowerCase(), programa = String(v.programa || '').toLowerCase();
  if (/^(asistente|electron)$/.test(programa)) return null; // nuestras propias ventanas
  for (const d of lista || []) {
    const t = String(d || '').trim().toLowerCase();
    if (t.length >= 2 && (titulo.includes(t) || programa === t || programa === t.replace(/\.exe$/, ''))) return d.trim();
  }
  return null;
}

function alVentana(v) {
  if (!activo) return;
  const d = distraccion(v);
  if (!d || Date.now() - ultimoAviso < ESPERA) return;
  ultimoAviso = Date.now();
  const nombre = d.charAt(0).toUpperCase() + d.slice(1);
  hooks?.entregar({ tipo: 'enfoque', persistente: false, texto: MENSAJES[Math.floor(Math.random() * MENSAJES.length)](nombre) });
}

// Se llama cada vez que cambia el Pomodoro.
function alPomodoro(estado) {
  const debe = !!(conf().activo && estado && estado.fase === 'trabajo');
  if (debe === activo) return;
  activo = debe;
  ayudante.foco('enfoque', activo);
  if (activo) ultimoAviso = 0;
}

function guardar({ activo: a, lista }) {
  if (typeof a === 'boolean') conf().activo = a;
  if (Array.isArray(lista)) conf().lista = [...new Set(lista.map(s => String(s).trim()).filter(s => s.length >= 2 && s.length <= 60))].slice(0, 80);
  datos.guardar();
}

function iniciar(g) { hooks = g; }

module.exports = { iniciar, alVentana, alPomodoro, guardar, distraccion };
