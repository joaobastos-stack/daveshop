// DaveShop — service worker: abre a app depressa e sem internet.
// Ao mudar algum ficheiro da app, aumentar o número da versão (CACHE) para os telemóveis receberem a nova cópia.
const CACHE = 'daveshop-v21';
const FILES = ['./', './index.html', './lojas.js', './links.js', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './icon-maskable.png', './apple-touch-icon.png',
  './logos/pingo-doce.png', './logos/spar.png', './logos/auchan.png', './logos/continente.png', './logos/lidl.png', './logos/bolama.png', './logos/eleclerc.png', './logos/intermarche.png', './logos/belita.png', './logos/mercadona.png'];
const ESPERA_REDE = 3000; // com rede lenta, ao fim de 3 s abre-se a cópia guardada (a nova fica para a próxima vez)

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Guarda só respostas boas (nunca páginas de erro)
function guardar(req, res) {
  if (res && res.ok && res.type === 'basic') { const copia = res.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
  return res;
}
const daCache = req => caches.match(req, { ignoreSearch: true });

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // Imagens (logos e ícones): não mudam dentro da mesma versão, por isso vêm logo da cópia guardada
  if (/\.(png|svg)$/i.test(url.pathname)) {
    e.respondWith(daCache(req).then(r => r || fetch(req).then(res => guardar(req, res))));
    return;
  }

  // Página e scripts: rede primeiro (para receber atualizações); com rede lenta ou sem rede, a cópia guardada
  e.respondWith(new Promise(resolve => {
    let feito = false;
    const usarCache = () => daCache(req).then(r => r || (req.mode === 'navigate' ? daCache('./index.html') : null));
    const t = setTimeout(() => usarCache().then(r => { if (r && !feito) { feito = true; resolve(r); } }), ESPERA_REDE);
    fetch(req).then(res => {
      guardar(req, res);
      if (!feito) { feito = true; clearTimeout(t); resolve(res); }
    }).catch(() => {
      clearTimeout(t);
      if (!feito) usarCache().then(r => { feito = true; resolve(r || Response.error()); });
    });
  }));
});
