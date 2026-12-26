// Carta real Bar Berango (32 platos) — precios exactos; promedio único de despacho: 25 min
const PREP_MINS = 25;
const MENU = [
  // Raciones
  { id:'chicharron', sec:'Raciones', name:'Chicharrón', price:5 },
  { id:'chorizo-arepa', sec:'Raciones', name:'Chorizo con arepa', price:4 },
  { id:'papas-rellenas', sec:'Raciones', name:'Papas rellenas', price:4 },
  { id:'empanadas', sec:'Raciones', name:'Empanadas', price:3 },
  { id:'tequenos', sec:'Raciones', name:'Porción de tequeños', price:7 },
  { id:'alitas', sec:'Raciones', name:'Alitas de pollo', price:8 },
  { id:'patatas', sec:'Raciones', name:'Patatas fritas', price:4 },
  { id:'maduro', sec:'Raciones', name:'Maduro aborrajado', price:4 },
  { id:'bofe', sec:'Raciones', name:'Bofe ahumado', price:8 },
  { id:'costilla', sec:'Raciones', name:'Costilla ahumada', price:10 },
  // Hot dogs
  { id:'perrito-sencillo', sec:'Hot dogs', name:'Perrito sencillo', price:6 },
  { id:'perrito-normal', sec:'Hot dogs', name:'Perrito normal', price:7 },
  { id:'perrito-especial', sec:'Hot dogs', name:'Perrito especial', price:9 },
  { id:'chori-perro', sec:'Hot dogs', name:'Chori perro', price:9 },
  { id:'perra', sec:'Hot dogs', name:'Perra', price:9 },
  // Hamburguesas
  { id:'holandesa', sec:'Hamburguesas', name:'Holandesa', price:7 },
  { id:'pollo-burguer', sec:'Hamburguesas', name:'De pollo burguer', price:9 },
  { id:'caballo-burguer', sec:'Hamburguesas', name:'A caballo burguer', price:8 },
  { id:'fantasma', sec:'Hamburguesas', name:'Fantasma burguer', price:14 },
  { id:'casa-burguer', sec:'Hamburguesas', name:'De la casa burguer', price:12 },
  // Salchipapas
  { id:'salchi-normal', sec:'Salchipapas', name:'Salchi normal', price:7 },
  { id:'salchi-carne', sec:'Salchipapas', name:'Salchi carne', price:12 },
  { id:'salchi-pollo', sec:'Salchipapas', name:'Salchi pollo', price:11 },
  { id:'salchi-mixta', sec:'Salchipapas', name:'Salchi mixta', price:15 },
  { id:'salchi-especial', sec:'Salchipapas', name:'Salchi especial', price:17 },
  { id:'salchi-costilla', sec:'Salchipapas', name:'Salchi costilla', price:18 },
  { id:'picada', sec:'Salchipapas', name:'Picada especial', price:35 },
  // Arepas
  { id:'arepa-queso', sec:'Arepas', name:'Arepa con queso', price:6 },
  { id:'arepa-carne', sec:'Arepas', name:'Arepa de carne', price:8 },
  { id:'arepa-pollo', sec:'Arepas', name:'Arepa de pollo', price:8 },
  { id:'arepa-especial', sec:'Arepas', name:'Arepa especial', price:11 },
  { id:'arepa-burguer', sec:'Arepas', name:'Arepa burguer', price:10 },
];
const SECTIONS = [...new Set(MENU.map(d => d.sec))];
module.exports = { MENU, SECTIONS, PREP_MINS };
