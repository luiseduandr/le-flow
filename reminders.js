/* Le' Flow — geração da agenda de lembretes (lógica pura, sem DOM).
   Usado pelo app (window.LeFlowReminders) e pelos testes em Node (module.exports).
   A agenda inteira do aparelho é recalculada a cada sincronização e substitui
   a anterior no servidor: editar/efetivar/excluir um lançamento cancela o
   lembrete dele porque ele simplesmente sai da agenda nova.
   IDs estáveis por lançamento; o servidor guarda os IDs já enviados e nunca
   reenvia o mesmo ID (evita repetição quando um lembrete já vencido volta
   numa sincronização seguinte). */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LeFlowReminders = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var HORIZON_DAYS = 60;      // vencimentos até 60 dias à frente
  var DAILY_DAYS = 30;        // lembrete diário: próximos 30 dias
  var DUE_HOUR = 9;           // vencimento/atrasados às 9h locais
  var DAILY_HOUR = 20;        // lembrete diário às 20h locais
  var BUDGET_PCT = 0.8;       // alerta de orçamento a partir de 80% do limite
  var BUDGET_DELAY_MS = 60 * 1000;

  function pad(n) { return String(n).padStart(2, "0"); }
  function isoDay(d) {
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function atHour(dayISO, hour) {
    var p = dayISO.split("-").map(Number);
    return new Date(p[0], p[1] - 1, p[2], hour, 0, 0, 0);
  }
  function atTime(dayISO, hhmm, fallbackHour) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
    var p = dayISO.split("-").map(Number);
    if (!m) return new Date(p[0], p[1] - 1, p[2], fallbackHour, 0, 0, 0);
    return new Date(p[0], p[1] - 1, p[2],
      Math.min(23, Number(m[1])), Math.min(59, Number(m[2])), 0, 0);
  }
  function addDays(dayISO, days) {
    var p = dayISO.split("-").map(Number);
    return isoDay(new Date(p[0], p[1] - 1, p[2] + days));
  }
  function fmtMoney(cents) {
    var v = Math.abs(Number(cents) || 0) / 100;
    return "R$ " + v.toLocaleString("pt-BR", {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }
  function hashIds(ids) {
    var s = ids.slice().sort().join("|"), h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  /* Limite da divisão no mês, mesma fórmula do divisionCalc do app
     (base = receitas previstas do mês; transferências de orçamento contam). */
  function divisionLimit(state, div, month, base) {
    var limit = state.method === "percent"
      ? Math.round(base * (Number(div.percent) || 0) / 100)
      : (Number(div.fixed) || 0);
    (state.budgetTransfers || []).forEach(function (t) {
      if (t.month !== month) return;
      if (t.toId === div.id) limit += Number(t.amount) || 0;
      if (t.fromId === div.id) limit -= Number(t.amount) || 0;
    });
    return limit;
  }

  /* state: estado do app (movements, divisions, notif, hide, method...)
     now: Date de referência
     meta: { budget: {chave: fireAtISO}, overdue: {key, fireAt} } — estado
           local do aparelho para o alerta de orçamento disparar uma vez por
           divisão/mês e o resumo de atrasados não ficar adiando a cada sync.
     Retorna { reminders: [...], meta: {...} } sem mutar o meta recebido. */
  function buildReminders(state, now, meta) {
    now = now || new Date();
    var today = isoDay(now);
    var month = today.slice(0, 7);
    var horizon = addDays(today, HORIZON_DAYS);
    var notif = state.notif || {};
    var hide = !!state.hide;
    var reminders = [];
    var nextMeta = {
      budget: Object.assign({}, (meta && meta.budget) || {}),
      overdue: (meta && meta.overdue) || null
    };

    var pendentes = (state.movements || []).filter(function (m) {
      return m && m.status === "pendente" &&
        (m.type === "despesa" || m.type === "receita") &&
        typeof m.date === "string";
    });

    /* (a) vencimentos + atrasados */
    if (notif.due) {
      var overdue = [];
      pendentes.forEach(function (m) {
        if (m.date < today) { overdue.push(m); return; }
        if (m.date > horizon) return;
        var antes = notif.dueBefore || "dia";
        [["dia", 0, "hoje"], ["antes", -1, "amanhã"]].forEach(function (opt) {
          if (antes !== "ambos" && antes !== opt[0]) return;
          var body;
          if (hide) {
            body = m.type === "receita"
              ? "Você tem um valor a receber " + opt[2] + "."
              : "Você tem um vencimento " + opt[2] + ".";
          } else {
            body = m.type === "receita"
              ? m.desc + " · " + fmtMoney(m.amount) + " a receber " + opt[2]
              : m.desc + " · " + fmtMoney(m.amount) + " vence " + opt[2];
          }
          reminders.push({
            id: (opt[0] === "antes" ? "due-antes:" : "due:") + m.id + ":" + m.date,
            fireAt: atTime(addDays(m.date, opt[1]), notif.dueTime, DUE_HOUR).toISOString(),
            title: "Le' Flow",
            body: body,
            tag: "leflow-due-" + m.id,
            url: "./?go=pendentes"
          });
        });
      });

      if (overdue.length && notif.overdue !== false) {
        var key = hashIds(overdue.map(function (m) { return m.id + ":" + m.date; }));
        var fireAt;
        if (nextMeta.overdue && nextMeta.overdue.key === key && nextMeta.overdue.fireAt) {
          fireAt = nextMeta.overdue.fireAt; // mesmo conjunto: mantém a data já marcada
        } else {
          fireAt = atTime(addDays(today, 1), notif.dueTime, DUE_HOUR).toISOString();
          nextMeta.overdue = { key: key, fireAt: fireAt };
        }
        var obody;
        if (hide) {
          obody = overdue.length === 1
            ? "Você tem 1 pendente atrasado."
            : "Você tem " + overdue.length + " pendentes atrasados.";
        } else if (overdue.length === 1) {
          var o = overdue[0];
          obody = o.desc + " · " + fmtMoney(o.amount) +
            (o.type === "receita" ? " a receber, atrasado" : " vencido");
        } else {
          var total = overdue.reduce(function (a, m) { return a + (Number(m.amount) || 0); }, 0);
          obody = overdue.length + " pendentes atrasados · " + fmtMoney(total);
        }
        reminders.push({
          id: "overdue:" + key + ":" + fireAt.slice(0, 10),
          fireAt: fireAt,
          title: "Le' Flow",
          body: obody,
          tag: "leflow-overdue",
          url: "./?go=pendentes"
        });
      } else {
        nextMeta.overdue = null;
      }
    }

    /* (b) lembrete diário às 20h, próximos 30 dias */
    if (notif.add) {
      for (var i = 0; i < DAILY_DAYS; i++) {
        var day = addDays(today, i);
        var when = atTime(day, notif.dailyTime, DAILY_HOUR);
        if (when.getTime() <= now.getTime()) continue;
        reminders.push({
          id: "daily:" + day,
          fireAt: when.toISOString(),
          title: "Le' Flow",
          body: "Registrou os gastos de hoje?",
          tag: "leflow-daily",
          url: "./"
        });
      }
    }

    /* (c) alerta de orçamento: divisão do mês atual >= 80% do limite,
       uma vez por divisão/mês, em ~1 minuto. A flag guarda o fireAt para o
       lembrete continuar na agenda até disparar (sync substitui a agenda;
       sem isso a sincronização seguinte cancelaria o alerta). */
    if (notif.budget) {
      var base = (state.movements || [])
        .filter(function (m) {
          return m && m.type === "receita" && String(m.date).startsWith(month);
        })
        .reduce(function (a, m) { return a + (Number(m.amount) || 0); }, 0);
      (state.divisions || []).forEach(function (div) {
        var limit = divisionLimit(state, div, month, base);
        if (limit <= 0) return;
        var used = (state.movements || [])
          .filter(function (m) {
            return m && m.type === "despesa" && m.divisionId === div.id &&
              String(m.date).startsWith(month) &&
              (m.status === "efetivada" || m.status === "pendente");
          })
          .reduce(function (a, m) { return a + (Number(m.amount) || 0); }, 0);
        var pctLimite = Math.min(100, Math.max(50, Number(notif.budgetPct) || 80)) / 100;
        if (used < limit * pctLimite) return;
        var bkey = div.id + ":" + month;
        var bFire = nextMeta.budget[bkey];
        if (!bFire) {
          bFire = new Date(now.getTime() + BUDGET_DELAY_MS).toISOString();
          nextMeta.budget[bkey] = bFire;
        }
        if (new Date(bFire).getTime() <= now.getTime() - 24 * 3600 * 1000) return;
        var pct = Math.round(used / limit * 100);
        reminders.push({
          id: "budget:" + bkey,
          fireAt: bFire,
          title: "Le' Flow",
          body: hide
            ? "Uma divisão do orçamento apertou."
            : div.name + " em " + pct + "% do limite do mês",
          tag: "leflow-budget-" + div.id,
          url: "./?go=plano"
        });
      });
    }
    /* limpa flags de meses antigos */
    Object.keys(nextMeta.budget).forEach(function (k) {
      if (!k.endsWith(":" + month)) delete nextMeta.budget[k];
    });

    reminders.sort(function (a, b) { return a.fireAt < b.fireAt ? -1 : 1; });
    return { reminders: reminders, meta: nextMeta };
  }

  return {
    buildReminders: buildReminders,
    divisionLimit: divisionLimit,
    fmtMoney: fmtMoney,
    HORIZON_DAYS: HORIZON_DAYS,
    DAILY_DAYS: DAILY_DAYS
  };
});
