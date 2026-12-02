// Compila nativo/ayudante.cs con el compilador de C# que trae Windows
// (.NET Framework 4). Solo recompila si el código cambió.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const fuente = path.join(__dirname, 'ayudante.cs');
const salida = path.join(__dirname, 'ayudante.exe');
const csc = path.join(process.env.WINDIR || 'C:\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

if (fs.existsSync(salida) && fs.statSync(salida).mtimeMs >= fs.statSync(fuente).mtimeMs) process.exit(0);
if (!fs.existsSync(csc)) { console.warn('No se encontró csc.exe; el ayudante nativo no se compiló.'); process.exit(0); }
execFileSync(csc, ['/nologo', '/optimize+', '/target:exe', '/platform:anycpu', '/out:' + salida, fuente], { stdio: 'inherit' });
console.log('Ayudante nativo compilado.');
