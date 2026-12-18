// Compilación PERSONAL para Linux (pensada para Arch) con tus personajes ya
// cargados. Uso:  npm run dist:linux
//
// 1. Copia tus personajes (fotos, videos y datos) de la carpeta del asistente
//    a privado/personajes-precargados.
// 2. Compila la versión de Linux (tar.gz) con esos personajes dentro, en
//    dist-linux/.
// 3. Arma dist-linux/arch/ con un PKGBUILD: en Arch, `makepkg -si` lo instala.
//
// privado/ y dist-linux/ están en .gitignore y este script nunca publica nada:
// tus fotos y videos no van a GitHub ni al release público.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..');
const paquete = require(path.join(RAIZ, 'package.json'));
const VERSION = paquete.version;
const DATOS = process.env.ASISTENTE_DATOS || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'asistente-escritorio');
const PRIVADO = path.join(RAIZ, 'privado', 'personajes-precargados');
const SALIDA = path.join(RAIZ, 'dist-linux');


// Sube si cambia el paquete sin cambiar la versión de la app (para pacman).
const PKGREL = Number(process.env.ASISTENTE_PKGREL) || 1;

const MB = (b) => (b / 1048576).toFixed(0) + " MB";

function exportarPersonajes() {
  const config = JSON.parse(fs.readFileSync(path.join(DATOS, 'config.json'), 'utf8'));
  fs.rmSync(PRIVADO, { recursive: true, force: true });
  fs.mkdirSync(PRIVADO, { recursive: true });
  const campos = ['id', 'nombre', 'personalidad', 'estilo', 'temas', 'archivo', 'expresiones', 'favorito', 'enRotacion', 'proporcion', 'transparente'];
  const personajes = [];
  let bytes = 0, faltan = 0;
  for (const p of config.personajes || []) {
    const copia = {};
    for (const k of campos) if (p[k] !== undefined) copia[k] = p[k];
    const archivos = [p.archivo, ...Object.values(p.expresiones || {})].filter(Boolean);
    try {
      for (const a of archivos) {
        fs.copyFileSync(path.join(DATOS, 'personajes', a), path.join(PRIVADO, a));
        bytes += fs.statSync(path.join(PRIVADO, a)).size;
      }
      personajes.push(copia);
    } catch { faltan++; }
  }
  // Solo los datos de los personajes: nada de claves, cuentas, correo ni memoria.
  const enPantalla = [...new Set((config.enPantalla || []).map(id => String(id).split('~')[0]))];
  fs.writeFileSync(path.join(PRIVADO, 'personajes.json'), JSON.stringify({
    exportado: new Date().toISOString(), personajes, enPantalla,
    rotacion: config.rotacion, permitirRepetidos: !!config.permitirRepetidos,
  }, null, 2));
  console.log(`Personajes exportados: ${personajes.length} (${MB(bytes)})${faltan ? `, ${faltan} sin archivo omitidos` : ''}.`);
  return personajes.length;
}


async function compilar() {
  const { build, Platform, Arch } = require('electron-builder');
  const base = paquete.build;
  await build({
    targets: Platform.LINUX.createTarget(['tar.gz'], Arch.x64),
    publish: 'never',
    config: {
      ...base,
      directories: { output: SALIDA, buildResources: 'build' },
      publish: null,
      // Lo mismo que la versión pública de Linux, más tus personajes.
      linux: { ...base.linux, extraResources: [...(base.linux.extraResources || []), { from: 'privado/personajes-precargados', to: 'personajes-precargados' }] },
    },
  });
}

function sha256(archivo) {
  // Por partes: el paquete pasa de 2 GB (límite de readFileSync).
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(archivo, 'r');
  const buf = Buffer.alloc(16 * 1024 * 1024);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); }
  finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// dist-linux/arch: el paquete y un PKGBUILD (la misma plantilla que usa
// asistente-actualizar con la versión pública).
function armarArch() {
  const dir = path.join(SALIDA, 'arch');
  const tar = `asistente-${VERSION}-linux.tar.gz`;
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f !== tar) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  // Se mueve (no se copia): son varios GB.
  if (fs.existsSync(path.join(SALIDA, tar))) fs.renameSync(path.join(SALIDA, tar), path.join(dir, tar));
  const plantilla = fs.readFileSync(path.join(RAIZ, 'linux', 'PKGBUILD.in'), 'utf8');
  fs.writeFileSync(path.join(dir, 'PKGBUILD'), '# Compilación personal (incluye tus personajes). No la compartas.\n' + plantilla
    .replaceAll('@VERSION@', VERSION).replaceAll('@PKGREL@', String(PKGREL))
    .replaceAll('@TAR@', tar).replaceAll('@SHA256@', sha256(path.join(dir, tar))));
  fs.writeFileSync(path.join(dir, 'LEEME.txt'), `Asistente ${VERSION} para Arch Linux (compilación personal con tus personajes)

Instalar (en la carpeta donde copies estos archivos):
  makepkg -si
Si tenías la compilación anterior (asistente-escritorio-personal), pacman
pregunta si la reemplaza: responde que sí (y). Tus datos se conservan.

Abrir: busca "Asistente" en el menú de aplicaciones, o ejecuta: asistente
Actualizar después (desde GitHub, sin volver a copiar tus personajes):
  asistente-actualizar
Desinstalar: sudo pacman -R asistente-escritorio

Notas:
- La primera vez importa tus personajes; tus datos quedan en ~/.config/asistente-escritorio.
- Hyprland: agrega esta línea a ~/.config/hypr/hyprland.conf y guarda:
    source = /usr/share/asistente/hyprland.conf
  Deja a los personajes flotando, sin bordes y en todos los escritorios, y
  trae atajos (Ctrl+Shift+K comandos, Ctrl+Shift+E explicar, Super+Shift+A ajustes).
  El icono de la bandeja se ve con el módulo "tray" de Waybar.
- Órdenes desde la terminal (con la app abierta):
    asistente --ajustes | --personajes | --chat | --comandos | --explicar
    asistente --siguiente | --anterior | --monitor | --ocultar | --salir
- Opcional: sudo pacman -S playerctl  (controlar la música)
- NO compartas este paquete: lleva tus fotos y videos.
`);
  console.log(`Paquete para Arch listo en ${dir}`);
}

(async () => {
  // --solo-arch: vuelve a generar dist-linux/arch sin recompilar.
  if (process.argv.includes('--solo-arch')) { armarArch(); return; }
  if (!exportarPersonajes()) { console.error('No hay personajes para incluir.'); process.exit(1); }
  await compilar();
  armarArch();
})().catch((e) => { console.error(e); process.exit(1); });
