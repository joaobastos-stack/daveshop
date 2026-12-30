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
const MAX_RECUSAS = 3; // cada recusa já inclui uma segunda tentativa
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

// ---------- Preço por litro / kg ----------
// Devolve { u: 'L' | 'kg', q: quantidade da embalagem em litros ou kg } quando a página o diz.
// Artigos vendidos à unidade (rolos, latas…) não têm isto e ficam com o preço da embalagem.
const UNI = { ml: ['L', 0.001], cl: ['L', 0.01], dl: ['L', 0.1], l: ['L', 1], lt: ['L', 1], lts: ['L', 1], litro: ['L', 1], litros: ['L', 1],
              g: ['kg', 0.001], gr: ['kg', 0.001], grs: ['kg', 0.001], kg: ['kg', 1], kgs: ['kg', 1] };
const num = s => Number(String(s).replace(',', '.'));
export function lerEmbalagem(txt) {
  let t = ent(String(txt || '')).toLowerCase().replace(/\s+/g, ' ');
  // Conservas: conta o peso escorrido ("emb. 120 gr (peso escorrido 85 gr)", "385 (250)G")
  const esc = t.match(/escorrido\s*([^)]*)/);
  if (esc) t = esc[1];
  else t = t.replace(/(\d+(?:[.,]\d+)?)\s*\(\s*(\d+(?:[.,]\d+)?)\s*\)\s*(g|gr|grs|kg|ml|cl|l|lt)\b/, '$2 $3');
  let m = t.match(/(\d+)\s*(?:x|×)\s*(\d+(?:[.,]\d+)?)\s*(ml|cl|dl|lts?|litros?|l|grs?|g|kgs?)\b/);
  if (m && UNI[m[3]]) { const [u, f] = UNI[m[3]]; return { u, q: Number(m[1]) * num(m[2]) * f }; }
  m = t.match(/(\d+(?:[.,]\d+)?)\s*(ml|cl|dl|lts?|litros?|l|grs?|g|kgs?)\b/);
  if (m && UNI[m[2]]) { const [u, f] = UNI[m[2]]; return { u, q: num(m[1]) * f }; }
  return null;
}
// "0,9 €/L", "2.48 &euro;/Lt", "1,09 €/kg" → { pu: cêntimos por L/kg, u }
export function lerPrecoUnidade(txt) {
  const m = ent(String(txt || '')).replace(/&euro;/g, '€').match(/(\d+(?:[.,]\d+)?)\s*€\s*\/\s*(l|lt|lts|litro|kg|kgs)\b/i);
  if (!m) return null;
  const pu = paraCentimos(m[1]);
  return valido(pu) ? { pu, u: /^k/i.test(m[2]) ? 'kg' : 'L' } : null;
}
function nomeJsonLd(html) {
  for (const b of blocosJsonLd(html)) {
    const ver = n => { if (!n || typeof n !== 'object') return null; if (Array.isArray(n)) { for (const x of n) { const r = ver(x); if (r) return r; } return null; }
      if (eTipo(n, 'Product') && n.name) return String(n.name); return ver(n['@graph']); };
    const r = ver(b); if (r) return r;
  }
  return null;
}
// ---------- Preço por dose ----------
// Detergentes, pastilhas, cápsulas: número de doses, lido no nome do artigo ou nas medidas da página.
const DOSE = /(\d{1,4})\s*(?:doses?|dos\b\.?|lavagens?|lav\b\.?|pastilhas?|c[aá]psulas?|caps\b\.?|pods?|saquetas?|tabs?)\b/i;
export function lerDoses(txt) {
  const t = ent(String(txt || ''));
  const m = t.match(DOSE) || t.match(/\b(\d{2,4})\s?D\b/); // "COMFORT ESSÊNCIA AZUL 105D"
  const d = m ? Number(m[1]) : 0;
  return d > 0 && d <= 1000 ? d : null;
}
function nomesDaPagina(html) {
  const out = [];
  const n = nomeJsonLd(html); if (n) out.push(n);
  let m = html.match(/<h1[^>]*class\s*=\s*["'][^"']*(?:product-name|pdp-name|product-title)[^"']*["'][^>]*>([^<]+)</i); if (m) out.push(m[1]);
  m = html.match(/<meta[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']+)["']/i); if (m) out.push(m[1]);
  m = html.match(/<title[^>]*>([^<]+)</i); if (m) out.push(m[1]);
  return out.map(ent);
}
export function extrairDoses(html, url, preco) {
  let m;
  // Continente: <span class="ct-pdp--unit">emb. 40 doses</span>
  if ((m = html.match(/class\s*=\s*["'][^"']*ct-pdp--unit[^"']*["'][^>]*>([^<]+)</i))) { const d = lerDoses(m[1]); if (d) return d; }
  // Pingo Doce: <h1 class="product-unit-measure">44 Dos | 0,07 €/Dos</h1>
  if ((m = html.match(/class\s*=\s*["'][^"']*product-unit-measure[^"']*["'][^>]*>([^<|]+)/i))) { const d = lerDoses(m[1]); if (d) return d; }
  // Pingo Doce: "104 Un | 0,16 €/Un", quando o artigo é de pastilhas/cápsulas/doses
  const nomes = nomesDaPagina(html);
  for (const n of nomes) { const d = lerDoses(n); if (d) return d; }
  if ((m = html.match(/class\s*=\s*["'][^"']*product-unit-measure[^"']*["'][^>]*>\s*(\d{1,4})\s*un\b/i)) &&
      nomes.some(n => /pastilh|c[aá]psul|dose|lavag|pods?\b|saquet/i.test(n))) return Number(m[1]);
  // Auchan e outras: "0.16 €/Dose" ou "0,12 €/Lav"
  if ((m = ent(html).replace(/&euro;/g, '€').match(/(\d+(?:[.,]\d+)?)\s*€\s*\/\s*(?:dose|lav(?:agem)?)\b/i)) && preco) {
    const pu = paraCentimos(m[1]); if (valido(pu)) { const d = Math.round(preco / pu); if (d > 0 && d <= 1000) return d; }
  }
  return null;
}

// ---------- Preço por unidade ----------
// Sacos do lixo, rolos, latas…: quantas unidades traz a embalagem (só conta se forem 2 ou mais).
const UNIDADES = /(\d{1,4})\s*(?:un\b\.?|uni\b\.?|unid\b\.?|unidades|sacos|rolos|latas|pacotes|garrafas|ovos)/i;
export function extrairContagem(html) {
  let m;
  const ok = n => (n >= 2 && n <= 1000 ? n : null);
  if ((m = html.match(/class\s*=\s*["'][^"']*product-unit-measure[^"']*["'][^>]*>\s*(\d{1,4})\s*un\b/i)) && ok(Number(m[1]))) return Number(m[1]);
  // Continente: "emb. 20 un", "4 rolos", "2 rolos = 6 rolos" (conta o número depois do "=")
  if ((m = html.match(/class\s*=\s*["'][^"']*ct-pdp--unit[^"']*["'][^>]*>([^<]+)</i))) {
    const t = ent(m[1]), x = t.match(/=\s*(\d{1,4})\s*(?:rolos|un)/i) || t.match(UNIDADES);
    if (x && ok(Number(x[1]))) return Number(x[1]);
  }
  for (const n of nomesDaPagina(html)) { const x = n.match(/=\s*(\d{1,4})\s*(?:rolos|r\b|un)/i) || n.match(UNIDADES); if (x && ok(Number(x[1]))) return Number(x[1]); }
  return null;
}

export function extrairUnidade(html, url, preco) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) {}
  const deQ = (u, q) => (q > 0 && q < 1000 ? { u, q: Math.round(q * 10000) / 10000 } : null);
  const dePu = r => (r && preco ? deQ(r.u, preco / r.pu) : null);
  let m;
  // Pingo Doce: <h1 class="product-unit-measure">1 L | 0,9 €/L</h1>
  if ((m = html.match(/class\s*=\s*["'][^"']*product-unit-measure[^"']*["'][^>]*>([^<]+)</i))) {
    const e = lerEmbalagem(m[1].split('|')[0]); if (e) return deQ(e.u, e.q);
    const r = dePu(lerPrecoUnidade(m[1])); if (r) return r;
    return null; // a loja diz como vende (ex.: "30 Un"): não adivinhar pelo nome ("Sacos 30L" não é ao litro)
  }
  // Continente: <span class="ct-pdp--unit">emb. 1 lt</span>
  if ((m = html.match(/class\s*=\s*["'][^"']*ct-pdp--unit[^"']*["'][^>]*>([^<]+)</i))) { const e = lerEmbalagem(m[1]); return e ? deQ(e.u, e.q) : null; }
  // Tamanho no nome do artigo (Auchan e outras lojas): "… 8x151ml", "… 1 kg"
  const nome = nomeJsonLd(html);
  if (nome) { const e = lerEmbalagem(nome); if (e) return deQ(e.u, e.q); }
  // Auchan: <span class="auc-measures--price-per-unit">2.48 €/Lt</span>
  if ((m = html.match(/auc-measures--price-per-unit[^>]*>([^<]+)</i))) { const r = dePu(lerPrecoUnidade(m[1])); if (r) return r; }
  // Intermarché: "prixKg":1.09 … "unitePrixVente":{"value":"€/Kg"}
  if (host.endsWith('intermarche.pt')) {
    const pk = html.match(/"prix"\s*:\s*\{[^{}]*?"prixKg"\s*:\s*([\d.]+)/), uv = html.match(/"unitePrixVente"\s*:\s*\{\s*"value"\s*:\s*"([^"]+)"/);
    if (pk && uv && /\/\s*(kg|l)/i.test(uv[1])) return dePu({ pu: paraCentimos(Number(pk[1])), u: /kg/i.test(uv[1]) ? 'kg' : 'L' });
  }
  return null;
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
  const recusas = new Map(); // recusas seguidas de cada site; ao fim de MAX_RECUSAS, os outros links desse site são saltados
  const resultados = [];
  for (const it of pedido.itens) {
    let res;
    if (it.invalido) res = { preco: null, erro: 'link inválido' };
    else if (porLink.has(it.u)) res = porLink.get(it.u);
    else if ((recusas.get(new URL(it.u).hostname) || 0) >= MAX_RECUSAS) {
      res = { preco: null, erro: 'o site está a bloquear os pedidos (não se insistiu)' };
      console.log('– saltado  ' + it.l + '  ' + it.u);
    }
    else {
      const host = new URL(it.u).hostname;
      const desde = Date.now() - (ultimoPorSite.get(host) || 0);
      if (desde < 1500) await espera(1500 - desde); // não sobrecarregar o site da loja
      ultimoPorSite.set(host, Date.now());
      try {
        let html;
        try { html = await obter(it.u); }
        catch (e1) { // sites com proteção contra robôs às vezes recusam o primeiro pedido: tentar mais uma vez
          if (!/bloqueou/.test(String(e1 && e1.message))) throw e1;
          await espera(4000 + Math.random() * 3000);
          html = await obter(it.u);
        }
        recusas.set(host, 0);
        const e = extrairPreco(html, it.u);
        if (e) {
          const uni = extrairUnidade(html, it.u, e.preco);
          const doses = extrairDoses(html, it.u, e.preco);
          const unid = extrairContagem(html);
          res = { preco: e.preco, erro: null, fonte: e.fonte, uni, doses, unid };
        } else res = { preco: null, erro: 'preço não encontrado na página' };
      } catch (err) {
        if (/bloqueou/.test(String(err && err.message))) recusas.set(host, (recusas.get(host) || 0) + 1);
        else recusas.set(host, 0);
        res = { preco: null, erro: err && err.name === 'TimeoutError' ? 'o site demorou demasiado a responder' : String(err && err.message || err) };
      }
      porLink.set(it.u, res);
      console.log((res.preco != null ? '✓ ' + (res.preco / 100).toFixed(2) + ' €' + (res.uni ? ' (' + res.uni.q + ' ' + res.uni.u + ')' : '') + (res.doses ? ' (' + res.doses + ' doses)' : '') + (res.unid ? ' (' + res.unid + ' un)' : '') : '✗ ' + res.erro) + '  ' + it.l + '  ' + it.u);
    }
    const r = { p: it.p, l: it.l, u: it.u, preco: res.preco, erro: res.erro };
    if (res.uni) { r.uni = res.uni.u; r.q = res.uni.q; } // embalagem em litros ou kg (para o preço por L/kg)
    if (res.doses) r.d = res.doses;                       // número de doses (para o preço por dose)
    if (res.unid) r.n = res.unid;                         // número de unidades (para o preço por unidade)
    resultados.push(r);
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
