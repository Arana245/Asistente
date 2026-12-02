const api = window.asistente;
const $ = (s) => document.querySelector(s);

let estado = null;
let seleccionado = null;

const escapar = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fecha = (ms) => new Date(ms).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const NOMBRE_ATAJO = { 'Control+Space': 'Ctrl + Espacio', 'Control+Shift+Space': 'Ctrl + Shift + Espacio', 'Control+Alt+A': 'Ctrl + Alt + A', 'Alt+Shift+A': 'Alt + Shift + A' };

// ---------- Navegación ----------

function irA(destino) {
  const [seccion, accion] = (destino || 'personajes').split(':');
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('activo', b.dataset.seccion === seccion));
  document.querySelectorAll('.seccion').forEach(s => s.classList.toggle('activa', s.id === seccion));
  if (accion === 'agregar') agregar();
}
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => irA(b.dataset.seccion)));
api.alIrA(irA);

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-url]');
  if (a) { e.preventDefault(); api.abrirEnlace(a.dataset.url); }
});

// ---------- Estado ----------

function aplicar(e) {
  estado = e;
  pintarPersonajes();
  pintarMemoria();
  pintarNotas();
  pintarRecordatorios();
  pintarCorreo();
  pintarCalendario();
  pintarAvisos();
  pintarRutina();
  pintarEstadisticas();
  pintarActualizaciones();
  // Inteligencia
  document.querySelectorAll('input[name=proveedor]').forEach(r => { r.checked = r.value === e.proveedor; });
  mostrarProveedor();
  $('#modelo-claude').value = e.modeloClaude;
  $('#modelo-ollama').value = e.modeloOllama;
  if (document.activeElement !== $('#modelo-openai')) $('#modelo-openai').value = e.modeloOpenAI;
  if (document.activeElement !== $('#modelo-chatgpt')) $('#modelo-chatgpt').value = e.modeloChatGPT || '';
  const cg = e.chatgpt || {};
  $('#estado-chatgpt').textContent = cg.conectado ? '✓ Conectado: ' + cg.correo : (cg.error || 'No conectado.');
  $('#desconectar-chatgpt').disabled = !cg.conectado;
  $('#estado-clave-openai').textContent = e.tieneClaveOpenAI
    ? (e.claveOpenAIDesdeEntorno ? '✓ Usando la clave de la variable OPENAI_API_KEY.' : '✓ Hay una clave guardada. Escribe otra solo si quieres cambiarla.')
    : 'Todavía no hay clave guardada.';
  $('#url-ollama').value = e.urlOllama;
  $('#estado-key').textContent = e.tieneApiKey
    ? (e.apiKeyDesdeEntorno ? '✓ Usando la clave de la variable ANTHROPIC_API_KEY.' : '✓ Hay una clave guardada. Escribe otra solo si quieres cambiarla.')
    : 'Todavía no hay clave guardada.';
  // Bienestar (sin pisar lo que se está editando)
  if (!document.querySelector('#bienestar').contains(document.activeElement)) {
    for (const t of ['agua', 'estirar', 'vista']) {
      $(`#b-${t}`).checked = e.bienestar[t].activo;
      $(`#b-${t}-min`).value = e.bienestar[t].minutos;
    }
    $('#p-trabajo').value = e.pomodoroConf.trabajo;
    $('#p-descanso').value = e.pomodoroConf.descanso;
    $('#platicar').checked = e.platicarEntreEllos;
  }
  $('#platicar-ahora').disabled = e.enPantalla.length < 2;
  // Voz y general
  if (document.activeElement !== $('#nombre-asistente')) $('#nombre-asistente').value = e.nombreAsistente || 'Asistente';
  if (document.activeElement !== $('#nombre-usuario')) $('#nombre-usuario').value = e.nombreUsuario || '';
  $('#modelo-voz').value = e.voz?.modelo || 'base';
  $('#atajo').value = e.atajo;
  $('#estado-atajo').textContent = e.atajoActivo
    ? (e.atajoActivo === e.atajo ? '✓ Activo.' : `Ese atajo lo usa otro programa; se está usando ${NOMBRE_ATAJO[e.atajoActivo] || e.atajoActivo}.`)
    : 'No se pudo registrar ningún atajo (otro programa los está usando).';
  $('#tamano').value = e.tamano;
  $('#pasear').checked = e.pasear;
  $('#ahorro').checked = e.ahorro;
  $('#siempre-encima').checked = e.siempreEncima;
  $('#saludos').checked = e.saludosAleatorios;
  $('#inicio-windows').checked = e.iniciarConWindows;
  $('#pantalla-completa').checked = e.pantallaCompleta?.ocultar !== false;
  $('#monitor-visible').checked = !!e.monitorVisible;
  if (!document.querySelector('#general').contains(document.activeElement)) {
    const h = e.horarioDescanso || {};
    $('#horario-activo').checked = !!h.activo;
    $('#horario-inicio').value = h.inicio || '22:00';
    $('#horario-fin').value = h.fin || '07:00';
    $('#horario-ocultar').checked = h.ocultarPersonajes !== false;
    $('#horario-silenciar').checked = h.silenciarAvisos !== false;
  }
  $('#horario-estado').textContent = e.descansoActivo ? 'En horario de descanso.' : 'Fuera del horario de descanso.';
}

api.obtenerEstado().then((e) => { aplicar(e); irA(location.hash.slice(1)); });
api.alCambiarEstado(aplicar);

// ---------- Personajes ----------

function pintarPersonajes() {
  const lista = $('#lista-personajes');
  lista.innerHTML = '';
  if (!estado.personajes.some(p => p.id === seleccionado)) seleccionado = estado.enPantalla[0] || estado.personajes[0]?.id;
  for (const p of estado.personajes) {
    const visible = estado.enPantalla.includes(p.id);
    const ficha = document.createElement('div');
    ficha.className = 'ficha' + (p.id === seleccionado ? ' seleccionada' : '');
    ficha.innerHTML = `<img alt="" class="${visible ? '' : 'oculto-pantalla'}"><div class="nombre"></div>${visible ? '<span class="activo">En pantalla</span>' : ''}`;
    ficha.querySelector('img').src = p.url;
    ficha.querySelector('.nombre').textContent = p.nombre;
    ficha.addEventListener('click', () => { seleccionado = p.id; pintarPersonajes(); });
    lista.appendChild(ficha);
  }
  if (!estado.personajes.length) lista.innerHTML = '<p class="ayuda">Aún no hay personajes. Agrega una imagen para empezar.</p>';
  pintarEditor();
}

function pintarEditor() {
  const p = estado.personajes.find(x => x.id === seleccionado);
  $('#editor').hidden = !p;
  if (!p) return;
  $('#editor-img').src = p.url;
  if ($('#editor').dataset.id !== p.id) {
    $('#editor-nombre').value = p.nombre;
    $('#editor-personalidad').value = p.personalidad || '';
    $('#editor-estilo').value = p.estilo || '';
    $('#editor-temas').value = p.temas || '';
    $('#editor').dataset.id = p.id;
  }
  // Memoria propia del personaje.
  const ulm = $('#lista-memoria-propia');
  ulm.innerHTML = '';
  const propia = (estado.memoria || []).filter(m => m.personajeId === p.id);
  if (!propia.length) ulm.innerHTML = '<li class="vacia">Todavía no tiene recuerdos propios.</li>';
  for (const m of [...propia].reverse()) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="texto"></span><button class="peligro" title="Olvidar">✕</button>';
    li.querySelector('.texto').textContent = m.texto;
    li.querySelector('button').onclick = () => api.memoriaBorrar(m.id);
    ulm.appendChild(li);
  }
  $('#editor-visible').checked = estado.enPantalla.includes(p.id);
  $('#editor-aviso').hidden = p.transparente !== false;

  const cont = $('#expresiones');
  cont.innerHTML = '';
  for (const ex of estado.expresionesDisponibles) {
    const url = p.expresiones?.[ex.clave];
    const d = document.createElement('div');
    d.className = 'expresion';
    d.innerHTML = `${url ? '<img alt="">' : '<div class="vacia">＋</div>'}<strong>${escapar(ex.nombre)}</strong>
      <div>${url ? '<button data-cambiar>Cambiar</button> <button data-quitar class="peligro">✕</button>' : '<button data-cambiar>Subir foto</button>'}</div>`;
    if (url) d.querySelector('img').src = url;
    d.querySelector('[data-cambiar]').onclick = () => api.agregarExpresion({ id: p.id, clave: ex.clave });
    const q = d.querySelector('[data-quitar]');
    if (q) q.onclick = () => api.quitarExpresion({ id: p.id, clave: ex.clave });
    cont.appendChild(d);
  }
}

async function agregar() {
  const r = await api.agregarPersonaje();
  if (r.agregados.length) {
    seleccionado = r.agregados[r.agregados.length - 1];
    $('#editor').dataset.id = '';
    aplicar(await api.obtenerEstado());
    $('#editor-nombre').focus();
    $('#editor-nombre').select();
  }
}

$('#btn-agregar').addEventListener('click', agregar);
$('#editor-visible').addEventListener('change', (e) => api.mostrarPersonaje({ id: seleccionado, mostrar: e.target.checked }));
$('#editor-guardar').addEventListener('click', async () => {
  await api.editarPersonaje({ id: seleccionado, nombre: $('#editor-nombre').value, personalidad: $('#editor-personalidad').value, estilo: $('#editor-estilo').value, temas: $('#editor-temas').value });
  $('#editor').dataset.id = '';
  pintarEditor();
  const b = $('#editor-guardar');
  b.textContent = '✓ Guardado';
  setTimeout(() => { b.textContent = 'Guardar cambios'; }, 1500);
});
$('#editor-eliminar').addEventListener('click', () => api.eliminarPersonaje(seleccionado));
$('#form-memoria-propia').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#nuevo-dato-propio').value.trim();
  if (!t) return;
  await api.memoriaAgregar({ texto: t, personajeId: seleccionado });
  $('#nuevo-dato-propio').value = '';
});

// ---------- Inteligencia ----------

function proveedorElegido() { return document.querySelector('input[name=proveedor]:checked')?.value || 'claude'; }
function mostrarProveedor() {
  const p = proveedorElegido();
  $('#config-claude').hidden = p !== 'claude';
  $('#config-openai').hidden = p !== 'openai';
  $('#config-chatgpt').hidden = p !== 'chatgpt';
  $('#config-ollama').hidden = p !== 'ollama';
}
document.querySelectorAll('input[name=proveedor]').forEach(r => r.addEventListener('change', mostrarProveedor));

async function guardarIA() {
  const cambios = {
    proveedor: proveedorElegido(),
    modeloClaude: $('#modelo-claude').value,
    modeloOpenAI: $('#modelo-openai').value.trim() || 'gpt-5-mini',
    modeloChatGPT: $('#modelo-chatgpt').value.trim(),
    modeloOllama: $('#modelo-ollama').value.trim() || 'llama3.2',
    urlOllama: $('#url-ollama').value.trim() || 'http://localhost:11434',
  };
  const clave = $('#api-key').value.trim();
  if (clave) cambios.apiKey = clave;
  const claveOpenAI = $('#clave-openai').value.trim();
  if (claveOpenAI) cambios.claveOpenAI = claveOpenAI;
  await api.guardarAjustes(cambios);
  $('#api-key').value = '';
  $('#clave-openai').value = '';
}

$('#cargar-modelos-openai').addEventListener('click', async () => {

  await guardarIA(); // por si acaba de escribir la clave
  resultado('#resultado-modelos', 'Consultando…', '');
  const r = await api.modelosOpenAI();
  if (!r.ok) { resultado('#resultado-modelos', '✗ ' + r.error, 'mal'); return; }
  $('#lista-modelos-openai').innerHTML = r.modelos.map(m => `<option value="${escapar(m)}"></option>`).join('');
  resultado('#resultado-modelos', `✓ ${r.modelos.length} modelos. Haz clic en el campo Modelo para elegir.`, 'ok');
});
$('#conectar-chatgpt').addEventListener('click', async () => {
  const r = await api.chatgptConectar();
  if (!r.ok) resultado('#resultado-modelos-chatgpt', r.error, 'mal');
  else resultado('#resultado-modelos-chatgpt', 'Se abrió ChatGPT en el navegador. Autoriza la conexión y vuelve aquí.', 'ok');
});
$('#desconectar-chatgpt').addEventListener('click', async () => {
  await api.chatgptDesconectar();
  resultado('#resultado-modelos-chatgpt', 'Cuenta desconectada.', 'ok');
});
$('#cargar-modelos-chatgpt').addEventListener('click', async () => {
  await guardarIA();
  resultado('#resultado-modelos-chatgpt', 'Consultando modelos de tu plan…', '');
  const r = await api.chatgptModelos();
  if (!r.ok) { resultado('#resultado-modelos-chatgpt', '✗ ' + r.error, 'mal'); return; }
  $('#lista-modelos-chatgpt').innerHTML = r.modelos.map(m => '<option value="' + escapar(m.id) + '">' + escapar(m.nombre) + '</option>').join('');
  if (!$('#modelo-chatgpt').value && r.modelos.length) $('#modelo-chatgpt').value = r.modelos[0].id;
  await guardarIA();
  resultado('#resultado-modelos-chatgpt', '✓ ' + r.modelos.length + ' modelos disponibles.', 'ok');
});

$('#guardar-ia').addEventListener('click', async () => { await guardarIA(); resultado('#resultado-ia', '✓ Guardado', 'ok'); });
$('#probar-ia').addEventListener('click', async () => {
  await guardarIA();
  resultado('#resultado-ia', 'Probando…', '');
  const r = await api.probarIA();
  resultado('#resultado-ia', r.ok ? '✓ Funciona: “' + r.texto.trim().slice(0, 80) + '”' : '✗ ' + r.error, r.ok ? 'ok' : 'mal');
});
function resultado(sel, t, clase) {
  const el = $(sel);
  el.textContent = t;
  el.className = 'resultado ' + clase;
}

// ---------- Memoria ----------

function pintarMemoria() {
  const ul = $('#lista-memoria');
  ul.innerHTML = '';
  if (!estado.memoria.length) { ul.innerHTML = '<li class="vacia">Todavía no recuerda nada de ti.</li>'; return; }
  for (const m of [...estado.memoria].reverse()) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="texto"></span><small>${fecha(m.fecha)}</small><button class="peligro" title="Olvidar">✕</button>`;
    const dueno = m.personajeId ? estado.personajes.find(p => p.id === m.personajeId) : null;
    li.querySelector('.texto').textContent = m.texto + (dueno ? `  · solo ${dueno.nombre}` : '');
    li.querySelector('button').onclick = () => api.memoriaBorrar(m.id);
    ul.appendChild(li);
  }
}
$('#form-memoria').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#nuevo-dato').value.trim();
  if (!t) return;
  await api.memoriaAgregar(t);
  $('#nuevo-dato').value = '';
});
$('#borrar-conversaciones').addEventListener('click', () => api.conversacionesBorrar());

// ---------- Notas y recordatorios ----------

function pintarNotas() {
  const ul = $('#lista-notas');
  ul.innerHTML = '';
  if (!estado.notas.length) { ul.innerHTML = '<li class="vacia">No hay notas ni pendientes.</li>'; return; }
  const orden = [...estado.notas].sort((a, b) => (a.hecho - b.hecho) || (b.fecha - a.fecha));
  for (const n of orden) {
    const li = document.createElement('li');
    li.className = n.hecho ? 'hecho' : '';
    li.innerHTML = `${n.tipo === 'pendiente' ? '<input type="checkbox">' : '📝'}<span class="texto"></span><small>${fecha(n.fecha)}</small><button class="peligro" title="Borrar">✕</button>`;
    li.querySelector('.texto').textContent = n.texto;
    const cb = li.querySelector('input');
    if (cb) { cb.checked = n.hecho; cb.onchange = () => api.notaMarcar({ id: n.id, hecho: cb.checked }); }
    li.querySelector('button').onclick = () => api.notaBorrar(n.id);
    ul.appendChild(li);
  }
}
$('#form-nota').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#nueva-nota').value.trim();
  if (!t) return;
  await api.notaAgregar({ texto: t, tipo: $('#tipo-nota').value });
  $('#nueva-nota').value = '';
});

function pintarRecordatorios() {
  const ul = $('#lista-recordatorios');
  ul.innerHTML = '';
  const l = [...estado.recordatorios].sort((a, b) => a.cuando - b.cuando);
  if (!l.length) { ul.innerHTML = '<li class="vacia">No hay recordatorios programados.</li>'; return; }
  for (const r of l) {
    const li = document.createElement('li');
    li.innerHTML = `${r.repetir ? '🔁' : '⏰'}<span class="texto"></span><small>${fecha(r.cuando)}</small><button class="peligro" title="Cancelar">✕</button>`;
    li.querySelector('.texto').textContent = r.mensaje + (r.repetir ? `  · ${REPETICION[r.repetir] || ''}` : '');
    li.querySelector('button').onclick = () => api.recordatorioCancelar(r.id);
    ul.appendChild(li);
  }
}

// ---------- Bienestar y Pomodoro ----------

$('#guardar-bienestar').addEventListener('click', async () => {
  const num = (sel, min, max, def) => Math.min(max, Math.max(min, parseInt($(sel).value, 10) || def));
  await api.guardarAjustes({
    bienestar: {
      agua: { activo: $('#b-agua').checked, minutos: num('#b-agua-min', 5, 240, 60) },
      estirar: { activo: $('#b-estirar').checked, minutos: num('#b-estirar-min', 5, 240, 50) },
      vista: { activo: $('#b-vista').checked, minutos: num('#b-vista-min', 5, 240, 20) },
    },
    pomodoro: { trabajo: num('#p-trabajo', 1, 180, 25), descanso: num('#p-descanso', 1, 60, 5) },
    platicarEntreEllos: $('#platicar').checked,
  });
  document.activeElement?.blur();
  resultado('#resultado-bienestar', '✓ Guardado', 'ok');
});
$('#platicar-ahora').addEventListener('click', async () => {
  const b = $('#platicar-ahora');
  b.disabled = true;
  resultado('#resultado-platica', 'Pensando qué van a decir…', '');
  const r = await api.platicaAhora();
  b.disabled = estado.enPantalla.length < 2;
  resultado('#resultado-platica', r?.ok ? '✓ ¡Mira a tus personajes!' : '✗ ' + (r?.error || 'No se pudo.'), r?.ok ? 'ok' : 'mal');
});

// ---------- Voz y general ----------

$('#guardar-nombres').addEventListener('click', async () => {
  const nombreAsistente = $('#nombre-asistente').value.trim().slice(0, 40) || 'Asistente';
  const nombreUsuario = $('#nombre-usuario').value.trim().slice(0, 60);
  await api.guardarAjustes({ nombreAsistente, nombreUsuario });
  resultado('#resultado-nombres', '✓ Nombres guardados', 'ok');
});
$('#modelo-voz').addEventListener('change', (e) => api.guardarAjustes({ voz: { modelo: e.target.value } }));
$('#atajo').addEventListener('change', (e) => api.guardarAjustes({ atajo: e.target.value }));
$('#tamano').addEventListener('change', (e) => api.guardarAjustes({ tamano: e.target.value }));
$('#ahorro').addEventListener('change', (e) => api.guardarAjustes({ ahorro: e.target.checked }));
$('#pasear').addEventListener('change', (e) => api.guardarAjustes({ pasear: e.target.checked }));
$('#siempre-encima').addEventListener('change', (e) => api.guardarAjustes({ siempreEncima: e.target.checked }));
$('#saludos').addEventListener('change', (e) => api.guardarAjustes({ saludosAleatorios: e.target.checked }));
$('#inicio-windows').addEventListener('change', (e) => api.guardarAjustes({ iniciarConWindows: e.target.checked }));
$('#monitor-visible').addEventListener('change', (e) => api.monitorMostrar(e.target.checked));
$('#pantalla-completa').addEventListener('change', (e) => api.guardarAjustes({ pantallaCompleta: { ocultar: e.target.checked } }));

// ---------- Rutina y clima ----------

const REPETICION = { diario: 'cada día', laborables: 'de lunes a viernes', semanal: 'cada semana', mensual: 'cada mes' };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
for (let d = 1; d <= 31; d++) $('#cumple-dia').insertAdjacentHTML('beforeend', `<option value="${String(d).padStart(2, '0')}">${d}</option>`);
MESES.forEach((m, i) => $('#cumple-mes').insertAdjacentHTML('beforeend', `<option value="${String(i + 1).padStart(2, '0')}">${m}</option>`));

function pintarRutina() {
  const enRutina = document.querySelector('#rutina').contains(document.activeElement);
  if (!enRutina) {
    $('#resumen-activo').checked = estado.resumenManana?.activo !== false;
    $('#resumen-hora').value = estado.resumenManana?.hora || '07:00';
    $('#clima-alertas').checked = estado.clima?.alertas !== false;
    const [mes, dia] = (estado.cumpleanos || '').split('-');
    $('#cumple-mes').value = mes || '';
    $('#cumple-dia').value = dia || '';
    $('#decoraciones').checked = estado.decoraciones !== false;
  }
  $('#clima-actual').textContent = estado.clima?.configurado ? '📍 Ciudad: ' + estado.clima.ciudad : 'Todavía no elegiste tu ciudad.';
  const listaRutinas = $('#lista-rutinas-personalizadas');
  if (listaRutinas) {
    listaRutinas.innerHTML = '';
    for (const r of estado.rutinasPersonalizadas || []) {
      const li = document.createElement('li');
      const texto = document.createElement('span');
      texto.className = 'texto';
      texto.textContent = `${r.hora} · ${r.nombre}`;
      const borrar = document.createElement('button');
      borrar.className = 'peligro'; borrar.textContent = 'Quitar';
      borrar.onclick = () => api.rutinaPersonalizadaBorrar(r.id);
      li.append(texto, borrar); listaRutinas.appendChild(li);
    }
  }
}
$('#form-rutina-personalizada').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api.rutinaPersonalizadaGuardar({ nombre: $('#rp-nombre').value, hora: $('#rp-hora').value, accion: $('#rp-accion').value });
  $('#rp-nombre').value = '';
  document.activeElement?.blur();
});
$('#resumen-guardar').addEventListener('click', async () => {
  await api.rutinaGuardar({ resumenManana: { activo: $('#resumen-activo').checked, hora: $('#resumen-hora').value } });
  document.activeElement?.blur();
  resultado('#resultado-resumen', '✓ Guardado', 'ok');
});
$('#resumen-ahora').addEventListener('click', async () => { resultado('#resultado-resumen', 'Preparando…', ''); await api.resumenAhora(); resultado('#resultado-resumen', '✓ Mira a tu personaje', 'ok'); });
$('#form-clima').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ul = $('#clima-resultados');
  ul.innerHTML = '<li class="vacia">Buscando…</li>';
  const r = await api.climaBuscar($('#clima-ciudad').value);
  ul.innerHTML = '';
  if (!r.ok) { ul.innerHTML = `<li class="vacia">${escapar(r.error)}</li>`; return; }
  if (!r.ciudades.length) { ul.innerHTML = '<li class="vacia">No encontré esa ciudad. Prueba con otro nombre.</li>'; return; }
  for (const c of r.ciudades) {
    const li = document.createElement('li');
    li.innerHTML = '📍<span class="texto"></span><button class="primario">Elegir</button>';
    li.querySelector('.texto').textContent = c.nombre;
    li.querySelector('button').onclick = async () => {
      const res = await api.climaElegir(c);
      ul.innerHTML = '';
      $('#clima-ciudad').value = '';
      resultado('#resultado-clima', res.ok ? '✓ Ciudad guardada' : '✗ ' + res.error, res.ok ? 'ok' : 'mal');
    };
    ul.appendChild(li);
  }
});
$('#clima-alertas').addEventListener('change', (e) => api.rutinaGuardar({ alertasClima: e.target.checked }));
$('#clima-probar').addEventListener('click', async () => {
  resultado('#resultado-clima', 'Consultando…', '');
  const r = await api.climaProbar();
  resultado('#resultado-clima', r.ok ? r.texto : '✗ ' + r.error, r.ok ? 'ok' : 'mal');
});
$('#fechas-guardar').addEventListener('click', async () => {
  const mes = $('#cumple-mes').value, dia = $('#cumple-dia').value;
  await api.rutinaGuardar({ cumpleanos: mes && dia ? `${mes}-${dia}` : '', decoraciones: $('#decoraciones').checked });
  document.activeElement?.blur();
  resultado('#resultado-fechas', '✓ Guardado', 'ok');
});

// ---------- Estadísticas ----------

const duracion = (s) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
function pintarEstadisticas() {
  const dias = estado.estadisticas || [];
  const t = dias.reduce((a, d) => ({ activo: a.activo + d.activo, pomodoros: a.pomodoros + d.pomodoros, tareas: a.tareas + d.tareas }), { activo: 0, pomodoros: 0, tareas: 0 });
  $('#totales').innerHTML = '';
  for (const [valor, nombre] of [[duracion(t.activo), 'frente a la PC'], [t.pomodoros, 'Pomodoros'], [t.tareas, 'pendientes terminados']]) {
    const d = document.createElement('div');
    d.className = 'total';
    d.innerHTML = '<strong></strong><span></span>';
    d.querySelector('strong').textContent = valor;
    d.querySelector('span').textContent = nombre;
    $('#totales').appendChild(d);
  }
  const max = Math.max(3600, ...dias.map(d => d.activo));
  const g = $('#grafica');
  g.innerHTML = '';
  for (const d of dias) {
    const col = document.createElement('div');
    col.className = 'columna';
    const nombreDia = new Date(d.fecha + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'short' });
    col.innerHTML = '<span class="valor"></span><div class="barra-fondo"><div class="barra"></div></div><span class="extra"></span><span class="dia"></span>';
    col.querySelector('.valor').textContent = d.activo ? duracion(d.activo) : '';
    col.querySelector('.barra').style.height = Math.round(d.activo / max * 100) + '%';
    col.querySelector('.extra').textContent = `🍅${d.pomodoros} ☑${d.tareas}`;
    col.querySelector('.dia').textContent = nombreDia;
    col.title = `${nombreDia}: ${duracion(d.activo)}, ${d.pomodoros} Pomodoros, ${d.tareas} pendientes`;
    g.appendChild(col);
  }
}

// ---------- Actualizaciones y respaldo ----------

const FASES = { inactivo: '', buscando: 'Buscando actualizaciones…', descargando: 'Descargando la versión {v}…', lista: '✓ La versión {v} está lista. Se instala al cerrar el asistente.', 'al-dia': '✓ Tienes la versión más reciente.', error: '' };
function pintarActualizaciones() {
  const a = estado.actualizaciones || {};
  $('#actualizar-auto').checked = a.auto !== false;
  let texto = `Versión instalada: ${a.actual || '?'}.`;
  if (!a.instalada) texto += ' (Modo desarrollo: las actualizaciones solo funcionan en la versión instalada.)';
  const fase = (FASES[a.fase] || '').replace('{v}', a.version || '');
  if (fase) texto += ' ' + fase;
  if (a.fase === 'error' && a.error) texto += ' No se pudo revisar: ' + a.error;
  $('#estado-actualizacion').textContent = texto;
  $('#actualizar-instalar').hidden = a.fase !== 'lista';
}
$('#actualizar-auto').addEventListener('change', (e) => api.guardarAjustes({ actualizaciones: { auto: e.target.checked } }));
$('#actualizar-buscar').addEventListener('click', () => api.actualizacionBuscar());
$('#actualizar-instalar').addEventListener('click', () => api.actualizacionInstalar());
$('#respaldo-exportar').addEventListener('click', async () => {
  resultado('#resultado-respaldo', 'Creando respaldo…', '');
  const r = await api.respaldoExportar();
  if (r.cancelado) { resultado('#resultado-respaldo', '', ''); return; }
  resultado('#resultado-respaldo', r.ok ? `✓ Respaldo guardado (${r.personajes} personajes).` : '✗ ' + r.error, r.ok ? 'ok' : 'mal');
});
$('#respaldo-importar').addEventListener('click', async () => {
  const r = await api.respaldoImportar();
  if (r.cancelado) return;
  resultado('#resultado-respaldo', r.ok ? '✓ Restaurado. Reiniciando…' : '✗ ' + r.error, r.ok ? 'ok' : 'mal');
});
$('#horario-guardar').addEventListener('click', async () => {
  await api.guardarAjustes({ horarioDescanso: { activo: $('#horario-activo').checked, inicio: $('#horario-inicio').value, fin: $('#horario-fin').value, ocultarPersonajes: $('#horario-ocultar').checked, silenciarAvisos: $('#horario-silenciar').checked } });
  $('#horario-estado').textContent = 'Horario guardado.';
});

// ---------- Correo ----------

const ESTADOS_CORREO = { conectado: 'Conectado', conectando: 'Conectando…', error: 'Error', desconectado: 'Desconectado' };

function pintarAvisos() {
  const ul = $('#lista-avisos'); if (!ul) return;
  ul.innerHTML = '';
  const lista = estado.historialAvisos || [];
  if (!lista.length) { ul.innerHTML = '<li class="vacia">Todavía no hay avisos guardados.</li>'; return; }
  for (const n of lista) {
    const li = document.createElement('li'); li.className = n.leido ? 'aviso-leido' : 'aviso-nuevo';
    const texto = document.createElement('span'); texto.className = 'texto'; texto.textContent = n.texto;
    const meta = document.createElement('small'); meta.textContent = fecha(n.fecha) + (n.pospuestaHasta ? ' · pospuesto' : '');
    const leer = document.createElement('button'); leer.textContent = n.leido ? 'Marcar nuevo' : 'Marcar leído'; leer.onclick = () => api.avisoMarcar({ id: n.id, leido: !n.leido });
    const posponer = document.createElement('button'); posponer.textContent = 'Posponer 10 min'; posponer.onclick = () => api.avisoPosponer({ id: n.id, minutos: 10 });
    li.append(texto, meta, leer, posponer); ul.appendChild(li);
  }
}
$('#avisos-limpiar').addEventListener('click', async () => { if (confirm('¿Borrar todo el historial de avisos?')) await api.avisosLimpiar(); });

function pintarCalendario() {
  const c = estado.calendario; if (!c) return;
  if (document.activeElement !== $('#cal-google-id')) $('#cal-google-id').value = c.google.clientId || '';
  if (document.activeElement !== $('#cal-ms-id')) $('#cal-ms-id').value = c.microsoft.clientId || estado.correo?.outlookClientId || '';
  $('#cal-google-estado').textContent = c.google.conectado ? 'Conectado: ' + c.google.correo : (c.google.error || 'No conectado.');
  $('#cal-ms-estado').textContent = c.microsoft.conectado ? 'Conectado: ' + c.microsoft.correo : (c.microsoft.error || 'No conectado.');
  $('#cal-google-quitar').disabled = !c.google.conectado;
  $('#cal-google-cancelar').hidden = !c.google.login;
  $('#cal-ms-quitar').disabled = !c.microsoft.conectado;
  $('#cal-ms-login').hidden = !c.microsoft.login;
  if (c.microsoft.login) { $('#cal-ms-codigo').textContent = c.microsoft.login.codigo; $('#cal-ms-abrir').dataset.url = c.microsoft.login.url; }
  const ul = $('#lista-eventos'); ul.innerHTML = '';
  if (!c.eventos.length) { ul.innerHTML = '<li class="vacia">No hay eventos próximos o todavía no se conectó un calendario.</li>'; return; }
  for (const e of c.eventos) {
    const li = document.createElement('li');
    const texto = document.createElement('span'); texto.className = 'texto';
    const titulo = document.createElement('strong'); titulo.textContent = e.titulo;
    const info = document.createElement('small'); info.textContent = e.proveedor + ' · ' + new Date(e.inicio).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + (e.lugar ? ' · ' + e.lugar : '');
    texto.append(titulo, info); li.append(texto);
    if (e.url) { const a = document.createElement('button'); a.textContent = 'Abrir'; a.onclick = () => api.abrirEnlace(e.url); li.append(a); }
    ul.appendChild(li);
  }
}
$('#cal-google-conectar').addEventListener('click', async () => {
  $('#cal-google-conectar').disabled = true;
  const r = await api.calendarioGoogleConectar({ clientId: $('#cal-google-id').value, clientSecret: $('#cal-google-secret').value });
  $('#cal-google-conectar').disabled = false;
  if (r.ok) { $('#cal-google-secret').value = ''; $('#cal-google-estado').textContent = 'Autoriza el acceso de solo lectura en el navegador.'; }
  else $('#cal-google-estado').textContent = r.error;
});
$('#cal-ms-conectar').addEventListener('click', async () => { const r = await api.calendarioMicrosoftConectar($('#cal-ms-id').value); if (!r.ok) $('#cal-ms-estado').textContent = r.error; });
$('#cal-google-cancelar').addEventListener('click', () => api.calendarioCancelar('google'));
$('#cal-ms-cancelar').addEventListener('click', () => api.calendarioCancelar('microsoft'));
$('#cal-google-quitar').addEventListener('click', () => api.calendarioDesconectar('google'));
$('#cal-ms-quitar').addEventListener('click', () => api.calendarioDesconectar('microsoft'));
$('#cal-actualizar').addEventListener('click', async () => { $('#cal-actualizado').textContent = 'Actualizando…'; const r = await api.calendarioActualizar(); $('#cal-actualizado').textContent = r.ok ? 'Eventos actualizados.' : r.error; });
$('#reunion-preparar').addEventListener('click', async () => {
  $('#cal-actualizado').textContent = 'Reuniendo agenda, correos y notas…';
  const r = await api.prepararReunion();
  $('#cal-actualizado').textContent = r.ok ? 'Preparación enviada al asistente.' : r.error;
});

function pintarCorreo() {
  const c = estado.correo;
  if (!c) return;
  const ul = $('#lista-cuentas');
  ul.innerHTML = '';
  if (!c.cuentas.length) ul.innerHTML = '<li class="vacia">Todavía no hay cuentas conectadas.</li>';
  for (const cu of c.cuentas) {
    const li = document.createElement('li');
    li.innerHTML = `${cu.tipo === 'gmail' ? '📮' : '📨'}<span class="texto"><span class="dir"></span><span class="error-cuenta"></span></span>
      <span class="estado-cuenta ${cu.estado}">${ESTADOS_CORREO[cu.estado] || cu.estado}</span><button class="peligro">Quitar</button>`;
    li.querySelector('.dir').textContent = `${cu.direccion} (${cu.tipo === 'gmail' ? 'Gmail' : 'Hotmail'})`;
    li.querySelector('.error-cuenta').textContent = cu.estado === 'error' || cu.estado === 'conectando' ? (cu.error || '') : '';
    li.querySelector('button').onclick = () => api.correoQuitar(cu.id);
    ul.appendChild(li);
  }
  $('#c-importantes').checked = c.soloImportantes;
  $('#c-resumen').checked = c.resumenIA;
  if (document.activeElement !== $('#c-silenciados')) $('#c-silenciados').value = (c.remitentesSilenciados || []).join('\n');
  if (!$('#outlook-id').value) $('#outlook-id').value = c.outlookClientId || '';
  $('#login-outlook').hidden = !c.loginOutlook;
  if (c.loginOutlook) {
    $('#codigo-outlook').textContent = c.loginOutlook.codigo;
    $('#abrir-login-outlook').dataset.url = c.loginOutlook.url;
    resultado('#resultado-outlook', '', '');
  }
}

$('#c-importantes').addEventListener('change', (e) => api.correoOpciones({ soloImportantes: e.target.checked }));
$('#c-resumen').addEventListener('change', (e) => api.correoOpciones({ resumenIA: e.target.checked }));
$('#c-silenciados-guardar').addEventListener('click', async () => {
  const remitentesSilenciados = $('#c-silenciados').value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
  await api.correoOpciones({ remitentesSilenciados });
  $('#c-silenciados').blur();
});

$('#form-gmail').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boton = e.submitter;
  boton.disabled = true;
  resultado('#resultado-gmail', 'Conectando con Gmail…', '');
  const r = await api.correoAgregarGmail({ direccion: $('#gmail-dir').value, clave: $('#gmail-clave').value });
  boton.disabled = false;
  if (r.ok) {
    $('#gmail-dir').value = '';
    $('#gmail-clave').value = '';
    resultado('#resultado-gmail', '✓ Conectado. Te avisaré cuando lleguen correos nuevos.', 'ok');
  } else resultado('#resultado-gmail', '✗ ' + r.error, 'mal');
});

$('#form-outlook').addEventListener('submit', async (e) => {
  e.preventDefault();
  resultado('#resultado-outlook', 'Contactando a Microsoft…', '');
  const r = await api.correoIniciarOutlook($('#outlook-id').value);
  if (!r.ok) resultado('#resultado-outlook', '✗ ' + r.error, 'mal');
});
$('#cancelar-outlook').addEventListener('click', () => api.correoCancelarOutlook());
api.alCorreoError((m) => resultado('#resultado-outlook', '✗ ' + m, 'mal'));
