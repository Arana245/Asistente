// Todo lo que pasa "a cierta hora": recordatorios, Pomodoro, avisos de
// bienestar, dormir por inactividad y las pláticas entre personajes.
// Usa pocos temporizadores y nada de sondeos rápidos.

const { powerMonitor } = require('electron');
const datos = require('./datos');

let ganchos = null; // { entregar(aviso), pomodoro(estado), dormir(bool), platicar() }

// ---------- Recordatorios ----------

let temporizadorRecordatorios = null;

function crearRecordatorio({ mensaje, cuando, personajeId }) {
  const texto = String(mensaje || '').trim().slice(0, 300);
  if (!texto) throw new Error('El recordatorio necesita un mensaje.');
  if (!Number.isFinite(cuando)) throw new Error('No entendí la hora del recordatorio.');
  if (cuando < Date.now() - 60000) throw new Error('Esa hora ya pasó.');
  if (cuando > Date.now() + 366 * 24 * 3600 * 1000) throw new Error('Solo puedo programar recordatorios para el próximo año.');
  const r = { id: datos.nuevoId('r'), mensaje: texto, cuando: Math.max(cuando, Date.now() + 1000), personajeId: personajeId || null, creado: Date.now() };
  datos.config.recordatorios.push(r);
  datos.guardar();
  programarRecordatorios();
  return r;
}

function cancelarRecordatorio(id) {
  const antes = datos.config.recordatorios.length;
  datos.config.recordatorios = datos.config.recordatorios.filter(r => r.id !== id);
  datos.guardar();
  programarRecordatorios();
  return datos.config.recordatorios.length < antes;
}

function programarRecordatorios() {
  clearTimeout(temporizadorRecordatorios);
  const lista = datos.config.recordatorios;
  if (!lista.length) return;
  const proximo = Math.min(...lista.map(r => r.cuando));
  // Como máximo una hora de espera: así se corrige si la PC estuvo suspendida.
  const espera = Math.max(0, Math.min(proximo - Date.now(), 3600 * 1000));
  temporizadorRecordatorios = setTimeout(revisarRecordatorios, espera);
}

function revisarRecordatorios() {
  const ahora = Date.now();
  const vencidos = datos.config.recordatorios.filter(r => r.cuando <= ahora + 500);
  if (vencidos.length) {
    datos.config.recordatorios = datos.config.recordatorios.filter(r => r.cuando > ahora + 500);
    datos.guardar();
    for (const r of vencidos) {
      const atrasado = ahora - r.cuando > 5 * 60 * 1000;
      ganchos.entregar({
        tipo: 'recordatorio', personajeId: r.personajeId, persistente: true,
        texto: (atrasado ? '⏰ Tenías pendiente: ' : '⏰ ') + r.mensaje,
      });
    }
  }
  programarRecordatorios();
}

// ---------- Pomodoro ----------

let pomodoro = null; // { fase: 'trabajo'|'descanso', fin, trabajo, descanso, ciclos }
let temporizadorPomodoro = null;

function estadoPomodoro() {
  return pomodoro ? { fase: pomodoro.fase, fin: pomodoro.fin, ciclos: pomodoro.ciclos } : null;
}

function iniciarPomodoro(trabajo, descanso) {
  const t = Math.round(Math.min(180, Math.max(1, Number(trabajo) || datos.config.pomodoro.trabajo)));
  const d = Math.round(Math.min(60, Math.max(1, Number(descanso) || datos.config.pomodoro.descanso)));
  pomodoro = { fase: 'trabajo', fin: Date.now() + t * 60000, trabajo: t, descanso: d, ciclos: 0 };
  programarPomodoro();
  ganchos.pomodoro(estadoPomodoro());
  return `Pomodoro iniciado: ${t} minutos de trabajo y ${d} de descanso.`;
}

function detenerPomodoro() {
  const habia = !!pomodoro;
  pomodoro = null;
  clearTimeout(temporizadorPomodoro);
  ganchos.pomodoro(null);
  return habia ? 'Pomodoro detenido.' : 'No había un Pomodoro en marcha.';
}

function programarPomodoro() {
  clearTimeout(temporizadorPomodoro);
  if (!pomodoro) return;
  temporizadorPomodoro = setTimeout(cambiarFasePomodoro, Math.max(0, pomodoro.fin - Date.now()));
}

function cambiarFasePomodoro() {
  if (!pomodoro) return;
  if (pomodoro.fase === 'trabajo') {
    pomodoro.ciclos++;
    pomodoro.fase = 'descanso';
    pomodoro.fin = Date.now() + pomodoro.descanso * 60000;
    ganchos.entregar({ tipo: 'pomodoro', persistente: true, texto: `🍅 ¡Buen trabajo! Toca descansar ${pomodoro.descanso} minutos.` });
  } else {
    pomodoro.fase = 'trabajo';
    pomodoro.fin = Date.now() + pomodoro.trabajo * 60000;
    ganchos.entregar({ tipo: 'pomodoro', persistente: true, texto: `🍅 Se acabó el descanso. ¡A trabajar ${pomodoro.trabajo} minutos!` });
  }
  programarPomodoro();
  ganchos.pomodoro(estadoPomodoro());
}

// ---------- Bienestar ----------

const MENSAJES_BIENESTAR = {
  agua: ['💧 ¿Un vaso de agua?', '💧 Hora de hidratarte.', '💧 No olvides tomar agua.'],
  estirar: ['🙆 Levántate y estírate un minuto.', '🙆 Mueve los hombros y el cuello un poco.', '🙆 Una pausa para estirar la espalda.'],
  vista: ['👀 Mira algo lejano durante 20 segundos.', '👀 Descansa la vista: mira por la ventana un momento.', '👀 Parpadea y aleja la vista de la pantalla.'],
};
const temporizadoresBienestar = {};

function programarBienestar() {
  for (const t of Object.values(temporizadoresBienestar)) clearInterval(t);
  for (const [tipo, conf] of Object.entries(datos.config.bienestar)) {
    if (!conf.activo) continue;
    const minutos = Math.max(5, Number(conf.minutos) || 30);
    temporizadoresBienestar[tipo] = setInterval(() => {
      // Si no estás en la PC o estás en descanso de Pomodoro, no molesta.
      if (powerMonitor.getSystemIdleTime() > 300) return;
      if (pomodoro?.fase === 'descanso') return;
      const lista = MENSAJES_BIENESTAR[tipo];
      ganchos.entregar({ tipo: 'bienestar', persistente: false, texto: lista[Math.floor(Math.random() * lista.length)] });
    }, minutos * 60000);
  }
}

// ---------- Inactividad (dormir) y pláticas ----------

let dormido = false;
let proximaPlatica = 0;
let silencioActual = null;

function minutosDeHora(texto, respaldo) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(texto || ''));
  if (!m || +m[1] > 23 || +m[2] > 59) return respaldo;
  return +m[1] * 60 + +m[2];
}
function dentroDelHorario(fecha = new Date()) {
  const h = datos.config.horarioDescanso;
  if (!h?.activo) return false;
  const inicio = minutosDeHora(h.inicio, 22 * 60), fin = minutosDeHora(h.fin, 7 * 60);
  if (inicio === fin) return false;
  const ahora = fecha.getHours() * 60 + fecha.getMinutes();
  return inicio < fin ? ahora >= inicio && ahora < fin : ahora >= inicio || ahora < fin;
}
function finHorarioSilencio() {
  const ahora = new Date();
  if (!dentroDelHorario(ahora)) return Date.now();
  const fin = minutosDeHora(datos.config.horarioDescanso.fin, 7 * 60);
  const inicio = minutosDeHora(datos.config.horarioDescanso.inicio, 22 * 60);
  const fecha = new Date(ahora);
  if (inicio > fin && ahora.getHours() * 60 + ahora.getMinutes() >= inicio) fecha.setDate(fecha.getDate() + 1);
  fecha.setHours(Math.floor(fin / 60), fin % 60, 0, 0);
  return fecha.getTime();
}
function actualizarHorarioSilencio() {
  const activo = dentroDelHorario();
  if (silencioActual !== activo) {
    silencioActual = activo;
    ganchos?.descanso?.(activo);
  }
  return activo;
}

function revisarActividad() {
  actualizarHorarioSilencio();
  const s = powerMonitor.getSystemIdleTime();
  if (!dormido && s >= 180) { dormido = true; ganchos.dormir(true); }
  else if (dormido && s < 5) { dormido = false; ganchos.dormir(false); }

  if (datos.config.platicarEntreEllos && datos.config.enPantalla.length >= 2 && !dormido && s < 120) {
    if (!proximaPlatica) proximaPlatica = Date.now() + (20 + Math.random() * 25) * 60000;
    if (Date.now() >= proximaPlatica) {
      proximaPlatica = Date.now() + (25 + Math.random() * 30) * 60000;
      ganchos.platicar();
    }
  }
}

function iniciar(g) {
  ganchos = g;
  programarRecordatorios();
  programarBienestar();
  actualizarHorarioSilencio();
  // Revisa inactividad cada 15 s para reducir despertares periódicos del proceso.
  setInterval(revisarActividad, 15000);
  powerMonitor.on('resume', () => { programarRecordatorios(); programarPomodoro(); });
  powerMonitor.on('unlock-screen', () => revisarActividad());
}

module.exports = {
  iniciar, crearRecordatorio, cancelarRecordatorio,
  iniciarPomodoro, detenerPomodoro, estadoPomodoro,
  programarBienestar, estaDormido: () => dormido,
  dentroDelHorario: () => dentroDelHorario(),
  silenciarAvisos: () => dentroDelHorario() && !!datos.config.horarioDescanso.silenciarAvisos,
  ocultarPersonajes: () => dentroDelHorario() && !!datos.config.horarioDescanso.ocultarPersonajes,
  finHorarioSilencio, actualizarHorarioSilencio,
  adelantarPlatica: () => { proximaPlatica = Date.now(); },
};
