// DaveShop — links dos artigos nas lojas, preparados a partir da folha «DaveShop - Links dos produtos».
//
// A app aplica este ficheiro uma única vez por cada «versao»: cria os artigos que ainda não existem
// e guarda os links. Depois disso, os links mudam-se na própria app (ficha do artigo).
//
// Cada artigo tem:
//   nome  — nome do artigo, como aparece na app
//   links — { id da loja (ver lojas.js): link da página do artigo no site da loja }

window.DAVESHOP_LINKS = {
  versao: 'folha-2026-12-15-1',
  artigos: [
    {"nome": "Leite Davide", "links": {"pingo-doce": "https://www.pingodoce.pt/home/produtos/leite-e-bebidas-vegetais/leite/leite-sem-lactose%E2%80%8B/leite-uht-meio-gordo-sem-lactose-mimosa-574701.html"}},
    {"nome": "Leite João", "links": {"pingo-doce": "https://www.pingodoce.pt/home/produtos/leite-e-bebidas-vegetais/leite/leite-magro%E2%80%8B/leite-uht-magro-pingo-doce-48149.html"}},
    {"nome": "Papel Higiénico", "links": {}},
    {"nome": "Rolo de Cozinha", "links": {}},
    {"nome": "Detergente da Varanda", "links": {}},
    {"nome": "Detergente Sonasol", "links": {}},
    {"nome": "Detergente da Máquina da Louça", "links": {}},
    {"nome": "Detergente da Máquina da Roupa", "links": {}},
    {"nome": "Amaciador da Roupa", "links": {}},
    {"nome": "Arroz", "links": {}},
    {"nome": "Esparguete", "links": {}},
    {"nome": "Massa Cotovelo", "links": {}},
    {"nome": "Cereais", "links": {}},
    {"nome": "Atum", "links": {}},
    {"nome": "Chilli", "links": {}},
    {"nome": "Salsichas", "links": {}},
    {"nome": "Pizza", "links": {}},
    {"nome": "Cebola Congelada", "links": {}},
    {"nome": "Cogumelos", "links": {}},
    {"nome": "Sacos do Lixo", "links": {}}
  ]
};
