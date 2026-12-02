// Avisos al celular con ntfy (gratis, sin cuenta) o con un bot de Telegram.
// Solo se mandan los tipos elegidos y, si así se configuró, cuando llevas un
// rato sin usar la PC. El token de Telegram se guarda cifrado.
const { powerMonitor } = require('electron');
const crypto = require('crypto');
const datos = require('./datos');

const conf = () => datos.config.celular;

// Tema aleatorio y difícil de adivinar (en ntfy el tema hace de contraseña).
function temaAleatorio() { return 'asistente-' + crypto.randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14); }

function asegurarTema() {
  if (!conf().tema) { conf().tema = temaAleatorio(); datos.guardar(); }
  return conf().tema;
}

function estadoPublico() {
  asegurarTema(); // el tema queda listo para suscribirse desde el principio
  const c = conf();
  return {
    activo: !!c.activo, servicio: c.servicio, tema: c.tema || '', ausenteMinutos: c.ausenteMinutos,
    tipos: { ...c.tipos }, telegramChatId: c.telegramChatId || '', tieneToken: !!c.telegramTokenCifrado,
  };
}

async function enviarNtfy(titulo, texto, prioridad) {
  const servidor = String(conf().servidor || 'https://ntfy.sh').replace(/\/$/, '');
  // Publicación en JSON: admite acentos y emojis en el título sin problemas.
  const r = await fetch(servidor, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: asegurarTema(), title: titulo, message: texto, priority: { low: 2, default: 3, high: 4 }[prioridad] || 3 }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`ntfy respondió con un error (${r.status}).`);
}

const tokenTelegram = () => datos.descifrar(conf().telegramTokenCifrado);

async function llamarTelegram(metodo, cuerpo) {
  const token = tokenTelegram();
  if (!token) throw new Error('Falta el token del bot de Telegram.');
  const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo || {}),
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) throw new Error(d.description ? `Telegram: ${d.description}` : `Telegram respondió con un error (${r.status}).`);
  return d.result;
}

async function enviarTelegram(titulo, texto) {
  if (!conf().telegramChatId) throw new Error('Primero pulsa “Detectar mi chat” en Ajustes → Avisos al celular.');
  await llamarTelegram('sendMessage', { chat_id: conf().telegramChatId, text: `${titulo}\n${texto}`, disable_web_page_preview: true });
}

// Busca el último chat que le escribió al bot.
async function detectarChat() {
  const updates = await llamarTelegram('getUpdates', { limit: 20, timeout: 0 });
  const ultimo = [...(updates || [])].reverse().find(u => u.message?.chat?.id);
  if (!ultimo) throw new Error('No encontré mensajes. Abre tu bot en Telegram, mándale “hola” y vuelve a intentarlo.');
  conf().telegramChatId = String(ultimo.message.chat.id);
  datos.guardar();
  const c = ultimo.message.chat;
  return c.first_name || c.username || c.title || 'tu chat';
}

async function enviar(titulo, texto, prioridad = 'default') {
  if (conf().servicio === 'telegram') return enviarTelegram(titulo, texto);
  return enviarNtfy(titulo, texto, prioridad);
}

const TIPO_DE_AVISO = { recordatorio: 'recordatorio', calendario: 'calendario', pomodoro: 'pomodoro' };

// Decide si un aviso va al celular; no espera ni lanza errores.
function quizaEnviar(aviso) {
  const c = conf();
  if (!c.activo) return;
  let tipo = TIPO_DE_AVISO[aviso.tipo];
  if (aviso.tipo === 'correo' && aviso.urgente) tipo = 'correo';
  if (!tipo || !c.tipos[tipo]) return;
  if (c.ausenteMinutos > 0 && powerMonitor.getSystemIdleTime() < c.ausenteMinutos * 60) return;
  const titulos = { recordatorio: '⏰ Recordatorio', calendario: '📅 Calendario', correo: '📧 Correo urgente', pomodoro: '🍅 Pomodoro' };
  enviar(titulos[tipo], String(aviso.texto || '').replace(/^[⏰📅📧🍅⚠️\s]+/u, '').slice(0, 1000), tipo === 'pomodoro' ? 'low' : 'high')
    .catch(e => console.warn('Aviso al celular:', e.message));
}

function guardar(d = {}) {
  const c = conf();
  if (typeof d.activo === 'boolean') c.activo = d.activo;
  if (['ntfy', 'telegram'].includes(d.servicio)) c.servicio = d.servicio;
  if (typeof d.tema === 'string') {
    const t = d.tema.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (t.length >= 6) c.tema = t;
    else if (!t) c.tema = temaAleatorio();
    else throw new Error('El tema debe tener al menos 6 letras o números.');
  }
  if ([0, 3, 5, 15].includes(Number(d.ausenteMinutos))) c.ausenteMinutos = Number(d.ausenteMinutos);
  if (d.tipos && typeof d.tipos === 'object') for (const k of Object.keys(c.tipos)) if (typeof d.tipos[k] === 'boolean') c.tipos[k] = d.tipos[k];
  if (typeof d.telegramToken === 'string' && d.telegramToken.trim()) {
    if (!/^\d+:[\w-]{20,}$/.test(d.telegramToken.trim())) throw new Error('Ese no parece un token de bot de Telegram (formato 123456:ABC…).');
    c.telegramTokenCifrado = datos.cifrar(d.telegramToken.trim());
    c.telegramChatId = '';
  }
  asegurarTema();
  datos.guardar();
}

module.exports = { estadoPublico, guardar, enviar, quizaEnviar, detectarChat, asegurarTema };
