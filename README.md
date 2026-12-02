# Asistente de escritorio

Personajes que viven en tu escritorio de Windows, caminan por la pantalla y te ayudan desde un chat.

## Instalarlo

Ejecuta **`dist\Asistente Setup 1.1.0.exe`**. Crea accesos en el menú Inicio y el escritorio y se desinstala desde Configuración → Aplicaciones. Como el instalador no está firmado digitalmente, Windows puede mostrar “Windows protegió tu PC”: pulsa **Más información → Ejecutar de todas formas**.

Para generar el instalador otra vez después de cambiar el código: `npm run dist` (compila también el ayudante nativo `nativo/ayudante.cs` con el compilador de C# que trae Windows).

**Actualizaciones automáticas:** la versión instalada revisa las versiones publicadas en GitHub Releases al arrancar y cada 6 horas, las descarga en segundo plano y las instala al cerrar. Para publicar una versión: sube el número en `package.json` y crea un *release* en GitHub con el instalador, su `.blockmap` y `latest.yml` (todo sale en `dist/`).

## Abrirlo en modo desarrollo

- Doble clic en **`Iniciar asistente.vbs`**, o `npm start`.
- No abras a la vez la versión instalada y la de desarrollo: comparten los mismos datos y solo puede correr una.

## Usarlo

- **Clic** en el personaje → abre o cierra el chat.
- **Ctrl + Espacio** (desde cualquier programa) → abre el chat. Se puede cambiar en Ajustes → General.
- **Arrastrar** → lo mueves. **Clic derecho** → menú (personajes en pantalla, Pomodoro, tamaño, modo ahorro, ajustes).
- En el chat: `Enter` envía, `Shift+Enter` salto de línea, `Esc` detiene o cierra.
  - 📋 adjunta lo que copiaste. Si al abrir el chat hay texto copiado, te ofrece **Resumir / Traducir / Corregir / Explicar**.
  - 📷 adjunta una captura de tu pantalla (las ventanas del asistente se ocultan para la foto).
  - ✂️ adjunta solo una zona de la pantalla (arrastras para elegirla).
  - 🎤 dictado por voz: pulsa, habla y vuelve a pulsar. Se transcribe en tu PC con Whisper; la primera vez descarga el modelo.
  - 🎲 minijuegos: piedra-papel-tijera, adivinanzas, trivia y trivia con IA.
- **Suelta un archivo** (PDF, imagen o texto) sobre el personaje y te ofrece resumirlo, traducirlo o explicarlo. Con Ollama no se pueden leer PDF.

## Qué puede hacer

Pídeselo con tus palabras:

- **Recordatorios:** “recuérdame en 20 minutos sacar la ropa”, “recuérdame mañana a las 9 llamar al doctor”, y repetidos: “cada lunes a las 8”, “de lunes a viernes a las 7”, “el 15 de cada mes”. A la hora, el personaje camina hacia ti y sale una notificación de Windows.
- **Agenda:** “¿qué tengo hoy?”, “¿a qué hora es mi cita del jueves?” (calendarios conectados).
- **Preparar reuniones:** en Ajustes → Calendario, reúne la próxima cita, su lugar y las notas/correos recientes relacionados con el título.
- **Clima:** “¿va a llover hoy?”, “¿cómo estará el fin de semana?”. Avisos opcionales de lluvia próxima o mucho calor (Ajustes → Rutina y clima).
- **Resumen de la mañana:** la primera vez que usas la PC cada día te saluda con tus eventos, pendientes, recordatorios, clima y correos sin leer. Los lunes incluye cómo te fue la semana.
- **Música y volumen:** “pausa la música”, “siguiente canción”, “sube el volumen”.
- **Archivos y carpetas:** “abre Descargas”, “busca el PDF de la factura de octubre”, “ordena mis Descargas” (siempre pide confirmación y se puede deshacer).
- **Rendimiento de la PC:** “¿por qué está lenta mi PC?”, o activa el **panel de rendimiento** (CPU, memoria, disco, red y GPU, como el Administrador de tareas) desde el menú de la bandeja, Ajustes → General o Ctrl + Shift + K. Se puede mover arrastrándolo.
- **Estadísticas:** tiempo frente a la PC, Pomodoros y pendientes terminados por día (Ajustes → Estadísticas, o “¿cómo me fue esta semana?”).
- **Notas y pendientes:** “anota que el viernes pago la luz”, “¿qué tengo pendiente?”, “ya pagué la luz”.
- **Pomodoro:** “empieza un pomodoro”. Verás el tiempo sobre el personaje.
- **Abrir cosas:** “abre Spotify”, “abre youtube.com”, “busca recetas de pasta”.
- **Ver tu pantalla:** “¿qué significa este error?”.
- **Calendario (Google y Outlook):** consulta eventos de los próximos 7 días y recibe avisos hasta 10 minutos antes. Solo lectura; requiere conectar cada cuenta.
- **Correo (Gmail y Hotmail):** avisa cuando llega un correo nuevo (por defecto solo los importantes) y responde a “¿tengo correos nuevos?”. Solo lee: nunca envía, borra ni marca como leído. Se configura en Ajustes → Correo (Gmail con contraseña de aplicación; Hotmail con inicio de sesión de Microsoft, de solo lectura). Opcionalmente resume cada correo con IA.
- **Filtros de correo:** en Ajustes → Correo puedes silenciar remitentes o dominios, uno por línea.
- **Memoria:** recuerda lo que le cuentas de ti (nombre, gustos…) aunque cierres la app. Se ve y se edita en Ajustes → Memoria.

Además:

- **Comandos rápidos:** `Ctrl + Shift + K` abre un panel para chat, tareas, correo, calendario, Pomodoro, aplicaciones, sitios, notas y recordatorios.
- **Atajo de voz:** `Ctrl + Shift + M` empieza o detiene el dictado del chat. El micrófono solo se activa al pulsarlo.
- **Rutinas diarias:** en Ajustes → Rutina y clima puedes programar a una hora mostrar el resumen, iniciar un Pomodoro o abrir el chat.
- **Centro de avisos:** conserva los avisos recientes; puedes marcarlos como leídos o posponerlos 10 minutos.
- **Horario de descanso:** configura horas diarias para ocultar los personajes y posponer avisos hasta que termine el descanso.

- **Expresiones:** en Ajustes → Personajes sube fotos del mismo personaje (alegría, pensando, sorpresa, tristeza, saludando) y cambiará de cara según lo que diga.
- **Personalidad propia:** cada personaje tiene su forma de hablar, sus temas favoritos y su propia memoria (Ajustes → Personajes).
- **Varios personajes a la vez**, que de vez en cuando caminan uno hacia el otro, se saludan y platican.
- **Reacciones:** celebran cuando terminas un Pomodoro o un pendiente, bostezan de noche y se ponen un adorno de temporada (Navidad, Halloween, Día de Muertos, tu cumpleaños…).
- **Pantalla completa:** si juegas, ves un video o presentas, se ocultan y guardan los avisos para después.
- **Respaldo:** Ajustes → General → Crear respaldo / Restaurar respaldo (sin claves ni contraseñas).
- **Bienestar:** avisos para tomar agua, estirarte y descansar la vista (Ajustes → Bienestar).
- **Movimiento:** respira, voltea a ver el cursor, camina sola, salta, se columpia al arrastrarla y se duerme si no usas la PC.

## Inteligencia

- **Claude (nube):** pega tu clave de API de <https://console.anthropic.com/settings/keys> en Ajustes → Inteligencia. Se guarda cifrada con tu cuenta de Windows. Cobro por uso.
- **OpenAI (nube):** pega tu clave de API de <https://platform.openai.com/api-keys> y elige el modelo (con “Ver los modelos de mi cuenta”). Es un cobro por uso aparte de la suscripción de ChatGPT.
- **Ollama (local, gratis):** instala <https://ollama.com/download>, ejecuta `ollama pull llama3.2` y elige Ollama en Ajustes.

## Consumo de recursos

- Con el chat cerrado, la ventana mide solo lo que el personaje.
- La animación usa como máximo 12 cuadros por segundo y baja al mostrar varios personajes; al dormir baja a 2. El lienzo limita la resolución para reducir el uso de GPU.
- El modelo de voz solo se carga al usar 🎤, usa como máximo dos hilos de CPU en modo WASM y se libera tras un minuto sin dictar.
- **Modo ahorro** (menú o Ajustes → General): animación a 4 cuadros por segundo, sin movimientos aleatorios, paseos ni seguimiento del cursor.
- Cada personaje extra en pantalla suma trabajo a la tarjeta de video: si notas la PC lenta, deja menos personajes o activa el modo ahorro.
- Un ayudante nativo muy pequeño (`ayudante.exe`, ~5 KB) detecta la pantalla completa y envía las teclas multimedia sin abrir PowerShell. Mide el rendimiento solo mientras el panel está visible (≈0.3 % de un núcleo).
- El clima, las actualizaciones y el calendario se consultan pocas veces y con caché; las estadísticas se guardan cada 5 minutos.

## Dónde se guardan los datos

`%APPDATA%\asistente-escritorio\`: `config.json` (ajustes, memoria, notas, recordatorios), `personajes\` (imágenes) y `conversaciones\`.
