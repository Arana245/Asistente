// Revisión de correo en segundo plano.
// - Gmail: IMAP con contraseña de aplicación. Gmail avisa al instante de los
//   correos nuevos (IDLE), así que no hay que preguntar cada X minutos.
//   El buzón se abre en SOLO LECTURA: revisar nunca marca nada como leído.
// - Hotmail/Outlook: Microsoft Graph con permiso de solo lectura (Mail.Read),
//   iniciando sesión con Microsoft. Se revisa cada 2 minutos.

const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { powerMonitor } = require('electron');
const datos = require('./datos');

const AMBITOS_MS = 'offline_access Mail.Read User.Read';
const URL_MS = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';

let ganchos = null;           // { nuevos(cuenta, mensajes), cambio() }
const estados = new Map();    // id -> { estado: 'conectando'|'conectado'|'error', error }
const conexiones = new Map(); // id -> objeto de conexión
let loginOutlook = null;      // { codigo, url, expira } mientras se inicia sesión

const conf = () => datos.config.correo;

function fijarEstado(id, estado, error = '') {
  estados.set(id, { estado, error });
  ganchos?.cambio();
}

function estadoPublico() {
  return {
    cuentas: conf().cuentas.map(c => ({ id: c.id, tipo: c.tipo, direccion: c.direccion, ...(estados.get(c.id) || { estado: 'desconectado', error: '' }) })),
    soloImportantes: conf().soloImportantes,
    remitentesSilenciados: conf().remitentesSilenciados || [],
    resumenIA: conf().resumenIA,
    outlookClientId: conf().outlookClientId,
    loginOutlook: loginOutlook && { codigo: loginOutlook.codigo, url: loginOutlook.url },
  };
}

// Convierte un correo (de cualquier proveedor) a un formato común.
// remitente: { name, address } (se guarda también la dirección para los filtros).
const formato = (cuenta, remitente, asunto, fecha, texto, messageId = '') => ({
  cuenta: cuenta.direccion, tipo: cuenta.tipo, cuentaId: cuenta.id, messageId: String(messageId || ''),
  de: remitente?.name || remitente?.address || 'Remitente desconocido',
  deDireccion: String(remitente?.address || '').toLowerCase(),
  asunto: asunto || '(sin asunto)',
  fecha: fecha ? new Date(fecha).getTime() : Date.now(),
  texto: String(texto || '').replace(/\s+/g, ' ').trim().slice(0, 3000),
});

// ======================= Gmail =======================

class ConexionGmail {
  constructor(cuenta) {
    this.cuenta = cuenta;
    this.ultimoUid = 0;
    this.cola = Promise.resolve();
    this.reintentos = 0;
    this.cerrada = false;
  }

  async conectar() {
    fijarEstado(this.cuenta.id, 'conectando');
    const cliente = new ImapFlow({
      host: 'imap.gmail.com', port: 993, secure: true,
      auth: { user: this.cuenta.direccion, pass: datos.descifrar(this.cuenta.secretoCifrado) },
      logger: false,
    });
    this.cliente = cliente;
    cliente.on('error', () => { /* se maneja en 'close' */ });
    cliente.on('close', () => this.alCerrar());
    try {
      await cliente.connect();
      await cliente.mailboxOpen('INBOX', { readOnly: true });
      const encolar = () => { this.cola = this.cola.then(() => this.revisarNuevos()).catch(() => {}); };
      // Cada vez que llega algo, Gmail lo anuncia con "exists".
      cliente.on('exists', encolar);
      if (!this.ultimoUid) this.ultimoUid = (cliente.mailbox.uidNext || 1) - 1;
      else encolar(); // al reconectar: avisa de lo que llegó mientras tanto
      this.reintentos = 0;
      fijarEstado(this.cuenta.id, 'conectado');
    } catch (e) {
      const auth = e.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials/i.test(e.responseText || e.message || '');
      fijarEstado(this.cuenta.id, 'error', auth
        ? 'Gmail rechazó el correo o la contraseña de aplicación.'
        : 'No se pudo conectar con Gmail: ' + (e.message || e));
      if (auth) this.cerrada = true; // no reintentar con una contraseña mala
      try { await cliente.logout(); } catch { /* nada */ }
      if (!auth) this.alCerrar(); // sin internet, etc.: reintenta más tarde
      throw e;
    }
  }

  alCerrar() {
    if (this.cerrada) return;
    if (estados.get(this.cuenta.id)?.estado === 'conectado') fijarEstado(this.cuenta.id, 'conectando', 'Reconectando…');
    // Reintento con espera creciente: 15 s, 30 s, 1 min… hasta 10 min.
    const espera = Math.min(600, 15 * 2 ** this.reintentos++) * 1000;
    clearTimeout(this.temporizador);
    this.temporizador = setTimeout(() => this.conectar().catch(() => {}), espera);
  }

  async cerrar() {
    this.cerrada = true;
    clearTimeout(this.temporizador);
    try { await this.cliente?.logout(); } catch { /* nada */ }
  }

  // Guarda un mensaje en la carpeta Borradores de Gmail (nunca lo envía).
  guardarBorrador(mime) {
    const tarea = this.cola.then(async () => {
      if (!this.cliente?.usable) throw new Error('Gmail no está conectado en este momento.');
      const carpetas = await this.cliente.list();
      const borradores = carpetas.find(c => c.specialUse === '\\Drafts')?.path || '[Gmail]/Drafts';
      await this.cliente.append(borradores, mime, ['\\Draft', '\\Seen']);
      return borradores;
    });
    this.cola = tarea.catch(() => {});
    return tarea;
  }

  async leer(uids) {
    const salida = [];
    if (!uids.length) return salida;
    for await (const m of this.cliente.fetch(uids, { envelope: true, source: { maxLength: 60000 } }, { uid: true })) {
      let texto = '';
      try { texto = (await simpleParser(m.source)).text || ''; } catch { /* sin cuerpo legible */ }
      const remitente = m.envelope?.from?.[0];
      salida.push(formato(this.cuenta, remitente, m.envelope?.subject, m.envelope?.date, texto, m.envelope?.messageId));
    }
    return salida;
  }

  async revisarNuevos() {
    const rango = `${this.ultimoUid + 1}:*`;
    const todos = ((await this.cliente.search({ uid: rango }, { uid: true })) || []).filter(u => u > this.ultimoUid);
    if (!todos.length) return;
    this.ultimoUid = Math.max(...todos);
    let elegidos = todos;
    if (conf().soloImportantes) {
      const principal = (await this.cliente.search({ uid: rango, gmraw: 'category:primary' }, { uid: true })) || [];
      elegidos = todos.filter(u => principal.includes(u));
    }
    const mensajes = await this.leer(elegidos.slice(-10));
    if (mensajes.length) ganchos.nuevos(this.cuenta, mensajes);
  }

  async recientes({ horas, soloNoLeidos }) {
    const desde = new Date(Date.now() - (horas || 24) * 3600 * 1000);
    const q = { since: desde };
    if (soloNoLeidos) q.seen = false;
    if (conf().soloImportantes) q.gmraw = 'category:primary';
    const uids = (await this.cliente.search(q, { uid: true })) || [];
    return this.leer(uids.slice(-10));
  }
}

// ======================= Hotmail / Outlook =======================

async function pedirToken(parametros) {
  const r = await fetch(URL_MS + '/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: conf().outlookClientId, ...parametros }),
  });
  return { ok: r.ok, datos: await r.json() };
}

class ConexionOutlook {
  constructor(cuenta) {
    this.cuenta = cuenta;
    this.vistos = new Set();
    this.desde = new Date().toISOString();
    this.token = null;
    this.expira = 0;
  }

  async obtenerToken() {
    if (this.token && Date.now() < this.expira - 60000) return this.token;
    const refresco = datos.descifrar(this.cuenta.secretoCifrado);
    const { ok, datos: d } = await pedirToken({ grant_type: 'refresh_token', refresh_token: refresco, scope: AMBITOS_MS });
    if (!ok) {
      const e = new Error(d.error === 'invalid_grant' ? 'La sesión de Microsoft expiró. Quita la cuenta y vuelve a conectarla.' : (d.error_description || 'Error de Microsoft').split('\r\n')[0]);
      e.permanente = d.error === 'invalid_grant';
      throw e;
    }
    this.token = d.access_token;
    this.expira = Date.now() + d.expires_in * 1000;
    // Microsoft entrega un token de refresco nuevo: se guarda (cifrado).
    if (d.refresh_token && d.refresh_token !== refresco) {
      this.cuenta.secretoCifrado = datos.cifrar(d.refresh_token);
      datos.guardar();
    }
    return this.token;
  }

  async graph(ruta) {
    const r = await fetch(GRAPH + ruta, { headers: { Authorization: 'Bearer ' + await this.obtenerToken(), Prefer: 'outlook.body-content-type="text"' } });
    if (r.status === 401) { this.token = null; throw new Error('Microsoft rechazó el acceso.'); }
    if (!r.ok) throw new Error('Microsoft respondió con un error ' + r.status);
    return r.json();
  }

  async conectar() {
    fijarEstado(this.cuenta.id, 'conectando');
    try {
      await this.obtenerToken();
      fijarEstado(this.cuenta.id, 'conectado');
    } catch (e) {
      fijarEstado(this.cuenta.id, 'error', e.message);
      if (e.permanente) return;
    }
    this.programar();
  }

  programar() {
    clearTimeout(this.temporizador);
    // Cada 2 minutos; si no estás usando la PC, cada 10.
    const minutos = powerMonitor.getSystemIdleTime() > 600 ? 10 : 2;
    this.temporizador = setTimeout(() => this.revisarNuevos().finally(() => this.programar()), minutos * 60000);
  }

  async cerrar() { clearTimeout(this.temporizador); this.temporizador = null; }

  convertir(m) {
    return formato(this.cuenta, m.from?.emailAddress, m.subject, m.receivedDateTime, m.bodyPreview);
  }

  async revisarNuevos() {
    try {
      const filtro = encodeURIComponent(`receivedDateTime ge ${this.desde}`);
      const d = await this.graph(`/me/mailFolders/inbox/messages?$filter=${filtro}&$orderby=receivedDateTime desc&$top=25&$select=id,from,subject,bodyPreview,receivedDateTime,inferenceClassification`);
      fijarEstado(this.cuenta.id, 'conectado');
      const nuevos = (d.value || []).filter(m => !this.vistos.has(m.id)).reverse();
      for (const m of nuevos) {
        this.vistos.add(m.id);
        if (m.receivedDateTime > this.desde) this.desde = m.receivedDateTime;
      }
      if (this.vistos.size > 500) this.vistos = new Set([...this.vistos].slice(-200));
      const elegidos = conf().soloImportantes ? nuevos.filter(m => m.inferenceClassification !== 'other') : nuevos;
      if (elegidos.length) ganchos.nuevos(this.cuenta, elegidos.slice(-10).map(m => this.convertir(m)));
    } catch (e) {
      fijarEstado(this.cuenta.id, 'error', e.message);
    }
  }

  async recientes({ horas, soloNoLeidos }) {
    const desde = new Date(Date.now() - (horas || 24) * 3600 * 1000).toISOString();
    let filtro = `receivedDateTime ge ${desde}`;
    if (soloNoLeidos) filtro += ' and isRead eq false';
    const d = await this.graph(`/me/mailFolders/inbox/messages?$filter=${encodeURIComponent(filtro)}&$orderby=receivedDateTime desc&$top=10&$select=id,from,subject,bodyPreview,receivedDateTime,inferenceClassification`);
    let lista = d.value || [];
    if (conf().soloImportantes) lista = lista.filter(m => m.inferenceClassification !== 'other');
    return lista.map(m => this.convertir(m));
  }
}

// Inicio de sesión con Microsoft por "código de dispositivo": la app muestra
// un código y tú lo escribes en la página de Microsoft, en tu navegador.
async function iniciarSesionOutlook(clientId) {
  const id = String(clientId || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('El Id. de aplicación (cliente) no tiene el formato correcto.');
  conf().outlookClientId = id;
  datos.guardar();
  const r = await fetch(URL_MS + '/devicecode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, scope: AMBITOS_MS }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error((d.error_description || d.error || 'Microsoft rechazó la solicitud.').split('\r\n')[0]);
  loginOutlook = { codigo: d.user_code, url: d.verification_uri, expira: Date.now() + d.expires_in * 1000 };
  ganchos.cambio();
  esperarLogin(d.device_code, Math.max(5, d.interval || 5));
  return { codigo: d.user_code, url: d.verification_uri };
}

async function esperarLogin(deviceCode, intervalo) {
  while (loginOutlook && Date.now() < loginOutlook.expira) {
    await new Promise(r => setTimeout(r, intervalo * 1000));
    if (!loginOutlook) return;
    const { ok, datos: d } = await pedirToken({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode });
    if (ok) {
      loginOutlook = null;
      const cuenta = { id: datos.nuevoId('c'), tipo: 'outlook', direccion: '', secretoCifrado: datos.cifrar(d.refresh_token) };
      try {
        const yo = await (await fetch(GRAPH + '/me', { headers: { Authorization: 'Bearer ' + d.access_token } })).json();
        cuenta.direccion = yo.mail || yo.userPrincipalName || 'Cuenta de Microsoft';
      } catch { cuenta.direccion = 'Cuenta de Microsoft'; }
      conf().cuentas = conf().cuentas.filter(c => !(c.tipo === 'outlook' && c.direccion === cuenta.direccion));
      conf().cuentas.push(cuenta);
      datos.guardar();
      iniciarCuenta(cuenta);
      return;
    }
    if (d.error === 'slow_down') intervalo += 5;
    else if (d.error !== 'authorization_pending') {
      loginOutlook = null;
      ganchos.cambio();
      ganchos.errorLogin?.(d.error === 'authorization_declined' ? 'Cancelaste el inicio de sesión.' : (d.error_description || d.error).split('\r\n')[0]);
      return;
    }
  }
  if (loginOutlook) { loginOutlook = null; ganchos.cambio(); ganchos.errorLogin?.('El código expiró. Vuelve a intentarlo.'); }
}

function cancelarLoginOutlook() { loginOutlook = null; ganchos.cambio(); }

// ======================= Cuentas =======================

async function agregarGmail(direccion, clave) {
  const dir = String(direccion || '').trim().toLowerCase();
  const pass = String(clave || '').replace(/\s+/g, '');
  if (!/^[^@\s]+@(gmail|googlemail)\.com$/.test(dir)) throw new Error('Escribe una dirección de Gmail válida.');
  if (pass.length !== 16) throw new Error('La contraseña de aplicación tiene 16 letras (Google la muestra en 4 grupos de 4).');
  const cuenta = { id: datos.nuevoId('c'), tipo: 'gmail', direccion: dir, secretoCifrado: datos.cifrar(pass) };
  const con = new ConexionGmail(cuenta);
  try { await con.conectar(); }
  catch (e) { estados.delete(cuenta.id); await con.cerrar(); throw new Error(estadoErrorLegible(e)); }
  conf().cuentas = conf().cuentas.filter(c => !(c.tipo === 'gmail' && c.direccion === dir));
  conf().cuentas.push(cuenta);
  datos.guardar();
  conexiones.set(cuenta.id, con);
  ganchos.cambio();
}

function estadoErrorLegible(e) {
  const t = e.responseText || e.message || String(e);
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials/i.test(t)) return 'Gmail rechazó el correo o la contraseña de aplicación. Revisa que sea una contraseña de aplicación (no tu contraseña normal).';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT/.test(t)) return 'Sin conexión a internet.';
  return 'No se pudo conectar con Gmail: ' + t;
}

function iniciarCuenta(cuenta) {
  const con = cuenta.tipo === 'gmail' ? new ConexionGmail(cuenta) : new ConexionOutlook(cuenta);
  conexiones.set(cuenta.id, con);
  con.conectar().catch(() => {});
}

async function quitarCuenta(id) {
  await conexiones.get(id)?.cerrar();
  conexiones.delete(id);
  estados.delete(id);
  conf().cuentas = conf().cuentas.filter(c => c.id !== id);
  datos.guardar();
  ganchos.cambio();
}

// Para la herramienta del chat: correos recientes de todas las cuentas.
async function recientes(opciones) {
  if (!conexiones.size) return { mensajes: [], errores: ['No hay cuentas de correo conectadas (se agregan en Ajustes → Correo).'] };
  const mensajes = [], errores = [];
  for (const [id, con] of conexiones) {
    const cuenta = conf().cuentas.find(c => c.id === id);
    try { mensajes.push(...await con.recientes(opciones)); }
    catch (e) { errores.push(`${cuenta?.direccion}: ${e.message}`); }
  }
  mensajes.sort((a, b) => b.fecha - a.fecha);
  return { mensajes: mensajes.slice(0, 15), errores };
}

function iniciar(g) {
  ganchos = g;
  for (const c of conf().cuentas) iniciarCuenta(c);
  // Al volver de suspensión, las conexiones se rehacen.
  powerMonitor.on('resume', () => {
    for (const [id, con] of conexiones) {
      if (con instanceof ConexionOutlook) con.revisarNuevos();
      else if (estados.get(id)?.estado !== 'error') con.cliente?.close?.();
    }
  });
}

// ---------- Borradores ----------

// Encabezado con acentos/emojis (RFC 2047).
const encabezado = (t) => /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, 'utf8').toString('base64')}?=`;
const limpiarLinea = (t) => String(t || '').replace(/[\r\n]+/g, ' ').trim();
const correoValido = (d) => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(d);

function construirMime({ de, para, asunto, cuerpo, inReplyTo }) {
  const cuerpo64 = Buffer.from(String(cuerpo || '').replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const id = `<${require('crypto').randomUUID()}@asistente.local>`;
  const lineas = [
    `From: ${de}`, `To: ${para}`, `Subject: ${encabezado(limpiarLinea(asunto))}`,
    `Date: ${new Date().toUTCString()}`, `Message-ID: ${id}`,
    ...(inReplyTo ? [`In-Reply-To: ${limpiarLinea(inReplyTo)}`, `References: ${limpiarLinea(inReplyTo)}`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', cuerpo64,
  ];
  return lineas.join('\r\n');
}

// Crea un borrador en Gmail. Si responderA tiene texto, busca ese correo en
// los últimos 7 días (por remitente o asunto) y responde en el mismo hilo.
async function crearBorrador({ para, asunto, cuerpo, responderA }) {
  const gmail = [...conexiones.values()].find(c => c.cuenta.tipo === 'gmail');
  if (!gmail) throw new Error('Los borradores necesitan una cuenta de Gmail conectada (Ajustes → Correo).');
  if (!String(cuerpo || '').trim()) throw new Error('El borrador necesita un texto.');
  let destino = limpiarLinea(para), titulo = limpiarLinea(asunto), inReplyTo = '';
  if (responderA && String(responderA).trim()) {
    const q = String(responderA).toLowerCase().trim();
    const { mensajes } = await recientes({ horas: 24 * 7, soloNoLeidos: false });
    const original = mensajes.filter(m => m.tipo === 'gmail').find(m =>
      m.de.toLowerCase().includes(q) || m.deDireccion.includes(q) || m.asunto.toLowerCase().includes(q));
    if (!original) throw new Error(`No encontré un correo reciente de "${responderA}" para responder.`);
    destino ||= original.deDireccion;
    titulo ||= /^re:/i.test(original.asunto) ? original.asunto : `Re: ${original.asunto}`;
    inReplyTo = original.messageId;
  }
  if (!correoValido(destino)) throw new Error(`"${destino || '(vacío)'}" no es una dirección de correo válida.`);
  const mime = construirMime({ de: gmail.cuenta.direccion, para: destino, asunto: titulo || '(sin asunto)', cuerpo, inReplyTo });
  const carpeta = await gmail.guardarBorrador(mime);
  return { para: destino, asunto: titulo || '(sin asunto)', carpeta, respuesta: !!inReplyTo };
}

module.exports = { iniciar, estadoPublico, agregarGmail, iniciarSesionOutlook, cancelarLoginOutlook, quitarCuenta, recientes, crearBorrador, _construirMime: construirMime };
