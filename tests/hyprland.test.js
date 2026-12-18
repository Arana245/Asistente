// Hyprland simulado: un servidor que responde como su socket y anota las
// órdenes que recibe (en Windows, con una tubería con nombre). Se prueban las
// dos sintaxis: la de texto (Hyprland < 0.55) y la de Lua (0.55 en adelante).
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');

let n = 0;
const nuevaTuberia = () => process.platform === 'win32'
  ? `\\\\.\\pipe\\hypr-prueba-${process.pid}-${++n}`
  : path.join(os.tmpdir(), `hypr-prueba-${process.pid}-${++n}.sock`);

// Arranca un Hyprland simulado y carga linux.js de nuevo apuntando a él.
async function preparar(responder) {
  const tuberia = nuevaTuberia();
  const recibidas = [];
  const estado = { cliente: { address: '0xabc', title: 'asistente-personaje 3', floating: false, pinned: false, at: [800, 400], size: [300, 500] } };
  const servidor = net.createServer((s) => s.on('data', (d) => {
    const orden = String(d);
    if (orden === 'j/clients') return s.end(JSON.stringify([{ address: '0xzzz', title: 'Firefox' }, estado.cliente]));
    if (orden === 'j/cursorpos') return s.end('{"x": 10, "y": 20}');
    recibidas.push(orden);
    s.end(responder(orden));
  }));
  await new Promise(r => servidor.listen(tuberia, r));
  process.env.HYPRLAND_INSTANCE_SIGNATURE = 'prueba';
  process.env.ASISTENTE_HYPR_SOCKET = tuberia;
  delete require.cache[require.resolve('../src/linux')];
  const existe = fs.existsSync; // en Windows existsSync no ve las tuberías
  fs.existsSync = (p) => p === tuberia || existe(p);
  const linux = require('../src/linux');
  fs.existsSync = existe;
  return { linux, recibidas, estado, cerrar: () => servidor.close() };
}

const B = { x: 100, y: 200, width: 320, height: 540 };

test('Hyprland con sintaxis de texto: flotar, fijar, sin borde y posición exacta', async () => {
  const { linux, recibidas, cerrar } = await preparar(() => 'ok');
  try {
    assert.deepEqual(await linux.cursorHyprland(), { x: 10, y: 20 });
    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 3', B), true);
    assert.equal(linux.sintaxisHyprland(), 'texto');
    assert.ok(recibidas.includes('dispatch setfloating address:0xabc'));
    assert.ok(recibidas.includes('dispatch pin address:0xabc'));
    assert.ok(recibidas.includes('setprop address:0xabc noborder 1'));
    assert.ok(recibidas.includes('dispatch resizewindowpixel exact 320 540,address:0xabc'));
    assert.ok(recibidas.includes('dispatch movewindowpixel exact 100 200,address:0xabc'));

    // Igual que antes: no manda nada.
    recibidas.length = 0;
    await linux.acomodarEnHyprland('asistente-personaje 3', B);
    assert.deepEqual(recibidas, []);

    // Solo se movió: una orden.
    await linux.acomodarEnHyprland('asistente-personaje 3', { ...B, x: 150 });
    assert.deepEqual(recibidas, ['dispatch movewindowpixel exact 150 200,address:0xabc']);

    // Una ventana que Hyprland todavía no conoce: avisa para reintentar.
    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 99', B), false);
  } finally { cerrar(); }
});

test('Hyprland con Lua (0.55+): cambia de sintaxis solo y prueba otra forma si una falla', async () => {
  const { linux, recibidas, cerrar } = await preparar((orden) => {
    // Como el Hyprland nuevo: el texto viejo da error de Lua.
    if (!orden.includes('hl.dsp')) return 'error: 3 [string "return hl.dispatch(movewindowpixel exact 100 ..."]:1: \')\' expected near \'exact\'';
    // Supongamos que esta versión no acepta action = "set" (sí "enable").
    if (orden.includes('action = "set"')) return 'error: invalid action';
    return 'ok';
  });
  try {
    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 3', B), true);
    assert.equal(linux.sintaxisHyprland(), 'lua');
    const w = 'window = "address:0xabc"';
    assert.ok(recibidas.includes(`dispatch hl.dsp.window.float({ action = "enable", ${w} })`));
    assert.ok(recibidas.includes(`dispatch hl.dsp.window.pin({ action = "enable", ${w} })`));
    assert.ok(recibidas.includes(`dispatch hl.dsp.window.set_prop({ ${w}, prop = "border_size", value = 0 })`));
    assert.ok(recibidas.includes(`dispatch hl.dsp.window.resize({ x = 320, y = 540, relative = false, ${w} })`));
    assert.ok(recibidas.includes(`dispatch hl.dsp.window.move({ x = 100, y = 200, relative = false, ${w} })`));

    // Ya sabe que "set" no sirve: al moverse, una sola orden en Lua.
    recibidas.length = 0;
    await linux.acomodarEnHyprland('asistente-personaje 3', { ...B, y: 260 });
    assert.deepEqual(recibidas, [`dispatch hl.dsp.window.move({ x = 100, y = 260, relative = false, ${w} })`]);
  } finally { cerrar(); }
});

test('sin HYPRLAND_INSTANCE_SIGNATURE: encuentra el socket de la sesión más reciente', () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-'));
  for (const [firma, segundos] of [['vieja', 1000], ['nueva', 10]]) {
    const dir = path.join(runtime, 'hypr', firma);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.socket.sock'), ''); // (un archivo cualquiera hace de socket)
    const t = new Date(Date.now() - segundos * 1000);
    fs.utimesSync(dir, t, t);
  }
  const antes = { firma: process.env.HYPRLAND_INSTANCE_SIGNATURE, socket: process.env.ASISTENTE_HYPR_SOCKET, runtime: process.env.XDG_RUNTIME_DIR };
  delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
  delete process.env.ASISTENTE_HYPR_SOCKET;
  process.env.XDG_RUNTIME_DIR = runtime;
  try {
    delete require.cache[require.resolve('../src/linux')];
    const linux = require('../src/linux');
    assert.equal(linux.socketHyprland(), path.join(runtime, 'hypr', 'nueva', '.socket.sock'));
  } finally {
    for (const [k, v] of [['HYPRLAND_INSTANCE_SIGNATURE', antes.firma], ['ASISTENTE_HYPR_SOCKET', antes.socket], ['XDG_RUNTIME_DIR', antes.runtime]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
