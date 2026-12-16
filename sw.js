/* Service worker do Le' Flow: abre sem internet e recebe Web Push.
   IMPORTANTE: ao trocar qualquer arquivo do app (index.html, config.js,
   reminders.js, push.js...), mude o número da VERSION.
   Todos os arquivos do app são guardados juntos a cada versão, então nunca
   se misturam arquivos novos com antigos.
   A versão nova fica esperando; só troca quando o app mandar SKIP_WAITING
   ou quando todas as janelas do app fecharem. */
const VERSION = 'v0.8.1';
const CACHE = 'le-flow-v1-' + VERSION;
const SHELL = [
  './',
  'index.html',
  'config.js',
  'reminders.js',
  'push.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-maskable.svg'
];

self.addEventListener('install', function (e) {
  /* cache:'reload' ignora o cache HTTP do navegador e baixa os arquivos novos de verdade */
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(SHELL.map(function (u) {
      return fetch(new Request(u, { cache: 'reload' })).then(function (res) {
        if (!res.ok) throw new Error('falhou: ' + u);
        return c.put(u, res);
      });
    }));
  }));
});

self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k.indexOf('le-flow-v1-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  var fontHost = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  /* chamadas ao servidor de push (outra origem) vão direto pra rede */
  if (url.origin !== location.origin && !fontHost) return;

  if (fontHost) {
    /* fontes: usa o que tem e atualiza em segundo plano */
    e.respondWith(
      caches.match(req).then(function (hit) {
        var net = fetch(req).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
          return res;
        }).catch(function () { return hit || Response.error(); });
        return hit || net;
      })
    );
    return;
  }

  /* arquivos do app: sempre da versão guardada; só vai à rede se faltar algo.
     ignoreSearch faz ./?go=pendentes (clique na notificação) abrir o shell. */
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
        return res;
      }).catch(function () {
        return req.mode === 'navigate' ? caches.match('index.html') : Response.error();
      });
    })
  );
});

/* Web Push: o servidor manda {title, body, tag, url}; toda notificação vibra. */
self.addEventListener('push', function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) {
    data = { body: e.data ? e.data.text() : '' };
  }
  var title = data.title || "Le' Flow";
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: 'icons/icon.svg',
    badge: 'icons/icon.svg',
    tag: data.tag || 'leflow',
    vibrate: [200, 100, 200],
    data: { url: data.url || './?go=pendentes' }
  }));
});

/* clique na notificação: foca o app e abre na tela do aviso (?go=pendentes) */
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var alvo = new URL((e.notification.data && e.notification.data.url) || './?go=pendentes',
                     self.registration.scope).href;
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
      for (var i = 0; i < lista.length; i++) {
        if ('focus' in lista[i]) {
          if (lista[i].navigate) lista[i].navigate(alvo).catch(function () {});
          return lista[i].focus();
        }
      }
      return clients.openWindow(alvo);
    })
  );
});

/* o navegador trocou a assinatura: re-assina com a mesma chave e avisa o app
   aberto para ele registrar a assinatura nova no servidor. Se nenhum app
   estiver aberto, a próxima abertura detecta e sincroniza (push.js). */
self.addEventListener('pushsubscriptionchange', function (e) {
  var key = e.oldSubscription && e.oldSubscription.options &&
            e.oldSubscription.options.applicationServerKey;
  e.waitUntil(
    self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key
    }).then(function (sub) {
      return clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then(function (lista) {
          lista.forEach(function (c) {
            c.postMessage({ type: 'leflow-pushsubscriptionchange',
                            subscription: sub.toJSON() });
          });
        });
    }).catch(function () { /* app re-assina na próxima abertura */ })
  );
});
