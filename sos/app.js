(() => {
  'use strict';
  const API = 'https://rvsalufadckpcbgbgjrr.supabase.co/functions/v1/rutavalor-sos-enlace';
  const pattern = /^[A-Za-z0-9_-]{40,128}$/;
  const el = id => document.getElementById(id);
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get('t') || '';
  let lastLocation = '';
  let closed = false;
  let busy = false;
  let refreshInterval = null;
  const currentLink = location.origin + location.pathname + '#t=' + encodeURIComponent(token);

  const setStatus = (message, description, type = '') => {
    el('status').textContent = message;
    el('status').className = 'status' + (type ? ' ' + type : '');
    el('detail').textContent = description;
  };
  const setClosed = () => {
    closed = true;
    if (refreshInterval) clearInterval(refreshInterval);
    el('location').hidden = true;
    el('share').disabled = true;
    el('copy').disabled = true;
    setStatus('Alerta SOS finalizada', 'El conductor cerró esta alerta. Este enlace ya no permite consultar su ubicación.', 'closed');
  };

  const mapsUrl = (lat, lon) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(lat + ',' + lon);
  const embedUrl = (lat, lon) => {
    const d = 0.006;
    return 'https://www.openstreetmap.org/export/embed.html?bbox=' + encodeURIComponent([lon-d,lat-d,lon+d,lat+d].join(','))
      + '&layer=mapnik&marker=' + encodeURIComponent(lat + ',' + lon);
  };
  const refresh = async () => {
    if (busy || closed) return;
    busy = true;
    try {
      const response = await fetch(API + '?format=json&t=' + encodeURIComponent(token), {method:'GET', mode:'cors', cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer'});
      if (response.status === 410) { setClosed(); return; }
      if (!response.ok) {
        setStatus('No se pudo consultar la alerta', 'Comprueba tu conexión e intenta actualizar.', 'alert');
        return;
      }
      const data = await response.json();
      if (data?.ok !== true || data.estado !== 'activo') {setClosed();return;}
      el('location').hidden = false;
      if (data.ubicacion && Number.isFinite(data.ubicacion.latitud) && Number.isFinite(data.ubicacion.longitud)
          && Math.abs(data.ubicacion.latitud) <= 90 && Math.abs(data.ubicacion.longitud) <= 180) {
        const lat = data.ubicacion.latitud, lon = data.ubicacion.longitud;
        const key = lat.toFixed(6) + ',' + lon.toFixed(6);
        if (lastLocation !== key) {
          lastLocation = key;
          const frame = document.createElement('iframe');
          frame.title = 'Mapa de ubicación SOS';
          frame.loading = 'lazy';
          frame.referrerPolicy = 'no-referrer';
          frame.src = embedUrl(lat,lon);
          el('map').replaceChildren(frame);
        }
        const date = new Date(data.ubicacion.fecha || '');
        el('updated').hidden = false;
        el('updated').textContent = Number.isFinite(date.getTime())
          ? 'Última ubicación registrada: ' + date.toLocaleString('es-CO', {dateStyle:'medium',timeStyle:'short'})
          : 'Última ubicación registrada disponible';
        el('openMaps').href = mapsUrl(lat,lon);
        el('openMaps').hidden = false;
        setStatus('Alerta SOS activa', 'Ubicación disponible. Esta pantalla comprueba la posición aproximadamente cada 30 segundos.');
      } else {
        el('map').textContent = 'El SOS está activo, pero todavía no hay coordenadas disponibles.';
        el('openMaps').hidden = true;
        el('updated').hidden = true;
        setStatus('Alerta SOS activa', 'Esperando la primera ubicación del conductor.', 'alert');
      }
    } catch {
      setStatus('Conexión interrumpida', 'Se conserva la última ubicación mostrada. Intenta actualizar.', 'alert');
    } finally { busy = false; }
  };
  if (!pattern.test(token)) {
    setStatus('Enlace no disponible', 'Abre el enlace privado completo recibido por WhatsApp.', 'closed');
    el('share').disabled = true;
    el('copy').disabled = true;
    return;
  }
  el('refresh').addEventListener('click', refresh);
  el('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(currentLink);el('copyStatus').textContent = 'Enlace copiado'; }
    catch { el('copyStatus').textContent = 'Copia el enlace desde la barra del navegador.'; }
  });
  el('share').addEventListener('click', async () => {
    if (navigator.share) {
      try { await navigator.share({title:'RutaValor SOS', url:currentLink}); return; } catch { /* Cancelado: ofrecer copia */ }
    }
    el('copy').click();
  });
  refresh();
  refreshInterval = setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', () => {if (!document.hidden) refresh();});
})();
