// Filtros sin dependencias (se prueban en tests/).

// ¿El correo es de un remitente silenciado? Se compara con la dirección
// (completa, dominio o subdominio) y, si el filtro es largo, con el nombre.
function estaSilenciado(m, silenciados = []) {
  const nombre = String(m?.de || '').toLocaleLowerCase();
  const dir = String(m?.deDireccion || '').toLocaleLowerCase();
  return silenciados.map(s => String(s).toLocaleLowerCase().trim()).filter(Boolean)
    .some(s => dir === s || dir.endsWith('@' + s) || dir.endsWith('.' + s) || (s.length > 3 && nombre.includes(s)));
}

module.exports = { estaSilenciado };
