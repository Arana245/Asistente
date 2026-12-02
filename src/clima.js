// Clima con Open-Meteo (gratis y sin clave). Solo se consulta cuando hace
// falta: al preguntar, en el resumen de la mañana y, si están activadas las
// alertas, cada 3 horas mientras usas la PC. El pronóstico se guarda 30 min.
const { powerMonitor } = require('electron');
const datos = require('./datos');

const conf = () => datos.config.clima;
let cache = null; // { clave, hora, datos }
let hooks = null;
let temporizador = null;

const CODIGOS = {
  0: 'despejado ☀️', 1: 'mayormente despejado 🌤️', 2: 'parcialmente nublado ⛅', 3: 'nublado ☁️',
  45: 'con niebla 🌫️', 48: 'con niebla 🌫️',
  51: 'con llovizna ligera 🌦️', 53: 'con llovizna 🌦️', 55: 'con llovizna intensa 🌧️', 56: 'con llovizna helada 🌧️', 57: 'con llovizna helada 🌧️',
  61: 'con lluvia ligera 🌧️', 63: 'con lluvia 🌧️', 65: 'con lluvia fuerte 🌧️', 66: 'con lluvia helada 🌧️', 67: 'con lluvia helada 🌧️',
  71: 'con nevada ligera ❄️', 73: 'con nevada ❄️', 75: 'con nevada fuerte ❄️', 77: 'con granizo fino 🌨️',
  80: 'con chubascos ligeros 🌦️', 81: 'con chubascos 🌧️', 82: 'con chubascos fuertes ⛈️', 85: 'con nevadas ❄️', 86: 'con nevadas fuertes ❄️',
  95: 'con tormenta ⛈️', 96: 'con tormenta y granizo ⛈️', 99: 'con tormenta y granizo ⛈️',
};
const describirCodigo = (c) => CODIGOS[c] || 'variable';
const hoyTexto = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function obtenerJSON(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`El servicio del clima respondió con un error (${r.status}).`);
  return r.json();
}

async function buscarCiudad(nombre) {
  const q = String(nombre || '').trim();
  if (q.length < 2) throw new Error('Escribe el nombre de tu ciudad.');
  const d = await obtenerJSON(`https://geocoding-api.open-meteo.com/v1/search?count=6&language=es&format=json&name=${encodeURIComponent(q)}`);
  return (d.results || []).map(r => ({
    nombre: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
    lat: r.latitude, lon: r.longitude,
  }));
}

function elegirCiudad({ nombre, lat, lon }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('Ciudad no válida.');
  Object.assign(conf(), { ciudad: String(nombre || '').slice(0, 120), lat, lon });
  cache = null;
  datos.guardar();
}

async function pronostico() {
  const c = conf();
  if (!Number.isFinite(c.lat)) throw new Error('Todavía no sé en qué ciudad estás. Configúrala en Ajustes → Rutina → Clima.');
  const clave = `${c.lat},${c.lon}`;
  if (cache && cache.clave === clave && Date.now() - cache.hora < 30 * 60000) return cache.datos;
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  Object.entries({
    latitude: c.lat, longitude: c.lon, timezone: 'auto', forecast_days: 7,
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,precipitation_probability,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max',
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const d = await obtenerJSON(u);
  cache = { clave, hora: Date.now(), datos: d };
  return d;
}

const redondo = (n) => Math.round(Number(n));

// Una línea para el resumen de la mañana.
async function resumenCorto() {
  const d = await pronostico();
  const a = d.current, dia = d.daily;
  return `${redondo(a.temperature_2m)} °C y ${describirCodigo(a.weather_code)}. Hoy: máxima ${redondo(dia.temperature_2m_max[0])} °C, mínima ${redondo(dia.temperature_2m_min[0])} °C, probabilidad de lluvia ${dia.precipitation_probability_max[0] ?? 0} %.`;
}

// Texto para la IA (herramienta consultar_clima).
async function describir(dias = 1) {
  const d = await pronostico();
  const n = Math.max(1, Math.min(7, Math.round(dias) || 1));
  const a = d.current;
  const lineas = [`Clima en ${conf().ciudad}. Ahora: ${redondo(a.temperature_2m)} °C (sensación ${redondo(a.apparent_temperature)} °C), ${describirCodigo(a.weather_code)}, viento ${redondo(a.wind_speed_10m)} km/h.`];
  // Próximas horas (cada 3 h, hasta 12 h).
  const ahora = Date.now();
  const proximas = [];
  for (let i = 0; i < d.hourly.time.length && proximas.length < 5; i++) {
    const t = new Date(d.hourly.time[i]).getTime();
    if (t < ahora || (proximas.length && t - proximas[proximas.length - 1].t < 3 * 3600000)) continue;
    proximas.push({ t, txt: `${d.hourly.time[i].slice(11, 16)}: ${redondo(d.hourly.temperature_2m[i])} °C, lluvia ${d.hourly.precipitation_probability[i] ?? 0} %` });
  }
  if (proximas.length) lineas.push('Próximas horas: ' + proximas.map(p => p.txt).join('; ') + '.');
  for (let i = 0; i < n; i++) {
    const fecha = new Date(d.daily.time[i] + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    lineas.push(`- ${fecha}: ${describirCodigo(d.daily.weather_code[i])}, máx ${redondo(d.daily.temperature_2m_max[i])} °C, mín ${redondo(d.daily.temperature_2m_min[i])} °C, lluvia ${d.daily.precipitation_probability_max[i] ?? 0} %, índice UV ${redondo(d.daily.uv_index_max[i])}.`);
  }
  return lineas.join('\n');
}

// Alertas: lluvia probable en las próximas 3 horas o mucho calor hoy.
// Como máximo una de cada tipo por día.
async function revisarAlertas() {
  const c = conf();
  if (!c.alertas || !Number.isFinite(c.lat)) return;
  if (powerMonitor.getSystemIdleTime() > 15 * 60) return; // no estás en la PC
  const d = await pronostico();
  const hoy = hoyTexto();
  c.ultimoAviso ||= {};
  if (c.ultimoAviso.lluvia !== hoy) {
    const ahora = Date.now();
    for (let i = 0; i < d.hourly.time.length; i++) {
      const t = new Date(d.hourly.time[i]).getTime();
      if (t < ahora || t > ahora + 3 * 3600000) continue;
      const p = d.hourly.precipitation_probability[i] ?? 0;
      if (p >= 70) {
        c.ultimoAviso.lluvia = hoy; datos.guardar();
        hooks?.entregar({ tipo: 'clima', persistente: false, texto: `🌧️ Es probable que llueva hacia las ${d.hourly.time[i].slice(11, 16)} (${p} %). ¡No olvides el paraguas!` });
        break;
      }
    }
  }
  const max = d.daily.temperature_2m_max[0];
  if (c.ultimoAviso.calor !== hoy && max >= 34 && new Date().getHours() < 16) {
    c.ultimoAviso.calor = hoy; datos.guardar();
    hooks?.entregar({ tipo: 'clima', persistente: false, texto: `🥵 Hoy hará mucho calor (hasta ${redondo(max)} °C). Toma agua y evita el sol fuerte.` });
  }
}

function programar() {
  clearTimeout(temporizador);
  if (!conf().alertas || !Number.isFinite(conf().lat)) return;
  temporizador = setTimeout(() => revisarAlertas().catch(e => console.warn('Clima:', e.message)).finally(programar), 3 * 3600000);
}

function iniciar(g) {
  hooks = g;
  // Primera revisión unos minutos después de arrancar (no compite con el inicio).
  if (conf().alertas && Number.isFinite(conf().lat)) {
    temporizador = setTimeout(() => revisarAlertas().catch(() => {}).finally(programar), 4 * 60000);
  }
}

module.exports = { iniciar, programar, buscarCiudad, elegirCiudad, pronostico, resumenCorto, describir };
