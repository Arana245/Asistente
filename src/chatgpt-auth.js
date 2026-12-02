// Inicio de sesión local con ChatGPT para aplicaciones de código abierto.
// Implementa Sign in with ChatGPT (OAuth + PKCE), sin secretos de cliente.
const http = require('http');
const crypto = require('crypto');
const { shell } = require('electron');
const datos = require('./datos');

const ISSUER = 'https://auth.openai.com';
const AUTH_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const REQUIRE_SCOPE = 'chatgpt.tokens.use.direct';

let enCurso = null;
let alCambiar = () => {};
let ultimoError = '';

function notificar(error = '') {
  ultimoError = error;
  try { alCambiar(estadoPublico()); } catch { /* No interrumpir el flujo OAuth */ }
}

function estadoPublico() {
  const cred = datos.leerCredencialesChatGPT();
  return {
    conectado: !!cred?.access_token && (cred.scopes || []).includes(REQUIRE_SCOPE),
    correo: cred?.email || '',
    error: ultimoError,
  };
}

function base64url(buf) { return Buffer.from(buf).toString('base64url'); }
function secreto(n = 32) { return base64url(crypto.randomBytes(n)); }

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(25000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = body.error_description || body.error?.message || body.message || body.error || `HTTP ${response.status}`;
    throw new Error(String(detail).slice(0, 300));
  }
  return body;
}

async function validarIdToken(idToken, clientId, nonce) {
  const partes = String(idToken || '').split('.');
  if (partes.length !== 3) throw new Error('OpenAI devolvió una sesión incompleta. Vuelve a iniciar sesión.');
  const header = JSON.parse(Buffer.from(partes[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
  if (!['RS256', 'ES256'].includes(header.alg) || !header.kid) throw new Error('El token de OpenAI usa una firma no compatible.');

  const discovery = await jsonFetch(`${ISSUER}/.well-known/openid-configuration`);
  if (discovery.issuer !== ISSUER || !discovery.jwks_uri) throw new Error('No se pudo validar la identidad de OpenAI.');
  const jwks = await jsonFetch(discovery.jwks_uri);
  const jwk = (jwks.keys || []).find(k => k.kid === header.kid && (!k.alg || k.alg === header.alg));
  if (!jwk) throw new Error('No se encontró la clave de firma de OpenAI. Intenta de nuevo.');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const firmado = Buffer.from(`${partes[0]}.${partes[1]}`);
  const firma = Buffer.from(partes[2], 'base64url');
  const valido = header.alg === 'RS256'
    ? crypto.verify('RSA-SHA256', firmado, key, firma)
    : crypto.verify('sha256', firmado, { key, dsaEncoding: 'ieee-p1363' }, firma);
  if (!valido) throw new Error('No se pudo verificar la firma de la sesión de OpenAI.');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER || !aud.includes(clientId) || !claims.sub || claims.exp <= Date.now() / 1000 || claims.nonce !== nonce) {
    throw new Error('La validación de la sesión de OpenAI no coincidió. Inicia sesión otra vez.');
  }
  return claims;
}

async function intercambiar(form) {
  return jsonFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form),
  });
}

async function finalizarCallback(params, tentativa) {
  if (params.get('error')) throw new Error(params.get('error_description') || params.get('error'));
  const code = params.get('code');
  if (!code) throw new Error('OpenAI no devolvió el código de autorización.');
  const issuedId = params.get('client_id') || tentativa.clientId;
  if (!issuedId || issuedId === 'dynamic_agent_client') throw new Error('OpenAI no completó el registro de esta app.');
  if (tentativa.clientId !== 'dynamic_agent_client' && issuedId !== tentativa.clientId) throw new Error('La cuenta de ChatGPT devuelta no coincide con la conexión elegida.');

  const tokens = await intercambiar({
    grant_type: 'authorization_code',
    client_id: issuedId,
    code,
    code_verifier: tentativa.verifier,
    redirect_uri: tentativa.redirectUri,
    resource: RESOURCE,
  });
  const scopes = String(tokens.scope || params.get('scope') || '').split(/\s+/).filter(Boolean);
  if (!scopes.includes(REQUIRE_SCOPE)) throw new Error('No se autorizó el uso de tu plan de ChatGPT. Puedes volver a conectar y aceptar ese permiso.');
  const claims = await validarIdToken(tokens.id_token, issuedId, tentativa.nonce);
  if (tentativa.cred?.sub && tentativa.cred.sub !== claims.sub) throw new Error('La cuenta seleccionada no coincide con la conexión anterior.');
  if (!tokens.access_token || !tokens.refresh_token) throw new Error('OpenAI no devolvió los tokens necesarios para mantener la conexión.');

  datos.guardarCredencialesChatGPT({
    client_id: issuedId,
    host_id: tentativa.hostId,
    sub: claims.sub,
    email: claims.email || '',
    id_token: tokens.id_token,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    token_type: tokens.token_type || 'Bearer',
    scopes,
    expires_at: Date.now() + Number(tokens.expires_in || 3600) * 1000,
  });
  notificar('');
}

function completarRespuesta(res, status, message) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Asistente</title><p style="font:16px Segoe UI, sans-serif">${message}</p><p>Puedes cerrar esta pestaña y volver al asistente.</p>`);
}

async function conectar() {
  if (enCurso) throw new Error('Ya hay un inicio de sesión abierto. Termínalo en el navegador o cancélalo.');
  const cred = datos.leerCredencialesChatGPT();
  const hostId = datos.obtenerHostIdChatGPT();
  const tentativa = {
    clientId: cred?.client_id || 'dynamic_agent_client',
    cred,
    hostId,
    state: secreto(),
    nonce: secreto(),
    verifier: secreto(48),
    redirectUri: '',
    server: null,
    timer: null,
  };
  const challenge = base64url(crypto.createHash('sha256').update(tentativa.verifier).digest());
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/auth/callback') { completarRespuesta(res, 404, 'Esta dirección no corresponde al inicio de sesión.'); return; }
    if (url.searchParams.get('state') !== tentativa.state) { completarRespuesta(res, 400, 'La validación del inicio de sesión no coincidió.'); return; }
    completarRespuesta(res, 200, 'Inicio de sesión recibido.');
    limpiar();
    try {
      await finalizarCallback(url.searchParams, tentativa);
    } catch (e) {
      notificar(e.message || 'No se pudo completar la conexión con ChatGPT.');
    }
  });
  const limpiar = () => {
    clearTimeout(tentativa.timer);
    if (enCurso === tentativa) enCurso = null;
    try { server.close(); } catch { /* servidor ya cerrado */ }
  };
  tentativa.server = server;
  enCurso = tentativa;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  }).catch(e => { limpiar(); throw e; });
  const port = server.address().port;
  tentativa.redirectUri = `http://127.0.0.1:${port}/auth/callback`;
  const query = new URLSearchParams({
    client_id: tentativa.clientId,
    response_type: 'code',
    redirect_uri: tentativa.redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state: tentativa.state,
    nonce: tentativa.nonce,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    ext_agent_host_id: hostId,
  });
  if (tentativa.clientId === 'dynamic_agent_client') query.set('agent_name_hint', 'Asistente');
  else if (cred?.id_token) query.set('id_token_hint', cred.id_token);
  if (cred?.email) query.set('login_hint', cred.email);
  tentativa.timer = setTimeout(() => { limpiar(); notificar('El inicio de sesión venció. Puedes volver a intentarlo.'); }, 5 * 60 * 1000);
  tentativa.timer.unref?.();
  try {
    await shell.openExternal(`${AUTH_URL}?${query.toString()}`);
    notificar('');
    return { ok: true };
  } catch (e) {
    limpiar();
    throw new Error(`No pude abrir el navegador: ${e.message}`);
  }
}

function cancelar() {
  if (enCurso) {
    clearTimeout(enCurso.timer);
    try { enCurso.server.close(); } catch { /* ignorar */ }
    enCurso = null;
  }
  notificar('');
}

async function obtenerAccessToken() {
  let cred = datos.leerCredencialesChatGPT();
  if (!cred?.refresh_token || !(cred.scopes || []).includes(REQUIRE_SCOPE)) throw new Error('Conecta tu cuenta ChatGPT Plus en Ajustes → Inteligencia.');
  if (cred.access_token && cred.expires_at > Date.now() + 90000) return cred.access_token;
  const tokens = await intercambiar({
    grant_type: 'refresh_token',
    client_id: cred.client_id,
    refresh_token: cred.refresh_token,
    resource: RESOURCE,
  });
  const scopes = String(tokens.scope || cred.scopes.join(' ')).split(/\s+/).filter(Boolean);
  if (!scopes.includes(REQUIRE_SCOPE) || !tokens.access_token) throw new Error('La sesión de ChatGPT venció. Vuelve a conectarla en Ajustes.');
  cred = {
    ...cred,
    id_token: tokens.id_token || cred.id_token,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token || cred.refresh_token,
    scopes,
    expires_at: Date.now() + Number(tokens.expires_in || 3600) * 1000,
  };
  datos.guardarCredencialesChatGPT(cred);
  return cred.access_token;
}

async function modelos() {
  const token = await obtenerAccessToken();
  const r = await jsonFetch(`${RESOURCE}/models`, { headers: { Authorization: `Bearer ${token}` } });
  return (r.models || []).filter(m => m.visibility === 'list' && m.slug).map(m => ({ id: m.slug, nombre: m.display_name || m.slug }));
}

function desconectar() {
  cancelar();
  datos.borrarCredencialesChatGPT();
  notificar('');
  return true;
}

module.exports = { conectar, cancelar, desconectar, estadoPublico, obtenerAccessToken, modelos, alCambiar(fn) { alCambiar = fn || (() => {}); } };
