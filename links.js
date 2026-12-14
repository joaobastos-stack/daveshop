// DaveShop — links dos artigos nas lojas, preparados a partir da folha «DaveShop - Links dos produtos».
//
// A app aplica este ficheiro uma única vez por cada «versao»: cria os artigos que ainda não existem
// e guarda os links. Depois disso, os links mudam-se na própria app (ficha do artigo).
//
// Cada artigo tem:
//   nome  — nome do artigo, como aparece na app
//   links — { id da loja (ver lojas.js): link da página do artigo no site da loja }

window.DAVESHOP_LINKS = {
  versao: null,
  artigos: []
};
