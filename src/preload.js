// Puente seguro entre las páginas y el proceso principal.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const escuchar = (canal) => (fn) => {
  const h = (_e, dato) => fn(dato);
  ipcRenderer.on(canal, h);
  return () => ipcRenderer.removeListener(canal, h);
};
const invocar = (canal) => (dato) => ipcRenderer.invoke(canal, dato);
const enviar = (canal) => (dato) => ipcRenderer.send(canal, dato);

contextBridge.exposeInMainWorld('asistente', {
  // estado
  obtenerEstado: invocar('obtener-estado'),
  alCambiarEstado: escuchar('estado'),

  // ventana del personaje
  ignorarMouse: enviar('ignorar-mouse'),
  moverVentana: (dx, dy) => ipcRenderer.send('mover-ventana', { dx, dy }),
  chatVisible: invocar('chat-visible'),
  enfocar: enviar('enfocar'),
  menuContextual: enviar('menu-contextual'),
  abrirAjustes: enviar('abrir-ajustes'),
  comandoEjecutar: invocar('comando-ejecutar'),
  abrirEnlace: enviar('abrir-enlace'),
  obtenerLimites: invocar('obtener-limites'),
  leerPortapapeles: invocar('leer-portapapeles'),
  capturarPantalla: invocar('capturar-pantalla'),
  detenerPomodoro: enviar('pomodoro-detener'),
  alAbrirChat: escuchar('abrir-chat'),
  alCursor: escuchar('cursor'),
  alDormir: escuchar('dormir'),
  alAviso: escuchar('aviso'),
  alPomodoro: escuchar('pomodoro'),
  alDecir: escuchar('decir'),
  alChatBorrado: escuchar('chat-borrado'),
  alReaccion: escuchar('reaccion'),
  alCaminarA: escuchar('caminar-a'),
  alJuegos: escuchar('juegos'),
  capturarZona: invocar('capturar-zona'),
  // Archivos soltados sobre el personaje: se pasan sus rutas al proceso principal.
  rutaDeArchivo: (archivo) => webUtils.getPathForFile(archivo),
  soltarArchivos: invocar('archivos-soltados'),
  triviaIA: invocar('trivia-ia'),
  alRecorteImagen: escuchar('recorte-imagen'),
  recorteListo: enviar('recorte-listo'),
  alMedidas: escuchar('medidas'),
  monitorMostrar: invocar('monitor-mostrar'),
  monitorMenu: enviar('monitor-menu'),

  // chat
  enviar: invocar('chat-enviar'),
  historial: invocar('historial'),
  cancelar: enviar('chat-cancelar'),
  reiniciarChat: enviar('chat-reiniciar'),
  alTexto: escuchar('chat-delta'),
  alExpresion: escuchar('chat-expresion'),
  alHerramienta: escuchar('chat-herramienta'),

  // ajustes
  agregarPersonaje: invocar('agregar-personaje'),
  agregarExpresion: invocar('agregar-expresion'),
  quitarExpresion: invocar('quitar-expresion'),
  editarPersonaje: invocar('editar-personaje'),
  eliminarPersonaje: invocar('eliminar-personaje'),
  mostrarPersonaje: invocar('mostrar-personaje'),
  guardarAjustes: invocar('guardar-ajustes'),
  probarIA: invocar('probar-ia'),
  memoriaAgregar: invocar('memoria-agregar'),
  memoriaBorrar: invocar('memoria-borrar'),
  notaAgregar: invocar('nota-agregar'),
  notaMarcar: invocar('nota-marcar'),
  notaBorrar: invocar('nota-borrar'),
  recordatorioCancelar: invocar('recordatorio-cancelar'),
  conversacionesBorrar: invocar('conversaciones-borrar'),
  platicaAhora: invocar('platica-ahora'),
  modelosOpenAI: invocar('openai-modelos'),
  chatgptConectar: invocar('chatgpt-conectar'),
  chatgptCancelar: invocar('chatgpt-cancelar'),
  chatgptDesconectar: invocar('chatgpt-desconectar'),
  chatgptModelos: invocar('chatgpt-modelos'),
  correoAgregarGmail: invocar('correo-agregar-gmail'),
  correoIniciarOutlook: invocar('correo-iniciar-outlook'),
  correoCancelarOutlook: invocar('correo-cancelar-outlook'),
  correoQuitar: invocar('correo-quitar'),
  correoOpciones: invocar('correo-opciones'),
  calendarioGoogleConectar: invocar('calendario-google-conectar'),
  calendarioMicrosoftConectar: invocar('calendario-microsoft-conectar'),
  calendarioCancelar: invocar('calendario-cancelar'),
  calendarioDesconectar: invocar('calendario-desconectar'),
  calendarioActualizar: invocar('calendario-actualizar'),
  avisoMarcar: invocar('aviso-marcar'),
  avisoPosponer: invocar('aviso-posponer'),
  avisosLimpiar: invocar('avisos-limpiar'),
  climaBuscar: invocar('clima-buscar'),
  climaElegir: invocar('clima-elegir'),
  climaProbar: invocar('clima-probar'),
  rutinaGuardar: invocar('rutina-guardar'),
  resumenAhora: invocar('resumen-ahora'),
  respaldoExportar: invocar('respaldo-exportar'),
  respaldoImportar: invocar('respaldo-importar'),
  actualizacionBuscar: invocar('actualizacion-buscar'),
  actualizacionInstalar: invocar('actualizacion-instalar'),
  alCorreoError: escuchar('correo-error'),
  alIrA: escuchar('ir-a'),
});
