// Hyprland simulado: un servidor que responde como su socket y anota las
// órdenes que recibe (en Windows, con una tubería con nombre).
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const path = require('path');
const os = require('os');

const tuberia = process.platform === 'win32' ? `\\\\.\\pipe\\hypr-prueba-${process.pid}` : path.join(os.tmpdir(), `hypr-prueba-${process.pid}.sock`);
process.env.HYPRLAND_INSTANCE_SIGNATURE = 'prueba';
process.env.ASISTENTE_HYPR_SOCKET = tuberia;

test('acomoda al personaje en Hyprland: flotar, fijar, sin borde y posición exacta', async () => {
  const recibidas = [];
  let cliente = { address: '0xabc', title: 'asistente-personaje 3', floating: false, pinned: false, at: [800, 400], size: [300, 500] };
  const servidor = net.createServer((s) => {
    s.on('data', (d) => {
      const orden = String(d);
      recibidas.push(orden);
      if (orden === 'j/clients') s.end(JSON.stringify([{ address: '0xzzz', title: 'Firefox' }, cliente]));
      else if (orden === 'j/cursorpos') s.end('{"x": 10, "y": 20}');
      else s.end('ok');
    });
  });
  await new Promise(r => servidor.listen(tuberia, r));
  try {
    const fs = require('fs');
    const existe = fs.existsSync; // en Windows existsSync no ve las tuberías
    fs.existsSync = (p) => p === tuberia || existe(p);
    const linux = require('../src/linux');
    fs.existsSync = existe;
    assert.equal(linux.esHyprland, true);
    assert.deepEqual(await linux.cursorHyprland(), { x: 10, y: 20 });

    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 3', { x: 100, y: 200, width: 320, height: 540 }), true);
    const ordenes = recibidas.filter(o => o !== 'j/clients' && o !== 'j/cursorpos');
    assert.ok(ordenes.includes('dispatch setfloating address:0xabc'));
    assert.ok(ordenes.includes('dispatch pin address:0xabc'));
    assert.ok(ordenes.includes('setprop address:0xabc noborder 1'));
    assert.ok(ordenes.includes('setprop address:0xabc noblur 1'));
    assert.ok(ordenes.includes('dispatch resizewindowpixel exact 320 540,address:0xabc'));
    assert.ok(ordenes.includes('dispatch movewindowpixel exact 100 200,address:0xabc'));

    // Ya flotando, fijo y en su lugar: no manda nada más (ni repite propiedades).
    recibidas.length = 0;
    cliente = { ...cliente, floating: true, pinned: true, at: [100, 200], size: [320, 540] };
    await linux.acomodarEnHyprland('asistente-personaje 3', { x: 100, y: 200, width: 320, height: 540 });
    assert.deepEqual(recibidas, ['j/clients']);

    // Una ventana que Hyprland todavía no conoce: avisa para reintentar.
    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 99', { x: 0, y: 0, width: 1, height: 1 }), false);
  } finally { servidor.close(); }
});
