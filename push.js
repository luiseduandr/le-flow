/* Le' Flow — cliente Web Push.
   Registra o service worker, gerencia a assinatura e sincroniza a agenda de
   lembretes com o servidor (push-server/). Credenciais do aparelho ficam em
   localStorage próprio (leflow-push-v1), fora do estado/backup do app.
   Sem servidor configurado ou sem suporte, o app segue funcionando normal. */
(function () {
  "use strict";
  var META_KEY = "leflow-push-v1";
  var cfg = window.LEFLOW_CONFIG || {};
  var status = "loading";
  var lastError = ""; /* loading|unsupported|unconfigured|denied|off|on|error */
  var registration = null;
  var syncTimer = null;
  var syncing = false;
  var syncQueued = false;

  function configured() {
    return !!(cfg.PUSH_API_URL && cfg.VAPID_PUBLIC_KEY &&
      cfg.PUSH_API_URL.indexOf("SEU-") === -1);
  }
  function supported() {
    return !!window.LeFlowReminders &&
      "serviceWorker" in navigator && "PushManager" in window &&
      "Notification" in window &&
      (location.protocol === "https:" ||
       location.hostname === "localhost" || location.hostname === "127.0.0.1");
  }
  function loadMeta() {
    try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; }
    catch (e) { return {}; }
  }
  function saveMeta(meta) { localStorage.setItem(META_KEY, JSON.stringify(meta)); }
  function device() {
    var meta = loadMeta();
    if (!meta.deviceId || !meta.token) {
      var bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      meta.deviceId = (crypto.randomUUID ? crypto.randomUUID()
        : "dev-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
      meta.token = btoa(String.fromCharCode.apply(null, bytes))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      saveMeta(meta);
    }
    return meta;
  }
  function urlBase64ToUint8Array(base64) {
    var padding = "=".repeat((4 - base64.length % 4) % 4);
    var raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function buildAgenda() {
    var meta = loadMeta();
    var built = window.LeFlowReminders.buildReminders(state, new Date(), meta.reminderMeta);
    meta.reminderMeta = built.meta;
    saveMeta(meta);
    return built.reminders;
  }
  function api(path, method, body) {
    var meta = device();
    return fetch(cfg.PUSH_API_URL.replace(/\/$/, "") + path, {
      method: method,
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + meta.token
      },
      body: body ? JSON.stringify(Object.assign({ deviceId: meta.deviceId }, body)) : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error("push-api-" + res.status);
      return res.json().catch(function () { return {}; });
    });
  }

  function refreshStatus() {
    if (!supported()) { status = "unsupported"; paint(); return Promise.resolve(); }
    if (!configured()) { status = "unconfigured"; paint(); return Promise.resolve(); }
    if (Notification.permission === "denied") { status = "denied"; paint(); return Promise.resolve(); }
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      registration = reg || registration;
      if (!registration) { status = "off"; paint(); return; }
      return registration.pushManager.getSubscription().then(function (sub) {
        status = sub ? "on" : "off";
        paint();
      });
    }).catch(function (e) { lastError = descreverErro(e); status = "error"; paint(); });
  }
  function descreverErro(e) {
    if (!e) return "";
    return (e.name ? e.name + ": " : "") + (e.message || String(e));
  }

  var STATUS_TEXT = {
    loading: "Verificando…",
    unsupported: "Sem suporte neste navegador.",
    unconfigured: "Servidor não configurado.",
    denied: "Permissão negada no navegador.",
    off: "Desativadas neste aparelho.",
    on: "Ativadas neste aparelho.",
    error: "Não consegui verificar agora."
  };
  function paint() {
    var el = document.getElementById("pushSection");
    if (!el) return;
    var buttons = "";
    if (status === "off" || status === "error")
      buttons = '<button class="push-btn" data-push-action="enable">Ativar notificações</button>';
    else if (status === "on")
      buttons = '<button class="ghost-btn" data-push-action="test">Testar</button>' +
                '<button class="danger-btn" data-push-action="disable">Desativar</button>';
    var meta = loadMeta();
    var ntfy = "";
    if (configured()) {
      if (meta.ntfyEnabled && meta.ntfyTopic) {
        ntfy = '<div class="push-status">Plano B (ntfy) ativo. Código do canal:</div>' +
          '<div class="push-topic">' + meta.ntfyTopic.replace(/[<>&]/g, "") + "</div>" +
          '<div class="push-actions">' +
          '<a class="ghost-btn" target="_blank" rel="noopener" href="https://ntfy.sh/' +
            encodeURIComponent(meta.ntfyTopic) + '">Abrir no ntfy</a>' +
          '<button class="ghost-btn" data-push-action="ntfy-test">Testar</button>' +
          '<button class="danger-btn" data-push-action="ntfy-disable">Desativar plano B</button>' +
          "</div>";
      } else {
        ntfy = '<div class="push-status">Plano B pelo app ntfy, sem depender do Chrome.</div>' +
          '<input id="ntfyToken" type="password" autocomplete="off" ' +
          'placeholder="Token do ntfy (tk_...)" class="push-token">' +
          '<div class="push-actions">' +
          '<button class="ghost-btn" data-push-action="ntfy-enable">Ativar plano B (ntfy)</button>' +
          "</div>";
      }
    }
    el.innerHTML = '<div class="push-status">' + STATUS_TEXT[status] +
      (status === "error" && lastError
        ? '<div class="push-error">' + lastError.replace(/[<>&]/g, "") + "</div>" : "") +
      "</div>" +
      (buttons ? '<div class="push-actions">' + buttons + "</div>" : "") +
      ntfy;
  }

  function ntfyEnableSilent() {
    return api("/ntfy", "POST", { reminders: buildAgenda() }).then(function (res) {
      var meta = loadMeta();
      meta.ntfyTopic = res.topic; meta.ntfyEnabled = true; saveMeta(meta);
      paint();
    }).catch(function () {});
  }
  function ntfyEnable() {
    var input = document.getElementById("ntfyToken");
    var token = input ? input.value.trim() : "";
    api("/ntfy", "POST", { reminders: buildAgenda(), ntfyToken: token || undefined }).then(function (res) {
      var meta = loadMeta();
      meta.ntfyTopic = res.topic; meta.ntfyEnabled = true; saveMeta(meta);
      paint();
      toast("Plano B ativo. Assina o código no app ntfy.");
    }).catch(function () { toastWarn("Não deu pra ativar o plano B."); });
  }
  function ntfyDisable() {
    api("/ntfy", "DELETE", {}).catch(function () {}).then(function () {
      var meta = loadMeta();
      meta.ntfyEnabled = false; meta.ntfyTopic = null; saveMeta(meta);
      paint(); toast("Plano B desativado.");
    });
  }

  function subscribeOnce(reg) {
    /* Firefox aceita a chave como texto base64url; Chrome prefere bytes */
    var key = /Firefox/i.test(navigator.userAgent)
      ? cfg.VAPID_PUBLIC_KEY
      : urlBase64ToUint8Array(cfg.VAPID_PUBLIC_KEY);
    return reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key
    });
  }
  function subscribeAndRegister() {
    return navigator.serviceWorker.ready.then(function (reg) {
      registration = reg;
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub) return sub;
        return subscribeOnce(reg).then(function (created) {
          /* Firefox Android às vezes resolve null: confirma e tenta de novo */
          if (created) return created;
          return reg.pushManager.getSubscription().then(function (again) {
            return again || subscribeOnce(reg);
          });
        });
      });
    }).then(function (sub) {
      if (!sub) throw new Error("O navegador não criou a assinatura push.");
      return api("/subscribe", "POST", {
        subscription: sub.toJSON(),
        reminders: buildAgenda()
      });
    }).then(function () {
      var meta = loadMeta(); meta.enabled = true; saveMeta(meta);
      status = "on"; paint();
    });
  }

  function enable() {
    if (!supported() || !configured()) { refreshStatus(); return; }
    lastError = "";
    navigator.serviceWorker.register("sw.js").then(function (reg) {
      registration = reg;
      return Notification.requestPermission();
    }).then(function (perm) {
      if (perm !== "granted") { status = "denied"; paint(); return; }
      return subscribeAndRegister().then(function () {
        toast("Notificações ativadas.");
      });
    }).catch(function (e) {
      lastError = descreverErro(e);
      status = "error"; paint();
      toastWarn("Não deu pra ativar. Tenta de novo.");
    });
  }
  function disable() {
    var done = function () {
      var meta = loadMeta(); meta.enabled = false; saveMeta(meta);
      status = "off"; paint(); toast("Notificações desativadas.");
    };
    api("/subscribe", "DELETE", {}).catch(function () {}).then(function () {
      if (!registration) return done();
      return registration.pushManager.getSubscription().then(function (sub) {
        return sub ? sub.unsubscribe() : null;
      }).then(done, done);
    });
  }
  function test() {
    api("/test", "POST", {}).then(function () {
      toast("Teste enviado.");
    }).catch(function () { toastWarn("O teste não saiu. Confere a conexão."); });
  }

  /* Sincroniza a agenda (substitui a do servidor). Chamado a cada save()
     com debounce e na abertura do app. Silencioso: falha não trava o app,
     a próxima abertura/save tenta de novo. */
  function syncNow() {
    if (!supported() || !configured()) return;
    var meta = loadMeta();
    if (!meta.enabled && !meta.ntfyEnabled) return;
    if (syncing) { syncQueued = true; return; }
    syncing = true;
    api("/sync", "POST", { reminders: buildAgenda() })
      .catch(function (err) {
        /* servidor perdeu o aparelho (ex.: assinatura expirada): re-registra */
        if (String(err && err.message).match(/push-api-(401|404)/)) {
          if (meta.ntfyEnabled) return ntfyEnableSilent();
          if (meta.enabled && Notification.permission === "granted")
            return subscribeAndRegister().catch(function () {});
        }
      })
      .then(function () {
        syncing = false;
        if (syncQueued) { syncQueued = false; syncNow(); }
      });
  }
  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 1500);
  }

  document.addEventListener("click", function (e) {
    var el = e.target.closest ? e.target.closest("[data-push-action]") : null;
    if (!el) return;
    var a = el.dataset.pushAction;
    if (a === "enable") enable();
    else if (a === "disable") disable();
    else if (a === "test") test();
    else if (a === "ntfy-enable") ntfyEnable();
    else if (a === "ntfy-disable") ntfyDisable();
    else if (a === "ntfy-test") test();
  });
  window.addEventListener("online", scheduleSync);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (e) {
      if (e.data && e.data.type === "leflow-pushsubscriptionchange" &&
          supported() && configured() && loadMeta().enabled) {
        api("/subscribe", "POST", {
          subscription: e.data.subscription,
          reminders: buildAgenda()
        }).catch(function () {});
      }
    });
  }

  /* clique na notificação: ./?go=pendentes abre o Extrato nos pendentes */
  function applyGoParam() {
    var go = new URLSearchParams(location.search).get("go");
    if (!go) return;
    if (go === "pendentes") { ui.screen = "extrato"; ui.filter = "pendentes"; }
    else if (go === "plano") { ui.screen = "plano"; }
    else return;
    history.replaceState(null, "", location.pathname);
    render();
  }

  function init() {
    applyGoParam();
    if (!supported()) { status = "unsupported"; paint(); return; }
    navigator.serviceWorker.register("sw.js").then(function (reg) {
      registration = reg;
      return refreshStatus();
    }).then(function () {
      /* re-assina sozinho se o navegador trocou/perdeu a assinatura */
      var meta = loadMeta();
      if (configured() && meta.enabled && status === "off" &&
          Notification.permission === "granted") {
        return subscribeAndRegister().catch(function () {});
      }
    }).then(function () { syncNow(); })
      .catch(function (e) { lastError = descreverErro(e); status = "error"; paint(); });
  }

  window.LeFlowPush = {
    scheduleSync: scheduleSync,
    syncNow: syncNow,
    onRender: paint,
    refreshStatus: refreshStatus
  };
  init();
})();
