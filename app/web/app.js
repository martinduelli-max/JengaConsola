/* Consola Domo XR — cliente.
   Lee /api/state (que el proceso Python reenvia al puente de Unity) y manda comandos
   por /api/command. El token lo agrega Python: aca nunca aparece. */

(function () {
  "use strict";

  var POLL_MS = 500;
  var ALIGN = { 0: "none", 1: "doing", 2: "ok", 3: "unsupported" };

  var state = null;
  var editing = null;      // deviceId que se esta renombrando
  var expanded = null;     // deviceId con acciones desplegadas
  var warnFilter = false;

  var $ = function (s) { return document.querySelector(s); };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ------------------------------------------------------------------ red

  function send(action, extra) {
    var body = Object.assign({ action: action, deviceId: "", value: "", index: -1 }, extra || {});
    return fetch("/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function () { return poll(); }).catch(function () {});
  }

  // Estado vacio: deja ver la disposicion de la consola antes de que Unity levante.
  function blankState() {
    return {
      ready: false, running: false, code: "----", connected: 0, maxPlayers: 4,
      kickedCount: 0, playersCanRestart: false, uptime: 0, qrHeight: 0,
      experience: "", devices: [], controls: [], log: []
    };
  }

  function poll() {
    return fetch("/api/state", { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        var offline = !!(s.offline || !s.ready);
        $("#offline").hidden = !offline;
        // Con conexion se dibuja lo que llega. Sin conexion se conserva el ultimo
        // estado conocido, que es mas util que una pantalla vacia; si nunca hubo
        // ninguno, se dibuja el esqueleto.
        if (!offline) state = s;
        else if (!state) state = blankState();
        render();
      })
      .catch(function () {
        $("#offline").hidden = false;
        if (!state) { state = blankState(); render(); }
      });
  }

  // -------------------------------------------------------------- reglas

  // Una sola regla decide color de tarjeta, pildora, aviso y semaforo de arriba.
  function severity(d) {
    if (!d.connected) return d.deviceId ? (d.kicked ? "crit" : "crit") : "free";
    if (d.stale || (d.battery >= 0 && d.battery < 15)) return "crit";
    var al = ALIGN[d.align];
    if (al !== "ok" || (d.battery >= 0 && d.battery < 25) || (d.fps > 0 && d.fps < 60)) return "warn";
    return "ok";
  }

  function statusText(d, sev) {
    if (sev === "free") return "Libre";
    if (d.kicked) return "Expulsado";
    if (!d.connected) return "Desconectado";
    if (d.stale) return "Sin datos";
    var al = ALIGN[d.align];
    if (al === "none") return "Sin ubicar";
    if (al === "doing") return "Ubicando";
    if (al === "unsupported") return "QR no soportado";
    if (d.battery >= 0 && d.battery < 25) return "Batería baja";
    if (d.fps > 0 && d.fps < 60) return "FPS bajos";
    return "Listo";
  }

  // La accion principal cambia con el problema: el rescate queda a un toque.
  function primary(d, sev) {
    if (sev === "free") return { label: "Esperando casco", disabled: true, accent: false, action: null };
    if (!d.connected) return { label: "Reconectar", disabled: false, accent: true, action: "reconnect" };
    if (ALIGN[d.align] !== "ok") return { label: "Ubicar con QR", disabled: false, accent: true, action: "realign" };
    if (d.stale) return { label: "Reconectar", disabled: false, accent: true, action: "reconnect" };
    return { label: "Identificar", disabled: false, accent: false, action: "identify" };
  }

  function alertFor(d, sev) {
    if (d.kicked) return "Expulsado. Vuelve a entrar al reiniciar la sesión.";
    if (!d.connected) return "Se cayó la conexión. Revisá que el casco esté encendido y en la red.";
    if (d.stale) return "Dejó de mandar telemetría hace más de 6 segundos.";
    if (ALIGN[d.align] !== "ok") return "No está ubicado en la sala. Pedile que mire un QR de la pared.";
    if (d.battery >= 0 && d.battery < 25) return "Batería en " + d.battery + " %. Preparale un casco de recambio.";
    if (d.fps > 0 && d.fps < 60) return "El casco va a " + d.fps + " FPS. Puede estar caliente.";
    return "Necesita atención.";
  }

  function metric(k, v, cls) {
    var m = el("div", "m");
    m.appendChild(el("span", "m-k", k));
    m.appendChild(el("span", "m-v " + (cls || ""), v));
    return m;
  }

  var PENCIL = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L6 12l-3 1 1-3 7.5-7.5z"/></svg>';

  // ----------------------------------------------------------- cabecera

  // Avisos del puente: un comando que no se pudo ejecutar tiene que verse.
  var lastNoticeSeq = -1;

  function showToast(text) {
    var t = $("#toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { t.hidden = true; }, 7000);
  }

  function checkNotice() {
    if (typeof state.noticeSeq !== "number") return;
    if (lastNoticeSeq === -1) { lastNoticeSeq = state.noticeSeq; return; }  // no avisar al abrir
    if (state.noticeSeq !== lastNoticeSeq) {
      lastNoticeSeq = state.noticeSeq;
      if (state.notice) showToast(state.notice);
    }
  }

  function renderHeader() {
    $("#v-code").textContent = state.code || "----";
    $("#v-conn").textContent = state.connected;
    $("#v-max").textContent = state.maxPlayers;
    var t = Math.max(0, Math.floor(state.uptime));
    $("#v-up").textContent = Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
    $("#c-restart").checked = !!state.playersCanRestart;
    $("#v-exp").textContent = state.experience || "Sin experiencia registrada";
  }

  // ----------------------------------------------------------- jugadores

  function renderPlayers() {
    var host = $("#players");
    host.textContent = "";

    // Lugares 1..N, aunque no haya casco: el operador ve cuantos faltan.
    var bySlot = {};
    state.devices.forEach(function (d) { if (d.slot > 0) bySlot[d.slot] = d; });

    var rows = [];
    for (var i = 1; i <= state.maxPlayers; i++) {
      rows.push(bySlot[i] || { slot: i, deviceId: "", id: "", alias: "", display: "",
        model: "", connected: false, battery: -1, fps: 0, align: 0, stale: false, kicked: false });
    }
    // Cascos conocidos sin lugar (desconectados) van al final.
    state.devices.forEach(function (d) { if (d.slot <= 0) rows.push(d); });

    rows.forEach(function (d) {
      var sev = severity(d);
      var card = el("div", "pcard s-" + sev + (state.ready ? "" : " skeleton"));

      var top = el("div", "pcard-top");
      top.appendChild(el("div", "slot", d.slot > 0 ? String(d.slot) : "–"));

      var name = el("div", "pname");
      if (editing === d.deviceId && d.deviceId) {
        var box = el("div", "rename");
        var inp = document.createElement("input");
        inp.type = "text"; inp.value = d.alias || ""; inp.maxLength = 24;
        inp.placeholder = "Casco " + (d.slot > 0 ? d.slot : "");
        inp.setAttribute("aria-label", "Nombre del casco");
        box.appendChild(inp);
        var save = el("button", "btn btn-sm btn-accent", "Guardar");
        save.addEventListener("click", function () { rename(d, inp.value); });
        box.appendChild(save);
        name.appendChild(box);
        inp.addEventListener("keydown", function (e) {
          if (e.key === "Enter") rename(d, inp.value);
          if (e.key === "Escape") { editing = null; render(); }
        });

        // Atajos: el operador pega un sticker con el numero y usa el mismo nombre aca.
        var q = el("div", "quick");
        ["1", "2", "3", "4"].forEach(function (n) {
          var b = el("button", null, "Casco " + n);
          b.addEventListener("click", function () { rename(d, "Casco " + n); });
          q.appendChild(b);
        });
        var clr = el("button", null, "Sin nombre");
        clr.addEventListener("click", function () { rename(d, ""); });
        q.appendChild(clr);
        name.appendChild(q);
        setTimeout(function () { inp.focus(); inp.select(); }, 0);
      } else {
        var nb = el("button", "name-btn");
        nb.appendChild(el("span", null, d.deviceId ? (d.display || "Jugador " + d.slot) : "Lugar libre"));
        if (d.deviceId) {
          nb.insertAdjacentHTML("beforeend", PENCIL);
          nb.title = "Cambiar el nombre de este casco";
          nb.addEventListener("click", function () { editing = d.deviceId; expanded = null; render(); });
        } else { nb.disabled = true; }
        name.appendChild(nb);
        name.appendChild(el("span", "sub", d.deviceId ? (d.model || "Quest") + " · " + d.id : "sin casco asignado"));
      }
      top.appendChild(name);
      top.appendChild(el("span", "pill " + (sev === "free" ? "idle" : sev), statusText(d, sev)));
      card.appendChild(top);

      var mt = el("div", "metrics");
      if (sev === "free") {
        ["Batería", "FPS", "Ubicación", "Red"].forEach(function (k) { mt.appendChild(metric(k, "—", "na")); });
      } else {
        mt.appendChild(metric("Batería", d.battery >= 0 ? d.battery + " %" : "—",
          d.battery < 0 ? "na" : d.battery < 15 ? "crit" : d.battery < 25 ? "warn" : ""));
        mt.appendChild(metric("FPS", d.fps > 0 ? String(d.fps) : "—", d.fps > 0 && d.fps < 60 ? "warn" : d.fps > 0 ? "" : "na"));
        var al = ALIGN[d.align];
        mt.appendChild(metric("Ubicación",
          al === "ok" ? (d.alignQrCount || 1) + " QR" : al === "doing" ? "buscando" : "sin QR",
          al === "ok" ? "ok" : "warn"));
        mt.appendChild(metric("Error", al === "ok" ? (d.alignSpreadMm / 10).toFixed(1) + " cm" : "—",
          al === "ok" ? (d.alignSpreadMm > 50 ? "warn" : "ok") : "na"));
      }
      card.appendChild(mt);

      var act = el("div", "pactions");
      var pa = primary(d, sev);
      var main = el("button", "btn" + (pa.accent ? " btn-accent" : ""), pa.label);
      main.disabled = pa.disabled;
      if (pa.action) main.addEventListener("click", function () { send(pa.action, { deviceId: d.deviceId }); });
      act.appendChild(main);

      if (sev !== "free") {
        var more = el("button", "btn", expanded === d.deviceId ? "Menos" : "Más");
        more.style.flex = "0 0 88px";
        more.addEventListener("click", function () {
          expanded = expanded === d.deviceId ? null : d.deviceId;
          editing = null; render();
        });
        act.appendChild(more);
      }
      card.appendChild(act);

      if (expanded === d.deviceId && sev !== "free") {
        var mr = el("div", "more");
        var ren = el("button", "btn btn-sm", "Renombrar");
        ren.addEventListener("click", function () { editing = d.deviceId; expanded = null; render(); });
        mr.appendChild(ren);
        [["Identificar", "identify"], ["Fijar lugar", "pinSlot"], ["Liberar lugar", "releaseSlot"]]
          .forEach(function (p) {
            var b = el("button", "btn btn-sm", p[0]);
            b.addEventListener("click", function () { send(p[1], { deviceId: d.deviceId }); });
            mr.appendChild(b);
          });
        var kick = el("button", "btn btn-sm btn-crit", "Expulsar");
        kick.addEventListener("click", function () { send("kick", { deviceId: d.deviceId }); });
        mr.appendChild(kick);
        card.appendChild(mr);
      }

      host.appendChild(card);
    });

    $("#v-slots").textContent = state.connected + " de " + state.maxPlayers + " lugares";
  }

  function rename(d, value) {
    editing = null;
    send("rename", { deviceId: d.deviceId, value: (value || "").trim() });
  }

  // -------------------------------------------------------------- avisos

  function renderAlerts() {
    var host = $("#alerts");
    host.textContent = "";
    var items = [];

    state.devices.forEach(function (d) {
      if (!d.deviceId) return;
      var sev = severity(d);
      if (sev !== "crit" && sev !== "warn") return;
      items.push({ sev: sev, d: d });
    });

    if (!items.length) {
      var e = el("div", "empty");
      if (!state.ready) {
        e.appendChild(el("div", null, "Esperando al juego"));
        e.appendChild(el("div", null, "Cuando Unity levante el servidor, los cascos aparecen acá."));
        host.appendChild(e);
        setHealth("idle", "Sin conexión");
        return;
      }
      e.appendChild(el("div", null, "Sin avisos"));
      e.appendChild(el("div", null, "Los cascos están conectados, ubicados y con batería."));
      host.appendChild(e);
      setHealth("ok", "Todo en orden");
      return;
    }

    items.sort(function (a, b) { return (a.sev === "crit" ? 0 : 1) - (b.sev === "crit" ? 0 : 1); });

    items.forEach(function (it) {
      var a = el("div", "alert" + (it.sev === "crit" ? " crit" : ""));
      var x = el("div", "alert-x");
      x.appendChild(el("div", "alert-t", it.d.display || "Jugador " + it.d.slot));
      x.appendChild(el("div", "alert-d", alertFor(it.d, it.sev)));
      a.appendChild(x);
      var pa = primary(it.d, it.sev);
      if (pa.accent && pa.action) {
        var btn = el("button", "btn btn-sm btn-accent", pa.label);
        btn.addEventListener("click", function () { send(pa.action, { deviceId: it.d.deviceId }); });
        a.appendChild(btn);
      }
      host.appendChild(a);
    });

    var crit = items.some(function (i) { return i.sev === "crit"; });
    setHealth(crit ? "crit" : "warn",
      crit ? (items.length === 1 ? "1 casco necesita ayuda" : items.length + " cascos necesitan ayuda")
           : (items.length === 1 ? "1 aviso" : items.length + " avisos"));
  }

  function setHealth(kind, text) {
    $("#v-health").className = "health " + kind;
    $("#v-health-t").textContent = text;
  }

  // ------------------------------------- controles de la experiencia

  // Se dibujan segun lo que el juego registro en DomoOperatorConsole.ExperienceControls.
  // La consola no sabe que es el Jenga: si manana cambian los botones, aparecen solos.
  function renderControls() {
    var host = $("#controls");
    host.textContent = "";
    (state.controls || []).forEach(function (c) {
      if (c.group) return;                     // "Pruebas" y demas grupos no van aca
      var cls = "btn" + (c.danger ? " btn-crit" : c.toggle && c.on ? " btn-on" : "");
      var b = el("button", cls, c.toggle ? c.label + (c.on ? " · ON" : " · OFF") : c.label);
      b.disabled = !c.enabled;
      if (c.tooltip) b.title = c.tooltip;
      b.addEventListener("click", function () { send("control", { index: c.index }); });
      host.appendChild(b);
    });
    if (!host.children.length) {
      host.appendChild(el("div", "empty", "El juego no registró controles."));
    }
  }

  // ----------------------------------------------------------- sala y log

  function renderRoom() {
    var host = $("#room-rows");
    host.textContent = "";
    var any = false;
    state.devices.forEach(function (d) {
      if (!d.connected) return;
      any = true;
      var al = ALIGN[d.align];
      var r = el("div", "room-row");

      var n = el("div");
      n.style.minWidth = "120px";
      n.appendChild(el("div", null, d.display || "Jugador " + d.slot));
      n.appendChild(el("div", "log-t", "Lugar " + d.slot + " · " + d.id));
      r.appendChild(n);

      r.appendChild(el("span", "qr-chip", al === "ok" ? (d.alignQrCount || 1) + " QR" : "—"));

      var bar = el("div", "bar");
      var fill = el("i");
      fill.style.width = (al === "ok" ? 100 : al === "doing" ? 45 : 8) + "%";
      fill.style.background = al === "ok" ? "var(--ok)" : "var(--warn)";
      bar.appendChild(fill);
      r.appendChild(bar);

      r.appendChild(el("span", "pill " + (al === "ok" ? "ok" : "warn"),
        al === "ok" ? (d.alignSpreadMm / 10).toFixed(1) + " cm" : al === "doing" ? "midiendo" : "sin QR"));

      var btn = el("button", "btn btn-sm", "Ubicar");
      btn.addEventListener("click", function () { send("realign", { deviceId: d.deviceId }); });
      r.appendChild(btn);

      host.appendChild(r);
    });
    if (!any) host.appendChild(el("div", "empty", "No hay cascos conectados."));
  }

  // -------------------------------------------------- mapa de la sala

  // Redefinir la sala = un casco recorre el domo mirando cada QR de cerca. Al terminar,
  // la PC guarda el mapa y desde ahi cualquier QR ubica a cualquier casco.
  var pickingCalib = false;

  function renderMap() {
    var room = state.room || {};
    var txt = $("#map-state");
    var host = $("#map-actions");
    host.textContent = "";

    if (room.calibrating) {
      pickingCalib = false;
      txt.textContent = "Redefiniendo con " + (room.calibratingName || "un casco") +
                        " · " + (room.progress || "esperando…");
      var pa = el("div", "pactions");
      var fin = el("button", "btn btn-accent", "Terminar y guardar");
      fin.title = "El casco arma el mapa con los QR que midió y la PC lo reparte a todos";
      fin.addEventListener("click", function () { send("calibFinish"); });
      pa.appendChild(fin);
      var can = el("button", "btn", "Cancelar");
      can.addEventListener("click", function () { send("calibCancel"); });
      pa.appendChild(can);
      host.appendChild(pa);
      host.appendChild(el("div", "note",
        "Pedile que camine por el domo y mire cada QR de cerca, a menos de 2,5 m, " +
        "hasta que se ponga en verde."));
      return;
    }

    txt.textContent = room.hasMap
      ? (room.describe || "Mapa cargado") +
        (room.createdAt ? " · " + room.createdAt : "") +
        (room.calibratedBy ? " · por " + room.calibratedBy : "")
      : "Sin mapa. Los cascos se ubican solo con el QR de origen; redefiní la sala para que sirva cualquiera.";

    if (pickingCalib) {
      host.appendChild(el("div", "section-h", "¿Con qué casco?"));
      var grid = el("div", "controls");
      var any = false;
      state.devices.forEach(function (d) {
        if (!d.connected || d.slot <= 0) return;
        any = true;
        var b = el("button", "btn", d.display || "Jugador " + d.slot);
        b.addEventListener("click", function () {
          pickingCalib = false;
          send("calibStart", { deviceId: d.deviceId });
        });
        grid.appendChild(b);
      });
      if (!any) grid.appendChild(el("div", "empty", "No hay cascos conectados en juego."));
      host.appendChild(grid);
      var cancel = el("button", "btn btn-sm", "Cancelar");
      cancel.addEventListener("click", function () { pickingCalib = false; renderMap(); });
      host.appendChild(cancel);
      return;
    }

    var row = el("div", "pactions");
    var redef = el("button", "btn btn-accent", "Redefinir sala");
    redef.title = "Un casco recorre el domo midiendo los QR y arma el mapa de cero";
    redef.addEventListener("click", function () { pickingCalib = true; renderMap(); });
    row.appendChild(redef);

    if (room.hasMap) {
      var clr = el("button", "btn btn-crit", "Borrar mapa");
      clr.addEventListener("click", function () {
        if (clr.dataset.armed === "1") { send("clearMap"); return; }
        clr.dataset.armed = "1";
        clr.textContent = "¿Seguro?";
        setTimeout(function () {
          if (clr.isConnected) { clr.dataset.armed = ""; clr.textContent = "Borrar mapa"; }
        }, 3000);
      });
      row.appendChild(clr);
    }
    host.appendChild(row);
  }

  function renderLog() {
    var host = $("#log");
    var atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 30;
    host.textContent = "";
    var rows = state.log || [];
    if (warnFilter) rows = rows.filter(function (l) { return l.warning; });
    rows.forEach(function (l) {
      var r = el("div", "log-row" + (l.warning ? " w" : ""));
      r.appendChild(el("span", "log-t", l.time));
      r.appendChild(el("span", "log-x", l.text));
      host.appendChild(r);
    });
    if (atBottom) host.scrollTop = host.scrollHeight;

    var warns = (state.log || []).filter(function (l) { return l.warning; }).length;
    var badge = $("#v-warns");
    badge.textContent = String(warns);
    badge.hidden = warns === 0;
  }

  function render() {
    renderHeader();
    // Mientras se escribe un nombre no se reconstruyen las tarjetas: el poll cada 500 ms
    // destruiria el <input> y se perderia lo tipeado junto con el cursor.
    if (editing === null) renderPlayers();
    renderAlerts();
    renderControls();
    renderRoom();
    renderMap();
    renderLog();
    checkNotice();
  }

  // -------------------------------------------------------------- eventos

  document.querySelectorAll(".tab").forEach(function (t) {
    t.addEventListener("click", function () {
      document.querySelectorAll(".tab").forEach(function (o) { o.setAttribute("aria-selected", "false"); });
      t.setAttribute("aria-selected", "true");
      ["partida", "sala", "registro"].forEach(function (n) { $("#t-" + n).hidden = n !== t.dataset.tab; });
    });
  });

  $("#c-restart").addEventListener("change", function (e) {
    send("playersCanRestart", { value: e.target.checked ? "1" : "0" });
  });

  $("#b-msg").addEventListener("click", function () {
    var i = $("#msg-text");
    if (!i.value.trim()) return;
    send("message", { value: i.value.trim() });
    i.value = "";
  });
  $("#msg-text").addEventListener("keydown", function (e) {
    if (e.key === "Enter") $("#b-msg").click();
  });

  // Acciones que interrumpen a todos: doble toque para confirmar, como la consola IMGUI.
  function confirmButton(btnId, hintId, action) {
    var armed = 0;
    $("#" + btnId).addEventListener("click", function () {
      var now = Date.now();
      if (now - armed < 4000) {
        armed = 0;
        $("#" + hintId).hidden = true;
        send(action);
        return;
      }
      armed = now;
      $("#" + hintId).hidden = false;
      setTimeout(function () {
        if (Date.now() - armed >= 4000) $("#" + hintId).hidden = true;
      }, 4200);
    });
  }

  confirmButton("b-restart-tower", "b-restart-tower-hint", "restartExperience");
  confirmButton("b-endsession", "b-endsession-hint", "restartSession");

  $("#b-realign-all").addEventListener("click", function () { send("realignAll"); });

  $("#f-all").addEventListener("click", function () {
    warnFilter = false;
    $("#f-all").setAttribute("aria-pressed", "true");
    $("#f-warn").setAttribute("aria-pressed", "false");
    if (state) renderLog();
  });
  $("#f-warn").addEventListener("click", function () {
    warnFilter = true;
    $("#f-all").setAttribute("aria-pressed", "false");
    $("#f-warn").setAttribute("aria-pressed", "true");
    if (state) renderLog();
  });

  poll();
  setInterval(poll, POLL_MS);
})();
