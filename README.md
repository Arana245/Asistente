# Asistente de escritorio

Personajes que viven en tu escritorio de Windows, caminan por la pantalla y te ayudan desde un chat.

## Instalarlo

Ejecuta **`dist\Asistente Setup 1.0.0.exe`**. Crea accesos en el menú Inicio y el escritorio y se desinstala desde Configuración → Aplicaciones. Como el instalador no está firmado digitalmente, Windows puede mostrar “Windows protegió tu PC”: pulsa **Más información → Ejecutar de todas formas**.

Para generar el instalador otra vez después de cambiar el código: `npm run dist`.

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
  - 🎤 dictado por voz: pulsa, habla y vuelve a pulsar. Se transcribe en tu PC con Whisper; la primera vez descarga el modelo.

## Qué puede hacer

Pídeselo con tus palabras:

- **Recordatorios:** “recuérdame en 20 minutos sacar la ropa”, “recuérdame mañana a las 9 llamar al doctor”. A la hora, el personaje camina hacia ti y sale una notificación de Windows.
- **Notas y pendientes:** “anota que el viernes pago la luz”, “¿qué tengo pendiente?”, “ya pagué la luz”.
- **Pomodoro:** “empieza un pomodoro”. Verás el tiempo sobre el personaje.
- **Abrir cosas:** “abre Spotify”, “abre youtube.com”, “busca recetas de pasta”.
- **Ver tu pantalla:** “¿qué significa este error?”.
- **Correo (Gmail y Hotmail):** avisa cuando llega un correo nuevo (por defecto solo los importantes) y responde a “¿tengo correos nuevos?”. Solo lee: nunca envía, borra ni marca como leído. Se configura en Ajustes → Correo (Gmail con contraseña de aplicación; Hotmail con inicio de sesión de Microsoft, de solo lectura). Opcionalmente resume cada correo con IA.
- **Memoria:** recuerda lo que le cuentas de ti (nombre, gustos…) aunque cierres la app. Se ve y se edita en Ajustes → Memoria.

Además:

- **Expresiones:** en Ajustes → Personajes sube fotos del mismo personaje (alegría, pensando, sorpresa, tristeza, saludando) y cambiará de cara según lo que diga.
- **Varios personajes a la vez**, que de vez en cuando platican entre ellos.
- **Bienestar:** avisos para tomar agua, estirarte y descansar la vista (Ajustes → Bienestar).
- **Movimiento:** respira, voltea a ver el cursor, camina sola, salta, se columpia al arrastrarla y se duerme si no usas la PC.

## Inteligencia

- **Claude (nube):** pega tu clave de API de <https://console.anthropic.com/settings/keys> en Ajustes → Inteligencia. Se guarda cifrada con tu cuenta de Windows. Cobro por uso.
- **OpenAI (nube):** pega tu clave de API de <https://platform.openai.com/api-keys> y elige el modelo (con “Ver los modelos de mi cuenta”). Es un cobro por uso aparte de la suscripción de ChatGPT.
- **Ollama (local, gratis):** instala <https://ollama.com/download>, ejecuta `ollama pull llama3.2` y elige Ollama en Ajustes.

## Consumo de recursos

- Con el chat cerrado, la ventana mide solo lo que el personaje.
- La animación va a 10–15 cuadros por segundo (según cuántos personajes haya) y se detiene sola si la ventana queda tapada.
- El modelo de voz solo se carga al usar 🎤 y se libera a los 3 minutos.
- **Modo ahorro** (menú o Ajustes → General): animación mínima, sin caminar ni seguir el cursor.
- Cada personaje extra en pantalla suma trabajo a la tarjeta de video: si notas la PC lenta, deja menos personajes o activa el modo ahorro.

## Dónde se guardan los datos

`%APPDATA%\asistente-escritorio\`: `config.json` (ajustes, memoria, notas, recordatorios), `personajes\` (imágenes) y `conversaciones\`.
