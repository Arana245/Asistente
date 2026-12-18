// Pruebas de la lógica delicada. Se ejecutan con: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DIR } = require('./simular-electron');

const datos = require('../src/datos');
const avisos = require('../src/avisos');
const { estaSilenciado } = require('../src/filtros');
const habitos = require('../src/habitos');
const registro = require('../src/registro');
const respaldo = require('../src/respaldo');
const enfoque = require('../src/enfoque');
const correo = require('../src/correo');
const ia = require('../src/ia');

const t = (a, m, d, h = 9, min = 0) => new Date(a, m - 1, d, h, min).getTime();

test('recordatorios repetidos: siguiente fecha', () => {
  const sig = avisos._siguienteFecha;
  assert.equal(sig({ cuando: t(2026, 12, 2, 8), repetir: 'diario' }, t(2026, 12, 2, 10)), t(2026, 12, 3, 8));
  // Viernes → lunes
  assert.equal(sig({ cuando: t(2026, 12, 4), repetir: 'laborables' }, t(2026, 12, 4, 9, 1)), t(2026, 12, 7));
  assert.equal(sig({ cuando: t(2026, 11, 30, 8), repetir: 'semanal' }, t(2026, 12, 2)), t(2026, 12, 7, 8));
  // Día 31: febrero se queda en 28 y marzo vuelve al 31
  assert.equal(sig({ cuando: t(2027, 1, 31), repetir: 'mensual', diaMes: 31 }, t(2027, 1, 31, 9, 1)), t(2027, 2, 28));
  assert.equal(sig({ cuando: t(2027, 2, 28), repetir: 'mensual', diaMes: 31 }, t(2027, 2, 28, 9, 1)), t(2027, 3, 31));
  // Cambio de año y año bisiesto
  assert.equal(sig({ cuando: t(2026, 12, 15), repetir: 'mensual', diaMes: 15 }, t(2026, 12, 15, 9, 1)), t(2027, 1, 15));
  assert.equal(sig({ cuando: t(2028, 1, 29), repetir: 'mensual', diaMes: 29 }, t(2028, 1, 29, 9, 1)), t(2028, 2, 29));
});

test('filtros de correo: direcciones, dominios, subdominios y nombres', () => {
  const lista = ['boletin@ejemplo.com', 'tienda.com', 'promociones.banco.mx', 'mercado libre'];
  const s = (de, deDireccion) => estaSilenciado({ de, deDireccion }, lista);
  assert.equal(s('Boletín', 'boletin@ejemplo.com'), true);
  assert.equal(s('Ventas', 'ofertas@tienda.com'), true);
  assert.equal(s('Ventas', 'x@mail.tienda.com'), true);
  assert.equal(s('Banco', 'avisos@promociones.banco.mx'), true);
  assert.equal(s('Mercado Libre', 'noreply@ml.com'), true);
  assert.equal(s('Banco', 'seguridad@banco.mx'), false);
  assert.equal(s('Otra', 'a@mitienda.com'), false);
  assert.equal(s('Mi jefe', 'jefe@empresa.com'), false);
});

test('hábitos: meta, racha e hitos', () => {
  habitos.guardarHabito({ nombre: 'Tomar agua', emoji: '💧', meta: 2, unidad: 'vasos' });
  const h = datos.config.habitos.find(x => x.nombre === 'Tomar agua');
  // Cumplió los 2 días anteriores
  const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);
  const antier = new Date(); antier.setDate(antier.getDate() - 2);
  h.registros[habitos._clave(ayer)] = 2;
  h.registros[habitos._clave(antier)] = 3;
  assert.equal(habitos.racha(h), 2); // hoy aún no cumple: cuenta desde ayer
  let r = habitos.sumar('agua', 1);
  assert.equal(r.cumplioHoy, false);
  r = habitos.sumar('agua', 1);
  assert.equal(r.cumplioHoy, true);
  assert.equal(r.habito.racha, 3);
  assert.equal(r.hito, 3);
  assert.throws(() => habitos.sumar('inexistente'), /No tengo un hábito/);
});

test('registro: oculta claves y tokens', () => {
  const limpio = registro._limpiarTexto('falló con sk-ant-abcdefghijklmnopqrstuvwxyz y Bearer eyJhbGciOi.xyz y ghp_ABCDEFGHIJKLMNOP');
  assert.doesNotMatch(limpio, /abcdefghijklmnopqrstuvwxyz/);
  assert.doesNotMatch(limpio, /eyJhbGciOi/);
  assert.doesNotMatch(limpio, /ABCDEFGHIJKLMNOP/);
});

test('respaldo: no incluye claves, cuentas ni tokens', () => {
  const c = structuredClone(datos.config);
  Object.assign(c, { apiKeyCifrada: 'x', claveOpenAICifrada: 'y', chatgptAuthCifrada: 'z' });
  c.correo.cuentas = [{ id: 'a', secretoCifrado: 's' }];
  c.calendario.google.refreshTokenCifrado = 'r';
  c.celular.telegramTokenCifrado = 't';
  const s = respaldo._sinSecretos(c);
  assert.equal(s.apiKeyCifrada, '');
  assert.equal(s.claveOpenAICifrada, '');
  assert.equal(s.chatgptAuthCifrada, '');
  assert.deepEqual(s.correo.cuentas, []);
  assert.equal(s.calendario.google.refreshTokenCifrado, '');
  assert.equal(s.celular.telegramTokenCifrado, '');
});

test('modo enfoque: reconoce distracciones y no a sí mismo', () => {
  const lista = ['YouTube', 'steam'];
  assert.equal(enfoque.distraccion({ titulo: 'Gatitos - YouTube - Google Chrome', programa: 'chrome' }, lista), 'YouTube');
  assert.equal(enfoque.distraccion({ titulo: 'Steam', programa: 'steam' }, lista), 'steam');
  assert.equal(enfoque.distraccion({ titulo: 'Informe.docx - Word', programa: 'WINWORD' }, lista), null);
  assert.equal(enfoque.distraccion({ titulo: 'YouTube', programa: 'Asistente' }, lista), null);
});

test('borradores: el correo se arma bien (acentos y respuesta en hilo)', () => {
  const mime = correo._construirMime({ de: 'yo@gmail.com', para: 'ella@x.com', asunto: 'Re: Reunión del jueves', cuerpo: 'Sí puedo.\nSaludos', inReplyTo: '<abc@mail>' });
  assert.match(mime, /^From: yo@gmail\.com\r\n/);
  assert.match(mime, /\r\nTo: ella@x\.com\r\n/);
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /In-Reply-To: <abc@mail>/);
  const cuerpo = mime.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(cuerpo, 'base64').toString('utf8'), 'Sí puedo.\r\nSaludos');
});

test('IA: conversión del historial a OpenAI (imágenes, PDF y herramientas)', () => {
  const img = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAA' } };
  const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBB' }, title: 'f.pdf' };
  const conv = {
    sistema: 'S',
    mensajes: [
      { role: 'user', content: [{ type: 'text', text: 'hola' }, img, pdf] },
      { role: 'assistant', content: [{ type: 'text', text: 'veo' }, { type: 'tool_use', id: 't1', name: 'ver_pantalla', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [img, { type: 'text', text: 'captura' }] }] },
    ],
  };
  const o = ia._aFormatoOpenAI(conv);
  assert.equal(o[0].role, 'system');
  assert.equal(o[1].content[1].type, 'image_url');
  assert.equal(o[1].content[2].type, 'file');
  assert.equal(o[2].tool_calls[0].function.name, 'ver_pantalla');
  assert.equal(o[3].role, 'tool');
  assert.equal(o[4].role, 'user'); // la imagen de la herramienta va aparte
  const r = ia._aFormatoResponses(conv);
  assert.equal(r[0].content[2].type, 'input_file');
  assert.equal(r.find(x => x.type === 'function_call').call_id, 't1');
  assert.equal(r.find(x => x.type === 'function_call_output').call_id, 't1');
});

test('conversaciones: buscar y exportar', () => {
  const p = { id: 'pprueba' };
  datos.config.personajes.push({ id: p.id, nombre: 'Luna', personalidad: '', archivo: '', expresiones: {} });
  fs.mkdirSync(datos.DIR_CONVERSACIONES, { recursive: true });
  fs.writeFileSync(path.join(datos.DIR_CONVERSACIONES, p.id + '.json'), JSON.stringify({
    sistema: 'S', mensajes: [
      { role: 'user', content: [{ type: 'text', text: '<contexto>oculto</contexto>' }, { type: 'text', text: '¿Me pasas la receta de pozole?' }] },
      { role: 'assistant', content: [{ type: 'text', text: '[alegria] ¡Claro! El pozole lleva maíz cacahuazintle.' }] },
    ],
  }));
  const r = datos.buscarEnConversaciones('pozole');
  assert.equal(r.length, 2);
  assert.equal(r[0].personaje, 'Luna');
  assert.equal(datos.buscarEnConversaciones('oculto').length, 0); // el contexto interno no se muestra
  const md = datos.exportarConversacion(p.id);
  assert.match(md, /# Conversación con Luna/);
  assert.match(md, /maíz cacahuazintle/);
  assert.doesNotMatch(md, /\[alegria\]/);
});

test('las pruebas usan una carpeta temporal', () => {
  assert.ok(datos.DATOS.startsWith(DIR));
});

test('videos WebM: se aceptan los reales y se rechazan los falsos', () => {
  const os = require('os');
  const real = path.join(os.tmpdir(), 'prueba-real.webm');
  const falso = path.join(os.tmpdir(), 'prueba-falsa.webm');
  fs.writeFileSync(real, Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100)])); // firma EBML
  fs.writeFileSync(falso, 'esto no es un video');
  const r = datos.guardarImagen(real);
  assert.match(r.archivo, /^v.+\.webm$/);
  assert.ok(fs.existsSync(path.join(datos.DIR_PERSONAJES, r.archivo)));
  assert.equal(datos.esVideo(r.archivo), true);
  assert.equal(datos.esVideo('foto.png'), false);
  assert.throws(() => datos.guardarImagen(falso), /no es un video WebM/);
  // Un personaje de video se marca como tal para la ventana.
  const p = { id: 'pv', nombre: 'Animada', archivo: r.archivo, expresiones: {} };
  assert.equal(datos.personajePublico(p).video, true);
  assert.match(datos.personajePublico(p).url, /^app:\/\/local\/personajes\/v.+\.webm\?v=\d+$/);
});

test('personajes precargados: se importan una sola vez y sin datos extra', () => {
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'precargados-'));
  fs.writeFileSync(path.join(dir, 'ia1.png'), 'x');
  fs.writeFileSync(path.join(dir, 'va2.webm'), 'y');
  fs.writeFileSync(path.join(dir, 'personajes.json'), JSON.stringify({
    personajes: [
      { id: 'pa1', nombre: 'Uno', archivo: 'ia1.png', favorito: true, secreto: 'no debe pasar' },
      { id: 'pa2', nombre: 'Dos', archivo: 'va2.webm', enRotacion: false },
      { id: 'pa3', nombre: 'Malo', archivo: '../fuera.png' }, // ruta peligrosa: se ignora
    ],
    enPantalla: ['pa2', 'pa9'],
  }));
  const respaldo = { personajes: datos.config.personajes, enPantalla: datos.config.enPantalla };
  datos.config.personajes = [];
  delete datos.config.precargadosImportados;
  assert.equal(datos.sembrarPrecargados(dir), 2);
  assert.deepEqual(datos.config.personajes.map(p => p.nombre), ['Uno', 'Dos']);
  assert.equal(datos.config.personajes[0].secreto, undefined);
  assert.equal(datos.config.personajes[0].favorito, true);
  assert.deepEqual(datos.config.enPantalla, ['pa2']);
  assert.ok(fs.existsSync(path.join(datos.DIR_PERSONAJES, 'va2.webm')));
  // Si borras todos, no vuelven a aparecer.
  datos.config.personajes = [];
  assert.equal(datos.sembrarPrecargados(dir), 0);
  Object.assign(datos.config, respaldo);
});
