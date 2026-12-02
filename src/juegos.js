// Minijuegos dentro del chat: piedra-papel-tijera, adivinanzas y trivia.
// Funcionan sin internet y sin IA (salvo la "trivia con IA", opcional).
(function () {
  const ADIVINANZAS = [
    ['Blanca por dentro, verde por fuera. Si quieres que te lo diga, espera.', 'La pera'],
    ['Tiene dientes y no come, tiene cabeza y no es hombre.', 'El ajo'],
    ['Vuelo de noche, duermo de día y nunca verás plumas en el ala mía.', 'El murciélago'],
    ['Oro parece, plata no es. El que no lo adivine, bien tonto es.', 'El plátano'],
    ['Cuanto más lavo, más sucia está.', 'El agua'],
    ['Tengo agujas y no sé coser, tengo números y no sé leer.', 'El reloj'],
    ['Me rompo si me nombras.', 'El silencio'],
    ['Sube llena y baja vacía; si no se da prisa, la sopa se enfría.', 'La cuchara'],
    ['Todos pasan por mí, yo nunca paso por nadie.', 'La puerta'],
    ['Tiene ojos y no ve, tiene agua y no la bebe.', 'El coco'],
    ['Lleva años en el mar y aún no sabe nadar.', 'La arena'],
    ['Mientras más grande, menos se ve.', 'La oscuridad'],
    ['Tiene hojas y no es árbol, tiene lomo y no es caballo.', 'El libro'],
    ['Si me nombras, desaparezco; si me tienes, quieres compartirme.', 'Un secreto'],
    ['Cuanto más quitas, más grande es.', 'Un agujero'],
    ['Tiene cuello y no cabeza, tiene brazos y no manos.', 'La camisa'],
    ['Es tuyo, pero los demás lo usan más que tú.', 'Tu nombre'],
    ['Va por el campo y no se mueve.', 'El camino'],
    ['Pica y no es abeja, tiene corona y no es reina.', 'La piña'],
    ['Viene de noche sin ser llamada y se va de día sin ser echada.', 'La luna (o las estrellas)'],
  ];

  const TRIVIA = [
    ['¿Cuál es el planeta más grande del sistema solar?', ['Saturno', 'Júpiter', 'Neptuno', 'Tierra'], 1, 'En Júpiter cabrían más de 1,300 Tierras.'],
    ['¿Cuántos huesos tiene un adulto?', ['186', '206', '226', '306'], 1, 'Los bebés nacen con unos 300, que se van fusionando.'],
    ['¿Qué animal es el mamífero más grande?', ['Elefante', 'Ballena azul', 'Jirafa', 'Orca'], 1, 'Su corazón pesa tanto como un auto pequeño.'],
    ['¿En qué país se encuentra Machu Picchu?', ['México', 'Bolivia', 'Perú', 'Chile'], 2, 'Fue construida por los incas en el siglo XV.'],
    ['¿Cuál es el océano más grande?', ['Atlántico', 'Índico', 'Pacífico', 'Ártico'], 2, 'Cubre casi un tercio de la superficie de la Tierra.'],
    ['¿Quién pintó la Mona Lisa?', ['Miguel Ángel', 'Leonardo da Vinci', 'Rafael', 'Botticelli'], 1, 'Leonardo trabajó en ella durante años.'],
    ['¿Qué gas respiramos para vivir?', ['Nitrógeno', 'Oxígeno', 'Helio', 'Dióxido de carbono'], 1, 'Aunque el aire es casi 78 % nitrógeno.'],
    ['¿Cuál es el río más largo de América?', ['Misisipi', 'Amazonas', 'Paraná', 'Bravo'], 1, 'El Amazonas también es el más caudaloso del mundo.'],
    ['¿Cuántos continentes se cuentan normalmente?', ['5', '6', '7', '8'], 2, 'Depende del modelo: en muchos países se enseñan 5 o 6.'],
    ['¿Qué instrumento tiene 88 teclas?', ['Órgano', 'Piano', 'Acordeón', 'Clavecín'], 1, '52 son blancas y 36 negras.'],
    ['¿Cuál es la capital de Canadá?', ['Toronto', 'Montreal', 'Ottawa', 'Vancouver'], 2, 'Ottawa fue elegida capital en 1857.'],
    ['¿Qué planeta es conocido como el planeta rojo?', ['Venus', 'Marte', 'Mercurio', 'Júpiter'], 1, 'Su color se debe al óxido de hierro.'],
    ['¿Cuántos lados tiene un hexágono?', ['5', '6', '7', '8'], 1, 'Las celdas de los panales de abejas son hexagonales.'],
    ['¿De qué color es la sangre de los pulpos?', ['Roja', 'Verde', 'Azul', 'Morada'], 2, 'Usa cobre en lugar de hierro para llevar oxígeno.'],
    ['¿En qué año llegó el ser humano a la Luna?', ['1965', '1969', '1972', '1975'], 1, 'Fue la misión Apolo 11.'],
    ['¿Cuál es el idioma con más hablantes nativos?', ['Inglés', 'Español', 'Chino mandarín', 'Hindi'], 2, 'El español ocupa el segundo lugar.'],
    ['¿Qué vitamina nos da el sol?', ['A', 'C', 'D', 'K'], 2, 'La piel la produce con la luz ultravioleta.'],
    ['¿Cuál es el metal más caro de estos?', ['Plata', 'Cobre', 'Oro', 'Aluminio'], 2, 'El oro casi no se oxida.'],
    ['¿Qué animal puede dormir de pie?', ['Caballo', 'Perro', 'Gato', 'Conejo'], 0, 'Sus patas tienen un mecanismo que las bloquea.'],
    ['¿Cuántos minutos tiene un día?', ['1,240', '1,440', '1,640', '2,400'], 1, '24 horas × 60 minutos.'],
    ['¿Qué país tiene forma de bota?', ['Grecia', 'Italia', 'Portugal', 'Croacia'], 1, 'La "punta" es la región de Calabria.'],
    ['¿Cuál es el desierto cálido más grande del mundo?', ['Gobi', 'Atacama', 'Sahara', 'Kalahari'], 2, 'La Antártida es el desierto más grande si se cuentan los fríos.'],
    ['¿Qué fruta es tradicional comer 12 en Año Nuevo en México?', ['Fresas', 'Uvas', 'Cerezas', 'Aceitunas'], 1, 'Una por cada campanada, pidiendo un deseo.'],
    ['¿Cuál es el hueso más largo del cuerpo?', ['Húmero', 'Tibia', 'Fémur', 'Columna'], 2, 'Está en el muslo.'],
    ['¿Qué científico propuso la teoría de la relatividad?', ['Newton', 'Einstein', 'Galileo', 'Tesla'], 1, 'La relatividad especial es de 1905.'],
    ['¿Cuántas patas tiene una araña?', ['6', '8', '10', '12'], 1, 'Los insectos tienen 6; las arañas no son insectos.'],
    ['¿Qué civilización construyó Chichén Itzá?', ['Azteca', 'Maya', 'Olmeca', 'Inca'], 1, 'Está en Yucatán, México.'],
    ['¿Cuál es el animal terrestre más rápido?', ['León', 'Guepardo', 'Caballo', 'Antílope'], 1, 'Puede superar los 100 km/h en carreras cortas.'],
    ['¿Qué se mide en decibeles?', ['La luz', 'El sonido', 'El calor', 'La presión'], 1, 'Una conversación normal ronda los 60 dB.'],
    ['¿Cuál es el país más grande del mundo?', ['Canadá', 'China', 'Rusia', 'Estados Unidos'], 2, 'Abarca 11 husos horarios.'],
  ];

  const azar = (n) => Math.floor(Math.random() * n);
  const barajar = (l) => { const a = [...l]; for (let i = a.length - 1; i > 0; i--) { const j = azar(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // ctx: { agregarMensaje(clase, html) -> div, expresion(clave), celebrar(texto), api }
  function crear(ctx) {
    let puntos = { tu: 0, yo: 0 };
    let ordenAdivinanzas = barajar(ADIVINANZAS.keys());
    let ordenTrivia = barajar(TRIVIA.keys());

    function burbuja(titulo) {
      const div = ctx.agregarMensaje('asistente juego', '');
      const h = document.createElement('strong'); h.textContent = titulo;
      const cuerpo = document.createElement('div'); cuerpo.className = 'juego-cuerpo';
      div.append(h, cuerpo);
      return cuerpo;
    }
    function boton(texto, fn, clase = '') {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = texto; b.className = clase;
      b.addEventListener('click', fn);
      return b;
    }
    function filaBotones(...botones) { const d = document.createElement('div'); d.className = 'juego-opciones'; d.append(...botones); return d; }
    function parrafo(texto) { const p = document.createElement('p'); p.textContent = texto; return p; }

    function menu() {
      const c = burbuja('🎲 ¿A qué jugamos?');
      c.append(filaBotones(
        boton('✊ Piedra, papel o tijera', ppt),
        boton('🤔 Adivinanza', adivinanza),
        boton('❓ Trivia', () => trivia()),
        boton('✨ Trivia con IA', triviaIA),
      ));
    }

    // ---------- Piedra, papel o tijera ----------
    const JUGADAS = [['piedra', '✊'], ['papel', '✋'], ['tijera', '✌️']];
    function ppt() {
      const c = burbuja('✊ Piedra, papel o tijera');
      c.append(parrafo(`Marcador: tú ${puntos.tu} · yo ${puntos.yo}. ¡Elige!`));
      const fila = filaBotones(...JUGADAS.map(([n, e], i) => boton(`${e} ${n}`, () => jugar(i))));
      c.append(fila);
      function jugar(tuya) {
        fila.querySelectorAll('button').forEach(b => { b.disabled = true; });
        const mia = azar(3);
        const r = (tuya - mia + 3) % 3; // 0 empate, 1 ganas tú, 2 gano yo
        let texto;
        if (r === 0) { texto = '¡Empate!'; ctx.expresion('sorpresa'); }
        else if (r === 1) { puntos.tu++; texto = '¡Ganaste! 🎉'; ctx.expresion('sorpresa'); }
        else { puntos.yo++; texto = '¡Gané yo! 😄'; ctx.expresion('alegria'); }
        c.append(parrafo(`Tú: ${JUGADAS[tuya][1]} · Yo: ${JUGADAS[mia][1]} → ${texto}  (tú ${puntos.tu} · yo ${puntos.yo})`));
        c.append(filaBotones(boton('Otra vez', ppt), boton('Otro juego', menu)));
        if (r === 1 && puntos.tu % 3 === 0) ctx.celebrar('¡Eres imbatible! 🏆');
      }
    }

    // ---------- Adivinanzas ----------
    function adivinanza() {
      if (!ordenAdivinanzas.length) ordenAdivinanzas = barajar(ADIVINANZAS.keys());
      const [texto, respuesta] = ADIVINANZAS[ordenAdivinanzas.pop()];
      const c = burbuja('🤔 Adivina adivinador');
      c.append(parrafo(texto));
      ctx.expresion('pensando');
      const ver = boton('Ver respuesta', () => {
        ver.remove();
        c.append(parrafo(`👉 ${respuesta}`));
        c.append(filaBotones(boton('Otra adivinanza', adivinanza), boton('Otro juego', menu)));
        ctx.expresion('alegria');
      });
      c.append(filaBotones(ver));
    }

    // ---------- Trivia ----------
    function siguienteLocal() {
      if (!ordenTrivia.length) ordenTrivia = barajar(TRIVIA.keys());
      const [pregunta, opciones, correcta, dato] = TRIVIA[ordenTrivia.pop()];
      return { pregunta, opciones, correcta, dato };
    }

    // Hace una ronda de preguntas (por defecto 5 locales) y da el resultado.
    function trivia(preguntas) {
      const lista = preguntas && preguntas.length ? preguntas : Array.from({ length: 5 }, siguienteLocal);
      let i = 0, aciertos = 0;
      const titulo = preguntas ? '✨ Trivia con IA' : '❓ Trivia';
      const mostrar = () => {
        const p = lista[i];
        const c = burbuja(`${titulo} · ${i + 1}/${lista.length}`);
        c.append(parrafo(p.pregunta));
        const fila = filaBotones(...p.opciones.map((o, k) => boton(o, () => responder(k))));
        c.append(fila);
        function responder(k) {
          const botones = [...fila.querySelectorAll('button')];
          botones.forEach((b, j) => { b.disabled = true; if (j === p.correcta) b.classList.add('correcta'); else if (j === k) b.classList.add('incorrecta'); });
          const bien = k === p.correcta;
          if (bien) aciertos++;
          ctx.expresion(bien ? 'alegria' : 'tristeza');
          c.append(parrafo(`${bien ? '✅ ¡Correcto!' : `❌ Era: ${p.opciones[p.correcta]}.`} ${p.dato || ''}`));
          i++;
          if (i < lista.length) c.append(filaBotones(boton('Siguiente', mostrar)));
          else {
            const final = burbuja('🏁 Resultado');
            final.append(parrafo(`Acertaste ${aciertos} de ${lista.length}. ${aciertos === lista.length ? '¡Perfecto!' : aciertos >= lista.length / 2 ? '¡Muy bien!' : '¡La próxima te va mejor!'}`));
            final.append(filaBotones(boton('Jugar otra vez', () => trivia()), boton('Otro juego', menu)));
            if (aciertos === lista.length) ctx.celebrar('¡Todas correctas! 🏆');
          }
        }
      };
      mostrar();
    }

    function triviaIA() {
      const c = burbuja('✨ Trivia con IA');
      c.append(parrafo('¿De qué tema? (usa la IA elegida en Ajustes)'));
      const entrada = document.createElement('input');
      entrada.placeholder = 'Ej.: películas de Pixar, historia de México…';
      entrada.className = 'juego-entrada';
      const ir = boton('Crear preguntas', async () => {
        ir.disabled = true; entrada.disabled = true;
        ir.textContent = 'Pensando…';
        ctx.expresion('pensando');
        const r = await ctx.api.triviaIA(entrada.value);
        if (!r.ok || !r.preguntas.length) {
          c.append(parrafo(r.error ? `No pude crear la trivia: ${r.error}` : 'No pude crear preguntas. Juguemos con las mías.'));
          ctx.expresion('tristeza');
          c.append(filaBotones(boton('Trivia normal', () => trivia())));
          return;
        }
        ir.textContent = '¡Listo!';
        trivia(r.preguntas);
      });
      entrada.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); ir.click(); } });
      c.append(entrada, filaBotones(ir));
      setTimeout(() => entrada.focus(), 50);
    }

    return { menu };
  }

  window.Juegos = { crear };
})();
