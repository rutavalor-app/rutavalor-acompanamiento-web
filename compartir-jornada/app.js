(function () {
  "use strict";
  const api = "https://rvsalufadckpcbgbgjrr.supabase.co/functions/v1/portal-compartir-jornada",
    authApi = "https://rvsalufadckpcbgbgjrr.supabase.co/functions/v1/crear-comparticion-jornada";
  // Los fragmentos #t nunca viajan al servidor web. Mantenerlo en la URL
  // permite reabrir el enlace original desde WhatsApp tras cerrar Chrome.
  function getSession(key) {
    try {
      return sessionStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }
  function setSession(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch { /* El navegador puede restringir el almacenamiento local. */ }
  }
  const tokenMatch = location.hash.match(/^#t=([0-9a-f]{64})$/i);
  const token = tokenMatch ? tokenMatch[1].toLowerCase() : getSession("rv_share_token");
  if (tokenMatch) setSession("rv_share_token", token);
  let proof = getSession("rv_proof_" + token), coord = null, timer = null, waiting = false;
  let proofStorageKey = null;
  function clearProof() {
    proof = "";
    try {
      sessionStorage.removeItem("rv_proof_" + token);
    } catch { /* El navegador puede restringir el almacenamiento local. */ }
    try {
      if (proofStorageKey) localStorage.removeItem(proofStorageKey);
    } catch { /* El navegador puede restringir el almacenamiento local. */ }
  }
  function persistProof(expiry) {
    if (!proofStorageKey || !/^[0-9a-f]{64}$/.test(proof)) return;
    // Guardar sólo la credencial SMS, por un máximo de 24 horas en este navegador.
    // El servidor vuelve a autorizar cada consulta.
    let validUntil = Date.now() + 24 * 60 * 60 * 1000;
    const serverUntil = Date.parse(expiry || "");
    if (Number.isFinite(serverUntil)) validUntil = Math.min(validUntil, serverUntil);
    if (validUntil <= Date.now()) {
      clearProof();
      return;
    }
    try {
      localStorage.setItem(proofStorageKey, JSON.stringify({ proof: proof, until: validUntil }));
    } catch { /* El navegador puede restringir el almacenamiento local. */ }
  }
  async function boot() {
    try {
      // Nunca guardar el enlace privado completo como clave de almacenamiento.
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      proofStorageKey = "rv_share_proof_v1_" + Array.from(new Uint8Array(bytes), function (b) {
        return b.toString(16).padStart(2, "0");
      }).join("");
      const saved = localStorage.getItem(proofStorageKey);
      if (saved) {
        const item = JSON.parse(saved);
        if (
          item && typeof item.proof === "string" && /^[0-9a-f]{64}$/.test(item.proof) &&
          typeof item.until === "number" && item.until > Date.now()
        ) {
          proof = item.proof;
          setSession("rv_proof_" + token, proof);
        } else localStorage.removeItem(proofStorageKey);
      }
    } catch { /* El navegador puede restringir el almacenamiento local. */ }
    refresh();
  }
  function el(id) {
    return document.getElementById(id);
  }
  function visible(id, on) {
    el(id).classList.toggle("hidden", !on);
  }
  function info(t, error) {
    el("status").textContent = t;
    el("status").className = error ? "error" : "status";
  }
  function hide() {
    ["sms", "accept", "data", "retry"].forEach(function (k) {
      visible(k, false);
    });
  }
  function date(t) {
    const d = new Date(t);
    return isNaN(d.getTime())
      ? ""
      : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
  async function post(url, data) {
    // Evitar consultas bloqueadas indefinidamente al regresar del segundo plano.
    const cancel = new AbortController(),
      timeout = setTimeout(function () {
        cancel.abort();
      }, 15000);
    try {
      const response = await fetch(url, {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: cancel.signal,
      });
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }
  let expiryTimer = null, deadline = 0, last = null;
  function stopPolling() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }
  function poll() {
    stopPolling();
    timer = setInterval(function () {
      refresh(true);
    }, 30000);
  }
  function erase() {
    last = null;
    coord = null;
    el("point").textContent = "";
    el("locationStatus").textContent = "";
    el("journey").textContent = "";
    visible("coords", false);
    hide();
  }
  function expire() {
    stopPolling();
    erase();
    clearProof();
    info("El acceso a esta jornada ha vencido.", true);
  }
  function failure() {
    erase();
    visible("retry", true);
    info("No hay conexión con el servidor. Comprobaremos el acceso de nuevo.", true);
    poll();
  }
  function display(d, started) {
    const previous = last;
    erase();
    stopPolling();
    if (!d.ok) {
      const reason = d.codigo || "";
      if (reason === "SESION_SMS_REQUERIDA") {
        clearProof();
        info(
          "La verificación SMS ya no está disponible aquí. Abre el enlace en el navegador donde lo validaste o solicita otra invitación.",
          true,
        );
      } else if (reason === "JORNADA_NO_VIGENTE") {
        clearProof();
        info("La jornada finalizó o el acompañamiento ya no está disponible.", true);
      } else if (reason === "NO_AUTORIZADO" || reason === "CONTACTO_NO_VIGENTE") {
        clearProof();
        info("El enlace venció, fue revocado o ya no está autorizado.", true);
      } else if (reason === "SERVICIO_INDISPONIBLE") {
        failure();
        return;
      } else {
        info("No se pudo comprobar el acceso (" + reason + ").", true);
      }
      visible("retry", true);
      return;
    }
    if (d.estado === "pendiente_validacion") {
      info("Pendiente de verificación SMS.");
      visible("sms", true);
      return;
    }
    if (d.estado === "pendiente_envio") {
      info("Invitación pendiente de aceptación.");
      visible("accept", true);
      return;
    }
    if (d.estado !== "activa") {
      info("Acceso no disponible.", true);
      return;
    }

    // La hora del servidor y el inicio de la petición limitan el acceso incluso
    // con el reloj del navegador desajustado o la conexión interrumpida.
    const server = Date.parse(d.servidor_at);
    const until = Date.parse(d.expira_at);
    deadline = Number.isFinite(server) ? started + (until - server) : until;
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    if (!Number.isFinite(deadline) || deadline <= Date.now()) {
      expire();
      return;
    }
    expiryTimer = setTimeout(expire, deadline - Date.now());
    const paused = d.en_pausa === true;
    const allowed = d.ubicacion_autorizada === true &&
      (d.permiso === "seguimiento" || d.permiso === "ultima_ubicacion");
    // El sondeo de «última ubicación» sólo actualiza el estado entre transiciones.
    if (
      allowed && d.sin_cambio === true && previous && previous.revision === d.revision &&
      previous.permiso === d.permiso && previous.en_pausa === d.en_pausa
    ) {
      d.ubicacion = previous.ubicacion;
      d.capturada_at = previous.capturada_at;
      d.ubicacion_disponible = previous.ubicacion_disponible;
      d.ubicacion_reciente = previous.ubicacion_reciente &&
        Date.parse(d.capturada_at) >= (server || Date.now()) - 120000;
      d.esperando_gps = false;
    }
    if (
      allowed && d.ubicacion_disponible === true && d.ubicacion &&
      Number.isFinite(d.ubicacion.latitud) && Math.abs(d.ubicacion.latitud) <= 90 &&
      Number.isFinite(d.ubicacion.longitud) && Math.abs(d.ubicacion.longitud) <= 180 &&
      Number.isFinite(Date.parse(d.capturada_at))
    ) coord = d.ubicacion;
    last = d;
    info(
      paused
        ? "Las actualizaciones de ubicación están suspendidas."
        : "Información autorizada por el conductor.",
    );
    el("journey").textContent = paused ? "Jornada en pausa" : "Jornada en curso";
    el("journey").className = paused ? "badge paused" : "badge";
    visible("data", true);
    if (proof) persistProof(new Date(deadline).toISOString());
    el("permission").textContent = d.permiso === "solo_estado"
      ? "Solo estado"
      : d.permiso === "ultima_ubicacion"
      ? "Estado y última ubicación"
      : "Seguimiento de ubicación";
    el("expiry").textContent = "El acceso vence el " + date(d.expira_at) + ".";
    el("locationStatus").textContent = d.permiso === "solo_estado"
      ? "Este enlace muestra únicamente el estado de la jornada."
      : !allowed
      ? "Ubicación no disponible para este enlace."
      : !coord
      ? "No hay una ubicación autorizada disponible."
      : paused
      ? "Última ubicación autorizada el " + date(d.capturada_at) + "."
      : d.esperando_gps === true
      ? "Esperando la primera ubicación tras reanudar. Última ubicación anterior del " + date(d.capturada_at) + "."
      : d.ubicacion_reciente === true
      ? "Última ubicación registrada el " + date(d.capturada_at) + "."
      : "Última ubicación conocida el " + date(d.capturada_at) +
        ". El conductor podría haberse desplazado.";
    visible("coords", !!coord);
    if (coord) {
      el("point").textContent = coord.latitud + ", " + coord.longitud;
      el("map").textContent = paused || !d.ubicacion_reciente
        ? "Ver última ubicación en el mapa"
        : "Ver ubicación en el mapa";
    }
    visible("receipt", d.confirmado_recibido !== true);
    poll();
  }
  async function consult(automatic) {
    const data = { accion: "consultar", token: token, acceso: proof };
    if (
      automatic && last && last.permiso === "ultima_ubicacion" && last.ubicacion_autorizada &&
      !last.esperando_gps
    ) {
      data.revision = last.revision;
    }
    const started = Date.now();
    const reply = await post(api, data);
    if (document.hidden) {
      erase();
      return;
    }
    display(reply, started);
  }
  async function refresh(automatic) {
    if (waiting || document.hidden) return;
    waiting = true;
    try {
      await consult(automatic === true);
    } catch {
      failure();
    } finally {
      waiting = false;
    }
  }
  async function action(name) {
    if (waiting) return;
    waiting = true;
    try {
      const d = await post(api, { accion: name, token: token, acceso: proof });
      if (d.ok) await consult(false);
      else display(d, Date.now());
    } catch {
      failure();
    } finally {
      waiting = false;
    }
  }
  el("verify").onclick = async function () {
    if (waiting) return;
    const code = el("otp").value.trim();
    if (!/^\d{4,10}$/.test(code)) {
      info("Escribe el código numérico.", true);
      return;
    }
    waiting = true;
    try {
      const started = Date.now();
      const d = await post(authApi, { accion: "confirmar_sms", token: token, codigo: code });
      if (!d.ok || !d.sesion_visualizador) {
        const message = d.codigo === "CODIGO_NO_COINCIDE"
          ? "Twilio no reconoció el código recibido. Puedes volver a intentarlo mientras siga vigente."
          : d.codigo === "CODIGO_NO_VIGENTE" || d.codigo === "VALIDACION_NO_AUTORIZADA"
          ? "Este código o enlace ya no está vigente. Solicita una nueva invitación."
          : d.codigo === "LIMITE_INTENTOS"
          ? "Se alcanzó el límite de intentos. Solicita una nueva verificación."
          : d.codigo === "SERVICIO_VERIFICACION_NO_DISPONIBLE" || d.codigo === "CONFIGURACION_SMS_PENDIENTE"
          ? "El servicio de verificación no respondió correctamente. Intenta nuevamente más tarde."
          : "No se pudo completar la verificación. El código no necesariamente ha vencido.";
        info(message, true);
        return;
      }
      proof = d.sesion_visualizador;
      setSession("rv_proof_" + token, proof);
      const remaining = Date.parse(d.expira_at) - Date.parse(d.servidor_at);
      persistProof(Number.isFinite(remaining) ? new Date(started + remaining).toISOString() : d.expira_at);
      el("otp").value = "";
      await consult(false);
    } catch {
      failure();
    } finally {
      waiting = false;
    }
  };
  el("retry").onclick = refresh;
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      stopPolling();
      erase();
    } else if (/^[0-9a-f]{64}$/.test(token)) refresh();
  });
  globalThis.addEventListener("pagehide", function () {
    stopPolling();
    erase();
  });
  globalThis.addEventListener("offline", function () {
    if (last) failure();
  });
  // El fragmento de otra invitación exige validar de nuevo el navegador.
  globalThis.addEventListener("hashchange", function () {
    stopPolling();
    erase();
    location.reload();
  });
  globalThis.addEventListener("pageshow", function (event) {
    if (event.persisted && /^[0-9a-f]{64}$/.test(token)) refresh();
  });
  globalThis.addEventListener("online", function () {
    if (/^[0-9a-f]{64}$/.test(token)) refresh();
  });
  el("acceptBtn").onclick = function () {
    action("aceptar");
  };
  el("receipt").onclick = function () {
    action("confirmar_recibido");
  };
  el("refresh").onclick = refresh;
  el("map").onclick = function () {
    if (deadline <= Date.now()) {
      expire();
      return;
    }
    if (coord) {
      globalThis.open(
        "https://www.google.com/maps/search/?api=1&query=" +
          encodeURIComponent(coord.latitud + "," + coord.longitud),
        "_blank",
        "noopener,noreferrer",
      );
    }
  };
  if (!/^[0-9a-f]{64}$/.test(token)) {
    hide();
    info("Abre el enlace privado enviado por el conductor.", true);
    return;
  }
  boot();
})();
