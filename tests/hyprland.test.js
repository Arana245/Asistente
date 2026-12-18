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
    const sinCursor = recibidas.filter(o => o !== 'j/cursorpos');
    assert.equal(sinCursor.filter(o => o === 'j/clients').length, 1, 'una sola consulta de ventanas');
    assert.ok(sinCursor.includes('setprop address:0xabc noborder 1'));
    assert.ok(sinCursor.includes('setprop address:0xabc noblur 1'));
    // Flotar, fijar, tamaño y posición: todo en un solo envío.
    assert.ok(sinCursor.includes('[[BATCH]]dispatch setfloating address:0xabc;dispatch pin address:0xabc;dispatch resizewindowpixel exact 320 540,address:0xabc;dispatch movewindowpixel exact 100 200,address:0xabc'));

    // Igual que antes: no manda nada (ni vuelve a pedir la lista de ventanas).
    recibidas.length = 0;
    await linux.acomodarEnHyprland('asistente-personaje 3', { x: 100, y: 200, width: 320, height: 540 });
    assert.deepEqual(recibidas, []);

    // Solo se movió: una orden, sin consultar la lista ni repetir propiedades.
    await linux.acomodarEnHyprland('asistente-personaje 3', { x: 150, y: 200, width: 320, height: 540 });
    assert.deepEqual(recibidas, ['dispatch movewindowpixel exact 150 200,address:0xabc']);

    // Una ventana que Hyprland todavía no conoce: avisa para reintentar.
    assert.equal(await linux.acomodarEnHyprland('asistente-personaje 99', { x: 0, y: 0, width: 1, height: 1 }), false);
  } finally { servidor.close(); }
});
