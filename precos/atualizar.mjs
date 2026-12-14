// DaveShop — vai buscar os preços às páginas dos artigos nos sites das lojas.
//
// Só corre no GitHub, quando a app carrega em «Atualizar preços» (ver .github/workflows/precos.yml).
// Recebe o pedido da app na variável PEDIDO:  { id, itens: [ { p: artigo, l: loja, u: link } ] }
// e grava o resultado em <pasta>/<id>.json:   { id, quando, resultados: [ { p, l, u, preco (cêntimos) | null, erro } ] }
//
// Uso: node precos/atualizar.mjs <pasta-dos-resultados>

import { mkdir, writeFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MANTER = 40; // quantos resultados antigos ficam guardados no ramo «precos»
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MIN = 1, MAX = 100000; // um preço válido fica entre 0,01 € e 1000 €

// ---------- Ler o pedido da app ----------
export function lerPedido(texto) {
  let d;
  try { d = JSON.parse(texto); } catch (e) { throw new Error('Pedido inválido (não é JSON)'); }
  if (!d || typeof d.id !== 'string' || !/^[a-z0-9]{6,24}$/.test(d.id)) throw new Error('Pedido sem identificador válido');
  if (!Array.isArray(d.itens) || !d.itens.length || d.itens.length > 500) throw new Error('Pedido sem artigos, ou com demasiados');
  const itens = d.itens.map(x => {
    const p = String(x && x.p || ''), l = String(x && x.l || ''), u = String(x && x.u || '');
    if (!/^[a-z0-9]{1,40}$/i.test(p) || !/^[a-z0-9_-]{1,40}$/i.test(l)) throw new Error('Artigo ou loja com identificador inválido');
    let ok = false;
    try { const url = new URL(u); ok = url.protocol === 'https:' || url.protocol === 'http:'; } catch (e) {}
    return { p, l, u, invalido: !ok };
  });
  return { id: d.id, itens };
}

// ---------- Preços ----------
// Aceita 1.29, "1.29", "1,29 €", "1.234,56", "€ 2,99"
export function paraCentimos(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v == null ? '' : v).replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const virg = s.lastIndexOf(','), ponto = s.lastIndexOf('.');
  if (virg > ponto) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
const valido = c => Number.isInteger(c) && c >= MIN && c <= MAX;

const ent = s => String(s).replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// Dados estruturados (schema.org) que muitas lojas põem na página: <script type="application/ld+json">
function blocosJsonLd(html) {
  const out = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const t = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, '');
    try { out.push(JSON.parse(t)); } catch (e) {
      try { out.push(JSON.parse(t.replace(/[\u0000-\u001f]+/g, ' '))); } catch (e2) {}
    }
  }
  return out;
}
const eTipo = (o, t) => o && (o['@type'] === t || (Array.isArray(o['@type']) && o['@type'].includes(t)));
function precoDeOferta(o) {
  if (!o) return null;
  if (Array.isArray(o)) { for (const x of o) { const c = precoDeOferta(x); if (c != null) return c; } return null; }
  if (typeof o !== 'object') return null;
  for (const k of ['price', 'lowPrice']) {
    const c = paraCentimos(o[k]);
    if (valido(c)) return c;
  }
  if (o.priceSpecification) return precoDeOferta(o.priceSpecification);
  if (o.offers) return precoDeOferta(o.offers);
  return null;
}
function procurarProduto(no, fundo = 0) {
  if (!no || typeof no !== 'object' || fundo > 8) return null;
  if (Array.isArray(no)) { for (const x of no) { const c = procurarProduto(x, fundo + 1); if (c != null) return c; } return null; }
  if ((eTipo(no, 'Product') || eTipo(no, 'IndividualProduct') || eTipo(no, 'ProductGroup')) && no.offers) {
    const c = precoDeOferta(no.offers);
    if (c != null) return c;
  }
  for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item', 'hasVariant']) {
    if (no[k]) { const c = procurarProduto(no[k], fundo + 1); if (c != null) return c; }
  }
  return null;
}

// Extratores próprios de cada loja (para sites onde os métodos gerais não chegam).
// Chave: parte final do domínio. Devolvem o preço em cêntimos, ou null.
const EXTRATORES = {
  // Intermarché: os dados do artigo vêm dentro da página, em "prix":{"prixBarre":…,"prixKg":…,"prix":1.09}
  'intermarche.pt': html => {
    const m = html.match(/"prix"\s*:\s*\{[^{}]*?"prix"\s*:\s*([\d.]+)/);
    return m ? paraCentimos(Number(m[1])) : null;
  }
};

// Lojas feitas em Salesforce Commerce Cloud (Pingo Doce, Continente, Auchan…):
// <span class="sales"> <span class="value" content="1.00"></span> 1,00 € </span>
// O preço riscado (antes da promoção) fica noutro sítio, por isso procura-se só dentro de «sales».
function precoSales(html) {
  const m = html.match(/class\s*=\s*["'][^"']*\bsales\b[^"']*["'][^>]*>\s*(?:<[^>]+>\s*)?<[^>]*class\s*=\s*["'][^"']*\bvalue\b[^"']*["'][^>]*content\s*=\s*["']([^"']+)["']/i);
  return m ? paraCentimos(ent(m[1])) : null;
}

export function extrairPreco(html, url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) {}
  for (const dom of Object.keys(EXTRATORES)) {
    if (host === dom || host.endsWith('.' + dom)) {
      const c = EXTRATORES[dom](html, url);
      if (valido(c)) return { preco: c, fonte: dom };
    }
  }
  for (const bloco of blocosJsonLd(html)) {
    const c = procurarProduto(bloco);
    if (valido(c)) return { preco: c, fonte: 'json-ld' };
  }
  const s = precoSales(html);
  if (valido(s)) return { preco: s, fonte: 'sales' };
  // <meta itemprop="price" content="1.29"> ou <span itemprop="price" content="1.29">
  let m = html.match(/<[^>]*itemprop\s*=\s*["']price["'][^>]*content\s*=\s*["']([^"']+)["']/i) ||
          html.match(/<[^>]*content\s*=\s*["']([^"']+)["'][^>]*itemprop\s*=\s*["']price["']/i);
  if (m) { const c = paraCentimos(ent(m[1])); if (valido(c)) return { preco: c, fonte: 'itemprop' }; }
  // <meta property="product:price:amount" content="1.29">
  m = html.match(/<meta[^>]*property\s*=\s*["'](?:product|og):price:amount["'][^>]*content\s*=\s*["']([^"']+)["']/i) ||
      html.match(/<meta[^>]*content\s*=\s*["']([^"']+)["'][^>]*property\s*=\s*["'](?:product|og):price:amount["']/i);
  if (m) { const c = paraCentimos(ent(m[1])); if (valido(c)) return { preco: c, fonte: 'meta' }; }
  return null;
}

// ---------- Ir buscar as páginas ----------
async function obterPagina(url) {
  const r = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-PT,pt;q=0.9,en;q=0.7'
    }
  });
  if (r.status === 403 || r.status === 429) throw new Error('o site bloqueou o pedido (' + r.status + ')');
  if (r.status === 404) throw new Error('a página já não existe (404)');
  if (!r.ok) throw new Error('o site respondeu com erro ' + r.status);
  return await r.text();
}

const espera = ms => new Promise(r => setTimeout(r, ms));

export async function processar(pedido, obter = obterPagina) {
  const porLink = new Map(); // o mesmo link só é visitado uma vez
  const ultimoPorSite = new Map();
  const resultados = [];
  for (const it of pedido.itens) {
    let res;
    if (it.invalido) res = { preco: null, erro: 'link inválido' };
    else if (porLink.has(it.u)) res = porLink.get(it.u);
    else {
      const host = new URL(it.u).hostname;
      const desde = Date.now() - (ultimoPorSite.get(host) || 0);
      if (desde < 1500) await espera(1500 - desde); // não sobrecarregar o site da loja
      ultimoPorSite.set(host, Date.now());
      try {
        const html = await obter(it.u);
        const e = extrairPreco(html, it.u);
        res = e ? { preco: e.preco, erro: null, fonte: e.fonte } : { preco: null, erro: 'preço não encontrado na página' };
      } catch (err) {
        res = { preco: null, erro: err && err.name === 'TimeoutError' ? 'o site demorou demasiado a responder' : String(err && err.message || err) };
      }
      porLink.set(it.u, res);
      console.log((res.preco != null ? '✓ ' + (res.preco / 100).toFixed(2) + ' €' : '✗ ' + res.erro) + '  ' + it.l + '  ' + it.u);
    }
    resultados.push({ p: it.p, l: it.l, u: it.u, preco: res.preco, erro: res.erro });
  }
  return { id: pedido.id, quando: new Date().toISOString(), resultados };
}

async function main() {
  const pasta = process.argv[2] || 'resultados';
  const pedido = lerPedido(process.env.PEDIDO || '');
  const resultado = await processar(pedido);
  await mkdir(pasta, { recursive: true });
  await writeFile(path.join(pasta, pedido.id + '.json'), JSON.stringify(resultado, null, 1));
  // Apagar resultados antigos (os identificadores começam pela hora, por isso a ordem alfabética é a do tempo)
  const antigos = (await readdir(pasta)).filter(f => f.endsWith('.json')).sort();
  for (const f of antigos.slice(0, Math.max(0, antigos.length - MANTER))) await unlink(path.join(pasta, f));
  const ok = resultado.resultados.filter(r => r.preco != null).length;
  console.log('\n' + ok + ' de ' + resultado.resultados.length + ' preços encontrados.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('Erro: ' + (e && e.message || e)); process.exit(1); });
}
