// DaveShop — lojas que vêm incluídas na app, pela ordem em que aparecem.
//
// Cada loja tem:
//   id    — identificador único, sem espaços nem acentos (ex.: "continente")
//   nome  — nome que aparece na app
//   cor   — cor do círculo com as iniciais (usada se não houver logo)
//   logo  — caminho da imagem do logo (256 × 256 px) dentro da pasta "logos",
//           ou null para mostrar o círculo com as iniciais

window.DAVESHOP_LOJAS = [
  { id: "pingo-doce",  nome: "Pingo Doce",  cor: "#8cc63f", logo: "logos/pingo-doce.png" },
  { id: "spar",        nome: "SPAR",        cor: "#00843d", logo: "logos/spar.png" },
  { id: "auchan",      nome: "Auchan",      cor: "#e2001a", logo: "logos/auchan.png" },
  { id: "continente",  nome: "Continente",  cor: "#e30613", logo: "logos/continente.png" },
  { id: "lidl",        nome: "LIDL",        cor: "#0050aa", logo: "logos/lidl.png" },
  { id: "bolama",      nome: "Bolama",      cor: "#1d3f8f", logo: "logos/bolama.png" },
  { id: "eleclerc",    nome: "E.Leclerc",   cor: "#0d70b6", logo: "logos/eleclerc.png" },
  { id: "intermarche", nome: "Intermarché", cor: "#e2231a", logo: "logos/intermarche.png" },
  { id: "belita",      nome: "Belita",      cor: "#f07d00", logo: "logos/belita.png" },
  { id: "mercadona",   nome: "Mercadona",   cor: "#00965e", logo: "logos/mercadona.png" }
];
