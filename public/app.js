const state = {
  health: null,
  trips: [],
  selectedTripId: null,
  searchQuery: '',
  currentAssessment: null,
  currentInput: null,
  currentMatches: [],
  photoDataUrl: null,
  senderTab: 'new',
  authTab: 'login',
  token: localStorage.getItem('returnroute-token') || null,
  user: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(message) {
  const container = $('#toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function switchView(viewName) {
  const validViews = [
    'overview',
    'explore',
    'sender',
    'deliveries',
    'operator',
    'messages',
    'notifications',
    'safety',
    'auth',
    'presenter',
  ];
  const safeView = validViews.includes(viewName) ? viewName : 'overview';
  $$('.view').forEach((v) => v.classList.remove('is-active'));
  $$('.rail-btn, .mobile-nav-btn').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.view === safeView);
  });

  const target = $(`#view-${safeView}`);
  if (target) target.classList.add('is-active');
  const shell = $('.workspace-shell');
  if (shell) shell.classList.toggle('is-overview-active', safeView === 'overview');
  localStorage.setItem('returnroute-active-view', safeView);

  if (safeView === 'overview') renderOverviewAndContext();
  if (safeView === 'explore') {
    loadTrips();
    loadTrackingWorkspace();
    if (mapLibreMap) setTimeout(() => mapLibreMap.resize(), 60);
    if (leafletMap) setTimeout(() => leafletMap.invalidateSize(), 50);
  }
  if (safeView === 'sender') loadSenderRequests();
  if (safeView === 'deliveries') loadDeliveriesAndContext();
  if (safeView === 'operator') loadOperatorRequests();
  if (safeView === 'messages') loadMessagesWorkspace();
  if (safeView === 'notifications') loadNotificationsView();
  if (safeView === 'auth' && state.user) loadAccountProfile();
}

function setSenderTab(tab) {
  state.senderTab = tab;
  localStorage.setItem('returnroute-sender-tab', tab);
  $$('[data-sender-tab]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.senderTab === tab);
  });
  $$('[data-sender-panel]').forEach((panel) => {
    const matchesTab = panel.dataset.senderPanel === tab;
    panel.classList.toggle('sender-panel-hidden', !matchesTab);
  });
}

const API_BASE = window.location.protocol === 'file:' ? 'http://localhost:3000' : '';

async function apiFetch(url, options = {}) {
  const authHeaders = state.token ? { Authorization: `Bearer ${state.token}` } : {};
  const timeoutMs = Number(options.timeoutMs || 12000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${API_BASE}${url}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Request timed out. Please check your connection and try again.');
    }
    throw new Error('Cannot reach ReturnRoute server. Ensure the server is running (npm start) or check your connection.');
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

const FALLBACK_TOWNS = [
  'Harare', 'Bulawayo', 'Mutare', 'Gweru', 'Masvingo', 'Kwekwe',
  'Kadoma', 'Chinhoyi', 'Marondera', 'Bindura', 'Kariba',
  'Victoria Falls', 'Hwange', 'Zvishavane', 'Beitbridge', 'Rusape',
];

const FALLBACK_VEHICLES = [
  'Sedan / Hatchback Boot',
  'Pickup Bakkie (Covered)',
  'Pickup Bakkie (Open)',
  'Panel Van / Sprinter',
  'Box Truck',
  'Intercity Coach Cargo Hold',
];

function populateSelect(selectEl, items, defaultVal) {
  if (!selectEl) return;
  selectEl.innerHTML = '';
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item;
    opt.textContent = item;
    if (defaultVal && item === defaultVal) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

function initIntroSplash() {
  const splash = $('#intro-splash');
  if (!splash) return;

  if (sessionStorage.getItem('returnroute-intro-seen') === 'true') {
    splash.hidden = true;
    return;
  }

  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    sessionStorage.setItem('returnroute-intro-seen', 'true');
    splash.classList.add('is-leaving');
    setTimeout(() => {
      splash.hidden = true;
    }, 460);
  };

  const timer = setTimeout(dismiss, 4000);
  $('#splash-skip-btn')?.addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
  });
  splash.addEventListener('click', (e) => {
    if (e.target === splash) {
      clearTimeout(timer);
      dismiss();
    }
  });
}

async function initApp() {
  initIntroSplash();
  applyTheme(localStorage.getItem('returnroute-theme') || 'dark');
  applyDemoAuthVisibility(localStorage.getItem('returnroute-hide-demo') === 'true');

  // Populate origin/destination & vehicle selects immediately so they work even before health resolves
  populateSelect($('#pickupTown'), FALLBACK_TOWNS, 'Harare');
  populateSelect($('#destinationTown'), FALLBACK_TOWNS, 'Gweru');
  populateSelect($('#opOrigin'), FALLBACK_TOWNS, 'Harare');
  populateSelect($('#opDestination'), FALLBACK_TOWNS, 'Bulawayo');
  populateSelect($('#opVehicleType'), FALLBACK_VEHICLES, 'Pickup Bakkie (Covered)');

  try {
    const health = await apiFetch('/api/health');
    state.health = health;
    syncPresentModeUI(health.presentMode !== false);
    syncMadnessModeUI(Boolean(health.madnessMode));

    const aiPill = $('#ai-mode-pill');
    if (health.aiMode === 'caimex') {
      aiPill.textContent = `CAIMEX AI (${health.aiModel})`;
      aiPill.className = 'pill pill-ai';
    } else {
      aiPill.textContent = 'Demo Mode (CAIMEX Unconfigured)';
      aiPill.className = 'pill pill-demo';
    }

    if (health.seedDemo) {
      applyDemoAuthVisibility(localStorage.getItem('returnroute-hide-demo') === 'true');
    }

    initMapLibreGlobe();

    populateSelect($('#pickupTown'), health.towns, 'Harare');
    populateSelect($('#destinationTown'), health.towns, 'Gweru');
    populateSelect($('#opOrigin'), health.towns, 'Harare');
    populateSelect($('#opDestination'), health.towns, 'Bulawayo');
    populateSelect($('#opVehicleType'), health.vehicleTypes, 'Pickup Bakkie (Covered)');

    $('#prohibited-list').innerHTML = health.prohibitedItems
      .map((item) => `<li>${escapeHtml(item)}</li>`)
      .join('');
  } catch (err) {
    const aiPill = $('#ai-mode-pill');
    if (aiPill) {
      aiPill.textContent = 'Server Unreachable';
      aiPill.className = 'pill pill-demo';
    }
    showToast(`Startup warning: ${err.message}`);
    initMapLibreGlobe();
  }

  setSenderTab(localStorage.getItem('returnroute-sender-tab') || 'new');
  setAuthTab(localStorage.getItem('returnroute-auth-tab') || 'login');
  applyLanguage(localStorage.getItem('returnroute-lang') || 'en', false);
  await restoreSession();
  await Promise.allSettled([
    loadTrips(),
    loadSenderRequests(),
    loadOperatorRequests(),
    loadNotificationsView(),
    loadAccountProfile(),
    loadPromptTransparency(),
  ]);

  const routeViewMap = {
    '/': 'overview',
    '/overview': 'overview',
    '/map': 'explore',
    '/tracking': 'explore',
    '/explore': 'explore',
    '/send': 'sender',
    '/sender': 'sender',
    '/deliveries': 'deliveries',
    '/operator': 'operator',
    '/trips': 'operator',
    '/messages': 'messages',
    '/notifications': 'notifications',
    '/safety': 'safety',
    '/support': 'safety',
    '/auth': 'auth',
    '/account': 'auth',
  };
  const pathView = routeViewMap[window.location.pathname.toLowerCase()];
  const savedView = pathView || localStorage.getItem('returnroute-active-view') || 'overview';
  const canRestorePresenter = savedView !== 'presenter' || sessionStorage.getItem('returnroute-presenter-unlocked') === 'true';
  switchView(canRestorePresenter ? savedView : 'overview');
  renderOverviewAndContext();

  if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('offline', () => showToast('You are offline. Cached pages remain visible; live actions require connection.'));
  window.addEventListener('online', () => showToast('Connection restored.'));
}

async function restoreSession() {
  if (!state.token) {
    updateAuthUI();
    return;
  }
  try {
    const { user } = await apiFetch('/api/auth/me');
    state.user = user;
  } catch {
    state.token = null;
    state.user = null;
    localStorage.removeItem('returnroute-token');
  }
  updateAuthUI();
}

function updateAuthUI() {
  const navBtn = $('#auth-nav-btn');
  const signedInCard = $('#auth-signed-in-card');
  const formsWrap = $('#auth-forms-wrap');
  const modeTabs = $('#auth-mode-tabs');

  if (state.user) {
    if (navBtn) navBtn.textContent = `${state.user.name.split(' ')[0]} (${state.user.role})`;
    if (signedInCard) signedInCard.hidden = false;
    if (formsWrap) formsWrap.hidden = true;
    if (modeTabs) modeTabs.hidden = true;
    if ($('#auth-user-name')) $('#auth-user-name').textContent = state.user.name;
    if ($('#auth-user-email')) $('#auth-user-email').textContent = state.user.email;
    if ($('#auth-user-role')) $('#auth-user-role').textContent = state.user.role.toUpperCase();
    if ($('#opName') && !$('#opName').value && state.user.role === 'operator') {
      $('#opName').value = state.user.name;
    }
  } else {
    if (navBtn) navBtn.textContent = t('btn_sign_in', 'Sign In');
    if (signedInCard) signedInCard.hidden = true;
    if (formsWrap) formsWrap.hidden = false;
    if (modeTabs) modeTabs.hidden = false;
  }
}

function setAuthTab(tab) {
  state.authTab = tab;
  localStorage.setItem('returnroute-auth-tab', tab);
  $$('[data-auth-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.authTab === tab));
  $$('[data-auth-panel]').forEach((panel) => {
    panel.classList.toggle('sender-panel-hidden', panel.dataset.authPanel !== tab);
  });
}

function initials(name) {
  return String(name || 'RR')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

async function loadTrips() {
  try {
    const { trips } = await apiFetch('/api/trips');
    state.trips = trips;
    if ($('#op-kpi-trips')) {
      $('#op-kpi-trips').textContent = String(state.trips.filter((t) => t.status === 'open').length);
    }
    renderExploreTrips();
  } catch (err) {
    showToast(err.message);
    const container = $('#explore-trips-list');
    if (container) {
      container.innerHTML = `
        <div style="padding:1rem; text-align:center;">
          <p class="muted small">Could not load corridor trips: ${escapeHtml(err.message)}</p>
          <button type="button" class="btn btn-sm btn-primary" id="retry-trips-btn">Retry</button>
        </div>
      `;
      $('#retry-trips-btn')?.addEventListener('click', () => loadTrips());
    }
    if ($('#ftc-badge')) $('#ftc-badge').textContent = 'Unavailable';
    if ($('#ftc-operator')) $('#ftc-operator').textContent = 'Trips unavailable';
    if ($('#ftc-vehicle')) $('#ftc-vehicle').textContent = 'Check connection and click Retry.';
  }
}

function renderExploreTrips() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.trips.filter((t) => {
    if (!q) return true;
    return [t.origin, t.destination, t.vehicleType, t.vehicleLabel, t.operatorName, ...(t.stops || [])]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  $('#explore-trip-count').textContent = String(filtered.length);
  const container = $('#explore-trips-list');

  if (!filtered.length) {
    const hasQuery = Boolean(q);
    container.innerHTML = hasQuery
      ? `
      <div style="padding:1rem; text-align:center;">
        <p class="muted small">No open trips match "${escapeHtml(state.searchQuery.trim())}".</p>
        <button type="button" class="btn btn-sm btn-ghost" id="clear-search-btn">Clear Search</button>
      </div>
    `
      : `
      <div style="padding:1rem; text-align:center;">
        <p class="muted small">No open trips listed yet.</p>
        <button type="button" class="btn btn-sm btn-primary" id="empty-list-trip-btn">+ List a Trip</button>
      </div>
    `;
    $('#clear-search-btn')?.addEventListener('click', () => {
      state.searchQuery = '';
      if ($('#global-search-input')) $('#global-search-input').value = '';
      if (typeof syncCorridorFilterChips === 'function') syncCorridorFilterChips('');
      renderExploreTrips();
    });
    $('#empty-list-trip-btn')?.addEventListener('click', () => switchView('operator'));
    $('#ftc-badge').textContent = hasQuery ? 'No Matches' : 'No Active Trips';
    $('#ftc-price').textContent = '—';
    $('#ftc-operator').textContent = hasQuery ? 'No matching trips' : 'List a Trip to Start';
    $('#ftc-vehicle').textContent = hasQuery
      ? 'Try clearing your search or selecting another corridor town.'
      : 'Operators can publish spare cargo capacity in the Trips tab.';
    $('#ftc-origin').textContent = '—';
    $('#ftc-dest').textContent = '—';
    $('#ftc-capacity').textContent = '0 kg';
    $('#ftc-capacity-fill').style.width = '0%';
    $('#ftc-send-btn').disabled = true;
    $('#map-route-badge').textContent = 'No active route';
    return;
  }
  $('#ftc-send-btn').disabled = false;

  if (!state.selectedTripId || !filtered.some((t) => t.id === state.selectedTripId)) {
    state.selectedTripId = filtered[0].id;
  }

  container.innerHTML = filtered
    .map(
      (t) => `
    <button type="button" class="roster-item ${t.id === state.selectedTripId ? 'is-selected' : ''}" data-trip-select="${escapeHtml(t.id)}">
      <span class="avatar-circle">${escapeHtml(initials(t.operatorName))}</span>
      <span class="roster-meta">
        <span class="roster-route">${escapeHtml(t.origin)} → ${escapeHtml(t.destination)}</span>
        <span class="roster-sub">${escapeHtml(t.departureDate)} · ${escapeHtml(t.vehicleType)}</span>
      </span>
      <span class="roster-cap">${escapeHtml(t.availableCapacityKg)}kg</span>
    </button>
  `
    )
    .join('');

  const selected = filtered.find((t) => t.id === state.selectedTripId) || filtered[0];
  updateFloatingTripCard(selected);
}

function updateFloatingTripCard(trip) {
  if (!trip) return;
  const hideDemo = localStorage.getItem('returnroute-hide-demo') === 'true';
  const cleanOpBadge = trip.isDemo && hideDemo ? 'Independent Operator' : (trip.isDemo ? `${trip.operatorBadge} · Demo` : trip.operatorBadge);
  const cleanOpName = hideDemo ? trip.operatorName.replace(/\s*\(Demo\)$/i, '') : trip.operatorName;
  $('#ftc-badge').textContent = cleanOpBadge;
  $('#ftc-price').textContent = trip.isDemo && !hideDemo
    ? `$${trip.indicativePriceUsd} est. (Demo)`
    : `$${trip.indicativePriceUsd} est.`;
  $('#ftc-operator').textContent = cleanOpName;
  $('#ftc-vehicle').textContent = `${trip.vehicleType} · ${trip.vehicleLabel}`;
  $('#ftc-origin').textContent = `${trip.origin} (${trip.departureDate} · ${trip.departureWindow})`;
  $('#ftc-dest').textContent = trip.stops?.length
    ? `${trip.destination} (via ${trip.stops.join(', ')})`
    : trip.destination;
  $('#ftc-capacity').textContent = `${trip.availableCapacityKg} kg`;
  const pct = Math.min(100, Math.max(15, Math.round((trip.availableCapacityKg / 1500) * 100)));
  $('#ftc-capacity-fill').style.width = `${pct}%`;
  $('#map-route-badge').textContent = `${trip.origin} → ${trip.destination}`;

  // Highlight active route on Leaflet OpenStreetMap (and SVG fallback if active)
  updateLeafletTripRoute(trip);

  $$('.route-line').forEach((line) => {
    line.setAttribute('stroke-opacity', '0');
    line.setAttribute('stroke-width', '4');
    line.classList.remove('is-active-route');
  });
  const key = `route-${trip.origin.toLowerCase()}-${trip.destination.toLowerCase()}`;
  const activeLine = document.getElementById(key);
  if (activeLine) {
    activeLine.setAttribute('stroke-opacity', '0.9');
    activeLine.setAttribute('stroke-width', '5.5');
    activeLine.classList.add('is-active-route');
  }

  // Fetch cached corridor route metrics & route weather
  fetchRouteMetrics(trip.origin, trip.destination, trip.stops || []);
  loadRouteWeatherPreview(trip.origin, trip.destination, trip.departureDate);
  if (typeof renderOverviewAndContext === 'function') renderOverviewAndContext();
}

const ZIMBABWE_TOWN_COORDS = {
  Harare: [-17.8252, 31.0335],
  Bulawayo: [-20.1325, 28.6265],
  Mutare: [-18.9707, 32.6709],
  Gweru: [-19.45, 29.8167],
  Masvingo: [-20.0637, 30.8277],
  Kwekwe: [-18.9281, 29.8149],
  Kadoma: [-18.3333, 29.9167],
  Chinhoyi: [-17.3667, 30.2],
  Marondera: [-18.1853, 31.5519],
  Bindura: [-17.3019, 31.3306],
  Kariba: [-16.5167, 28.8],
  'Victoria Falls': [-17.9243, 25.8572],
  Hwange: [-18.3645, 26.4987],
  Zvishavane: [-20.3267, 30.0665],
  Beitbridge: [-22.2167, 30.0],
  Rusape: [-18.5278, 32.1284],
};

const CORE_CORRIDOR_PINS = ['Harare', 'Bulawayo', 'Gweru', 'Mutare', 'Masvingo', 'Kadoma', 'Kwekwe', 'Kariba', 'Victoria Falls', 'Beitbridge'];
let mapLibreMap = null;
let mapLibreMode = '3d'; // '3d' | '2d'
let leafletMap = null;
let leafletRouteLayer = null;

function buildMapLibreStyle(isLight) {
  return {
    version: 8,
    projection: { type: mapLibreMode === '2d' ? 'mercator' : 'globe' },
    sky: isLight
      ? { 'sky-color': '#dfe5ef', 'horizon-color': '#f3f2ed', 'fog-color': '#e8e6df', 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.2] }
      : { 'sky-color': '#060913', 'horizon-color': '#122244', 'fog-color': '#0b1020', 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.3] },
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '&copy; OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'bg-space',
        type: 'background',
        paint: { 'background-color': isLight ? '#e4e7ee' : '#07090f' },
      },
      {
        id: 'osm-tiles',
        type: 'raster',
        source: 'osm',
        paint: isLight
          ? { 'raster-saturation': -0.15, 'raster-brightness-max': 0.98, 'raster-contrast': 0.05 }
          : { 'raster-saturation': -0.55, 'raster-brightness-min': 0.04, 'raster-brightness-max': 0.36, 'raster-contrast': 0.32, 'raster-hue-rotate': 185 },
      },
    ],
  };
}

function addMapLibreCustomLayers(isLight) {
  if (!mapLibreMap || mapLibreMap.getSource('rr-route-source')) return;
  const townFeatures = CORE_CORRIDOR_PINS.map((town) => {
    const coords = ZIMBABWE_TOWN_COORDS[town];
    if (!coords) return null;
    return {
      type: 'Feature',
      properties: {
        town,
        isHub: ['Harare', 'Bulawayo', 'Gweru'].includes(town),
      },
      geometry: { type: 'Point', coordinates: [coords[1], coords[0]] },
    };
  }).filter(Boolean);

  mapLibreMap.addSource('rr-route-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  mapLibreMap.addLayer({
    id: 'rr-route-line',
    type: 'line',
    source: 'rr-route-source',
    paint: {
      'line-color': isLight ? '#9e7c44' : '#dfc08a',
      'line-width': 4,
      'line-dasharray': [2, 1.5],
      'line-opacity': 0.92,
    },
  });

  mapLibreMap.addSource('rr-towns-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: townFeatures },
  });
  mapLibreMap.addLayer({
    id: 'rr-towns-circle',
    type: 'circle',
    source: 'rr-towns-source',
    paint: {
      'circle-radius': ['case', ['get', 'isHub'], 7, 5],
      'circle-color': ['case', ['get', 'isHub'], '#34c76a', '#c9a96e'],
      'circle-stroke-width': 2,
      'circle-stroke-color': isLight ? '#ffffff' : '#0b1020',
    },
  });

  mapLibreMap.addSource('rr-live-source', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  mapLibreMap.addLayer({
    id: 'rr-live-circle',
    type: 'circle',
    source: 'rr-live-source',
    paint: {
      'circle-radius': 8,
      'circle-color': '#34c76a',
      'circle-stroke-width': 2.5,
      'circle-stroke-color': '#ffffff',
    },
  });

  mapLibreMap.on('click', 'rr-towns-circle', (e) => {
    const town = e.features?.[0]?.properties?.town;
    if (!town) return;
    const next = state.searchQuery.trim().toLowerCase() === town.toLowerCase() ? '' : town;
    applyCorridorFilter(next);
  });
  mapLibreMap.on('mouseenter', 'rr-towns-circle', () => {
    mapLibreMap.getCanvas().style.cursor = 'pointer';
  });
  mapLibreMap.on('mouseleave', 'rr-towns-circle', () => {
    mapLibreMap.getCanvas().style.cursor = '';
  });
}

function setMapProjectionMode(mode, fly = true) {
  mapLibreMode = mode === '2d' ? '2d' : '3d';
  const btn3d = $('#map-mode-3d');
  const btn2d = $('#map-mode-2d');
  if (btn3d) {
    btn3d.classList.toggle('is-active', mapLibreMode === '3d');
    btn3d.setAttribute('aria-pressed', String(mapLibreMode === '3d'));
  }
  if (btn2d) {
    btn2d.classList.toggle('is-active', mapLibreMode === '2d');
    btn2d.setAttribute('aria-pressed', String(mapLibreMode === '2d'));
  }
  if ($('#map-mode-badge')) {
    $('#map-mode-badge').textContent = mapLibreMode === '2d'
      ? 'MapLibre 2D Map · OpenStreetMap'
      : 'MapLibre 3D Globe · OpenStreetMap';
  }
  if (!mapLibreMap) return;
  try {
    mapLibreMap.setProjection({ type: mapLibreMode === '2d' ? 'mercator' : 'globe' });
    if (fly) {
      mapLibreMap.flyTo({
        center: [29.1549, -19.0154],
        zoom: mapLibreMode === '2d' ? 6.2 : 2.9,
        pitch: mapLibreMode === '2d' ? 0 : 18,
        duration: 900,
      });
    }
  } catch {
    // Ignore projection transition if style still loading
  }
}

function initMapLibreGlobe() {
  if (mapLibreMap) return;
  const globeEl = $('#maplibre-globe-canvas');
  const leafletEl = $('#leaflet-map-canvas');
  const svg = $('#schematic-map-svg');

  if (!globeEl || !window.maplibregl) {
    if (globeEl) globeEl.hidden = true;
    initLeafletMap();
    return;
  }

  try {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    globeEl.hidden = false;
    if (leafletEl) leafletEl.hidden = true;
    if (svg) svg.hidden = true;

    mapLibreMap = new window.maplibregl.Map({
      container: 'maplibre-globe-canvas',
      style: buildMapLibreStyle(isLight),
      center: [29.1549, -19.0154],
      zoom: 2.9,
      minZoom: 1.5,
      maxZoom: 15,
      pitch: 18,
      attributionControl: true,
    });

    mapLibreMap.on('load', () => {
      addMapLibreCustomLayers(document.documentElement.getAttribute('data-theme') === 'light');
      const selected = state.trips.find((t) => t.id === state.selectedTripId);
      if (selected) updateLeafletTripRoute(selected);
    });

    // Smoothly transition between 3D Globe and 2D flat map on zoom threshold
    mapLibreMap.on('zoomend', () => {
      const z = mapLibreMap.getZoom();
      if (z >= 4.8 && mapLibreMode === '3d') {
        setMapProjectionMode('2d', false);
      } else if (z < 4.5 && mapLibreMode === '2d') {
        setMapProjectionMode('3d', false);
      }
    });
  } catch {
    mapLibreMap = null;
    if (globeEl) globeEl.hidden = true;
    initLeafletMap();
  }
}

$('#map-mode-3d')?.addEventListener('click', () => setMapProjectionMode('3d', true));
$('#map-mode-2d')?.addEventListener('click', () => setMapProjectionMode('2d', true));

function initLeafletMap() {
  if (leafletMap) return;
  const canvas = $('#leaflet-map-canvas');
  const svg = $('#schematic-map-svg');
  if (!canvas || !window.L) {
    if (canvas) canvas.hidden = true;
    if (svg) svg.hidden = false;
    $('#map-mode-badge').textContent = 'Schematic Corridor Map · Offline Fallback';
    return;
  }

  canvas.hidden = false;
  if (svg) svg.hidden = true;
  $('#map-mode-badge').textContent = 'OpenStreetMap · Corridor Map';

  leafletMap = window.L.map(canvas, {
    center: [-19.0154, 29.1549],
    zoom: 6,
    minZoom: 5,
    maxZoom: 14,
    zoomControl: false,
    attributionControl: true,
  });

  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 18,
  }).addTo(leafletMap);

  CORE_CORRIDOR_PINS.forEach((town) => {
    const coords = ZIMBABWE_TOWN_COORDS[town];
    if (!coords) return;
    const isHub = ['Harare', 'Bulawayo', 'Gweru'].includes(town);
    const marker = window.L.circleMarker(coords, {
      radius: isHub ? 7 : 5.5,
      color: isHub ? '#dfc08a' : '#c9a96e',
      weight: 2,
      fillColor: isHub ? '#34c76a' : '#c9a96e',
      fillOpacity: 0.9,
    }).addTo(leafletMap);

    marker.bindTooltip(town, {
      permanent: true,
      direction: 'top',
      offset: [0, -6],
      className: 'rr-town-label',
    });

    marker.on('click', () => {
      const next = state.searchQuery.trim().toLowerCase() === town.toLowerCase() ? '' : town;
      applyCorridorFilter(next);
    });
  });

  leafletRouteLayer = window.L.layerGroup().addTo(leafletMap);
  const selected = state.trips.find((t) => t.id === state.selectedTripId);
  if (selected) updateLeafletTripRoute(selected);
}

function updateLeafletTripRoute(trip) {
  if (!trip) return;
  const towns = [trip.origin, ...(trip.stops || []), trip.destination];
  const points = towns.map((t) => ZIMBABWE_TOWN_COORDS[t]).filter(Boolean);
  if (points.length < 2) return;

  if (mapLibreMap && mapLibreMap.getSource('rr-route-source')) {
    const lngLatCoords = points.map(([lat, lng]) => [lng, lat]);
    mapLibreMap.getSource('rr-route-source').setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: lngLatCoords } }],
    });
    return;
  }

  if (!leafletMap || !leafletRouteLayer) return;
  leafletRouteLayer.clearLayers();

  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const lineColor = isLight ? '#9e7c44' : '#dfc08a';

  window.L.polyline(points, {
    color: lineColor,
    weight: 4,
    opacity: 0.9,
    dashArray: '8 6',
  }).addTo(leafletRouteLayer);

  const isMobile = window.innerWidth <= 900;
  leafletMap.fitBounds(window.L.latLngBounds(points), {
    paddingTopLeft: isMobile ? [20, 20] : [300, 60],
    paddingBottomRight: isMobile ? [20, 20] : [300, 40],
    maxZoom: 8,
  });
}

const routeMetricsCache = new Map();

async function fetchRouteMetrics(origin, destination, stops = []) {
  const stopKey = Array.isArray(stops) ? stops.join(',') : '';
  const cacheKey = `${origin}|${stopKey}|${destination}`;
  const isStillSelected = () => {
    const active = state.trips.find((t) => t.id === state.selectedTripId);
    return !active || (active.origin === origin && active.destination === destination);
  };
  if (routeMetricsCache.has(cacheKey)) {
    const cached = routeMetricsCache.get(cacheKey);
    if (cached?.distanceText && cached?.durationText && isStillSelected()) {
      $('#map-route-badge').textContent = `${origin} → ${destination} · ${cached.distanceText} (${cached.durationText})`;
    }
    return;
  }
  try {
    const data = await apiFetch(
      `/api/maps/route?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&stops=${encodeURIComponent(stopKey)}`
    );
    if (data.mode === 'openrouteservice' && data.distanceText && data.durationText) {
      routeMetricsCache.set(cacheKey, data);
    }
    if (data.distanceText && data.durationText && isStillSelected()) {
      $('#map-route-badge').textContent = `${origin} → ${destination} · ${data.distanceText} (${data.durationText})`;
    }
    if (Array.isArray(data.geometry) && data.geometry.length >= 2 && leafletMap && leafletRouteLayer && isStillSelected()) {
      leafletRouteLayer.clearLayers();
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      window.L.polyline(data.geometry, {
        color: isLight ? '#9e7c44' : '#dfc08a',
        weight: 4.5,
        opacity: 0.92,
      }).addTo(leafletRouteLayer);
    }
  } catch {
    // Route badge remains intact
  }
}

$('#explore-trips-list').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-trip-select]');
  if (!btn) return;
  state.selectedTripId = btn.dataset.tripSelect;
  renderExploreTrips();
});

$('#ftc-send-btn').addEventListener('click', () => {
  const trip = state.trips.find((t) => t.id === state.selectedTripId);
  if (trip) {
    $('#pickupTown').value = trip.origin;
    $('#destinationTown').value = trip.destination;
  }
  switchView('sender');
  setSenderTab('new');
});

$('#global-search-input').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  syncCorridorFilterChips(state.searchQuery);
  renderExploreTrips();
});

function syncCorridorFilterChips(query) {
  const norm = (query || '').trim().toLowerCase();
  $$('#corridor-filter-chips [data-corridor-filter]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.corridorFilter.toLowerCase() === norm);
  });
}

function applyCorridorFilter(town) {
  state.searchQuery = town;
  const searchInput = $('#global-search-input');
  if (searchInput) searchInput.value = town;
  syncCorridorFilterChips(town);
  renderExploreTrips();
}

$$('#corridor-filter-chips [data-corridor-filter]').forEach((btn) => {
  btn.addEventListener('click', () => applyCorridorFilter(btn.dataset.corridorFilter));
});

$$('.map-pin[data-town-filter]').forEach((pin) => {
  const togglePin = () => {
    const town = pin.dataset.townFilter;
    const next = state.searchQuery.trim().toLowerCase() === town.toLowerCase() ? '' : town;
    applyCorridorFilter(next);
  };
  pin.addEventListener('click', togglePin);
  pin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      togglePin();
    }
  });
});

// Interactive Google Maps-style Zoom & Pan on Schematic SVG
const mapView = { scale: 1, x: 0, y: 0, dragging: false, startX: 0, startY: 0 };

function applyMapTransform() {
  const vp = document.getElementById('map-viewport');
  if (vp) {
    vp.setAttribute('transform', `translate(${mapView.x}, ${mapView.y}) scale(${mapView.scale})`);
  }
}

$('#map-zoom-in')?.addEventListener('click', () => {
  if (mapLibreMap) {
    mapLibreMap.zoomIn({ duration: 350 });
    return;
  }
  if (leafletMap) {
    leafletMap.zoomIn();
    return;
  }
  mapView.scale = Math.min(2.2, Number((mapView.scale + 0.25).toFixed(2)));
  applyMapTransform();
});

$('#map-zoom-out')?.addEventListener('click', () => {
  if (mapLibreMap) {
    mapLibreMap.zoomOut({ duration: 350 });
    return;
  }
  if (leafletMap) {
    leafletMap.zoomOut();
    return;
  }
  mapView.scale = Math.max(0.85, Number((mapView.scale - 0.25).toFixed(2)));
  applyMapTransform();
});

$('#map-reset-view')?.addEventListener('click', () => {
  if (mapLibreMap) {
    setMapProjectionMode('3d', true);
    return;
  }
  if (leafletMap) {
    leafletMap.setView([-19.0154, 29.1549], 6);
    return;
  }
  mapView.scale = 1;
  mapView.x = 0;
  mapView.y = 0;
  applyMapTransform();
});

const svgMap = $('#schematic-map-svg');
svgMap?.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    mapView.scale = Math.max(0.85, Math.min(2.2, Number((mapView.scale + delta).toFixed(2))));
    applyMapTransform();
  },
  { passive: false }
);
svgMap?.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.map-pin')) return;
  mapView.dragging = true;
  mapView.startX = e.clientX - mapView.x;
  mapView.startY = e.clientY - mapView.y;
});
window.addEventListener('pointermove', (e) => {
  if (!mapView.dragging) return;
  mapView.x = Math.max(-220, Math.min(220, e.clientX - mapView.startX));
  mapView.y = Math.max(-160, Math.min(160, e.clientY - mapView.startY));
  applyMapTransform();
});
window.addEventListener('pointerup', () => {
  mapView.dragging = false;
});

// Quick-fill cargo presets
const CARGO_PRESETS = {
  solar: {
    desc: '2 boxed solar charge controllers and mounting brackets for a school lab.',
    cat: 'Electronics & Solar Equipment',
    dims: '45 x 35 x 25 cm',
    weight: '14',
  },
  produce: {
    desc: '3 ventilated wooden crates of fresh tomatoes for market delivery.',
    cat: 'Agricultural Produce',
    dims: '60 x 40 x 30 cm',
    weight: '30',
  },
  docs: {
    desc: 'Sealed waterproof envelope with university transcripts and ID copies.',
    cat: 'Documents & Parcels',
    dims: '35 x 25 x 3 cm',
    weight: '1.5',
  },
};

$$('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = CARGO_PRESETS[btn.dataset.preset];
    if (!p) return;
    $('#description').value = p.desc;
    $('#category').value = p.cat;
    $('#dimensions').value = p.dims;
    $('#weightKg').value = p.weight;
    state.currentAssessment = null;
    state.currentMatches = null;
    if ($('#assessment-card')) $('#assessment-card').hidden = true;
    if ($('#assessment-empty')) $('#assessment-empty').hidden = false;
    if ($('#matches-section')) $('#matches-section').hidden = true;
    if ($('#matches-list')) $('#matches-list').innerHTML = '';
    if ($('#matches-count')) $('#matches-count').textContent = '0';
    if ($('#confirm-assessment-cb')) $('#confirm-assessment-cb').checked = false;
    showToast('Sample cargo details loaded. Click "Assess Cargo & Find Matches" to update.');
  });
});

// Photo upload handling (client-side resize/compress to prevent serverless timeouts)
function compressPhotoFile(file, maxEdge = 768, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result);
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) return resolve(reader.result);
          const scale = Math.min(1, maxEdge / Math.max(w, h));
          const targetW = Math.max(1, Math.round(w * scale));
          const targetH = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(reader.result);
          ctx.drawImage(img, 0, 0, targetW, targetH);
          const compressed = canvas.toDataURL('image/jpeg', quality);
          resolve(compressed && compressed.length < String(reader.result).length ? compressed : reader.result);
        } catch {
          resolve(reader.result);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

$('#cargoPhoto').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    state.photoDataUrl = null;
    $('#photo-preview-wrap').hidden = true;
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('Photo exceeds 5 MB limit. Please choose a smaller image.');
    e.target.value = '';
    return;
  }
  try {
    const dataUrl = await compressPhotoFile(file);
    state.photoDataUrl = dataUrl;
    $('#photo-preview-img').src = dataUrl;
    $('#photo-preview-wrap').hidden = false;
  } catch {
    showToast('Could not read the selected image.');
  }
});

$('#clear-photo-btn').addEventListener('click', () => {
  state.photoDataUrl = null;
  $('#cargoPhoto').value = '';
  $('#photo-preview-wrap').hidden = true;
  if ($('#ai-photo-status')) {
    $('#ai-photo-status').hidden = true;
    $('#ai-photo-status').textContent = '';
  }
});

$('#ai-suggest-photo-btn')?.addEventListener('click', async () => {
  if (!state.photoDataUrl) return;
  const btn = $('#ai-suggest-photo-btn');
  const statusEl = $('#ai-photo-status');
  btn.disabled = true;
  btn.textContent = 'Analyzing...';
  try {
    const res = await apiFetch('/api/assess/image-suggest', {
      method: 'POST',
      body: JSON.stringify({
        photoDataUrl: state.photoDataUrl,
        description: $('#description')?.value.trim() || '',
      }),
    });
    const sug = res.suggestion || {};
    if (sug.suggestedCategory && $('#category')) {
      const hasOpt = Array.from($('#category').options).some((o) => o.value === sug.suggestedCategory);
      if (hasOpt) $('#category').value = sug.suggestedCategory;
    }
    if (sug.suggestedDescription && $('#description') && !$('#description').value.trim()) {
      $('#description').value = sug.suggestedDescription;
    }
    if (statusEl) {
      const warn = (sug.uncertainConcerns || []).join(' ');
      statusEl.textContent = `${res.badge} (Editable suggestion — please review & confirm weight/dimensions manually): ${sug.suggestedPackaging || ''} ${warn}`;
      statusEl.hidden = false;
    }
    showToast('AI package suggestions loaded. Please review and edit before submitting.');
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `AI suggestion unavailable (${err.message}). You can still fill the form manually.`;
      statusEl.hidden = false;
    }
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Suggest Details (AI)';
  }
});

// Sender form submission -> Assess & Match
$('#sender-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  await runAssessmentFlow();
});

$('#test-caimex-fallback-btn')?.addEventListener('click', async () => {
  await runAssessmentFlow(true);
});

async function runAssessmentFlow(simulateFailure = false) {
  const errBox = $('#sender-form-error');
  errBox.hidden = true;

  const pickupTown = $('#pickupTown').value;
  const destinationTown = $('#destinationTown').value;
  const description = $('#description').value.trim();

  if (pickupTown === destinationTown) {
    errBox.textContent = 'Pick up and drop off towns must be different.';
    errBox.hidden = false;
    return;
  }
  if (description.length < 5) {
    errBox.textContent = 'Please describe the item (at least 5 characters).';
    errBox.hidden = false;
    return;
  }

  const handlingNeeds = $$('input[name="handlingNeeds"]:checked').map((el) => el.value);
  const weightRaw = $('#weightKg').value.trim();

  const payload = {
    pickupTown,
    destinationTown,
    pickupArea: $('#pickupArea').value.trim(),
    destinationArea: $('#destinationArea').value.trim(),
    description,
    category: $('#category').value,
    dimensions: $('#dimensions').value.trim(),
    weightKg: weightRaw ? Number(weightRaw) : null,
    deadline: $('#deadline').value,
    handlingNeeds,
    photoDataUrl: state.photoDataUrl,
    simulateFailure,
  };

  const btn = $('#assess-btn');
  btn.disabled = true;
  btn.textContent = 'Assessing cargo...';

  try {
    const res = await apiFetch('/api/assess', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    state.currentInput = payload;
    state.currentAssessment = res;
    state.currentMatches = res.matches || [];
    $('#confirm-assessment-cb').checked = false;

    renderAssessment(res);
    renderMatches(res.matches || []);
    $('#step-ind-1')?.classList.remove('is-active');
    $('#step-ind-2')?.classList.add('is-active');
    $('#step-ind-3')?.classList.add('is-active');
    $('#assessment-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Assess Cargo & Find Matches';
  }
}

function renderAssessment(res) {
  $('#assessment-empty').hidden = true;
  $('#assessment-card').hidden = false;

  const badge = $('#assessment-badge');
  badge.textContent = res.badge;
  badge.className = `badge ${res.source === 'caimex' ? 'badge-ai' : 'badge-demo'}`;

  $('#assessment-notice').textContent = res.notice;

  const setupNote = $('#assessment-setup-note');
  if (res.setupNote) {
    setupNote.textContent = res.setupNote;
    setupNote.hidden = false;
  } else {
    setupNote.hidden = true;
  }

  const a = res.assessment;
  $('#res-category').textContent = a.item_category;
  $('#res-confidence').textContent = a.confidence.toUpperCase();
  $('#res-dimensions').textContent = a.approximate_dimensions_cm || 'Not reliably inferable';
  $('#res-count').textContent = a.visible_item_count !== null ? String(a.visible_item_count) : 'N/A';

  $('#res-vehicles').innerHTML = a.suitable_vehicle_types
    .map((v) => `<span class="badge badge-neutral">${escapeHtml(v)}</span>`)
    .join('');

  $('#res-handling').innerHTML = a.handling_needs.map((h) => `<li>${escapeHtml(h)}</li>`).join('');

  const hazardsWrap = $('#res-hazards-wrap');
  if (a.prohibited_or_uncertain_hazards.length) {
    hazardsWrap.hidden = false;
    $('#res-hazards').innerHTML = a.prohibited_or_uncertain_hazards.map((h) => `<li>${escapeHtml(h)}</li>`).join('');
  } else {
    hazardsWrap.hidden = true;
  }

  $('#res-assumptions').innerHTML = a.assumptions.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
  $('#res-questions').innerHTML = a.clarifying_questions.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
}

function renderMatches(matches) {
  const hideDemo = localStorage.getItem('returnroute-hide-demo') === 'true';
  $('#matches-section').hidden = false;
  $('#matches-count').textContent = `${matches.length} match${matches.length === 1 ? '' : 'es'}`;

  const list = $('#matches-list');
  if (!matches.length) {
    list.innerHTML = `
      <div class="alert alert-warn">
        <p style="margin:0 0 0.5rem;">No open trips currently match ${escapeHtml(state.currentInput.pickupTown)} → ${escapeHtml(state.currentInput.destinationTown)} with sufficient capacity.</p>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-outline" id="adjust-clear-deadline-btn">Clear Deadline &amp; Re-Check</button>
          <button type="button" class="btn btn-sm btn-ghost" data-goto="explore">Browse All Corridors</button>
        </div>
      </div>
    `;
    $('#adjust-clear-deadline-btn')?.addEventListener('click', () => {
      if ($('#deadline')) $('#deadline').value = '';
      runAssessmentFlow();
    });
    return;
  }

  const confirmed = $('#confirm-assessment-cb').checked;

  list.innerHTML = matches
    .map((m) => {
      const dp = m.driverProfile || {};
      const cleanName = hideDemo ? m.trip.operatorName.replace(/\s*\(Demo\)$/i, '') : m.trip.operatorName;
      const verBadge = dp.verificationStatus || (m.trip.isDemo && hideDemo ? 'Registered Operator' : m.trip.operatorBadge);
      const completed = Number(dp.completedDeliveries || 0);
      const stopsLabel = m.trip.stops?.length ? m.trip.stops.join(' → ') : 'Direct route';
      return `
      <div class="match-item">
        <div class="card-top-row">
          <strong>${escapeHtml(cleanName)} · ${escapeHtml(m.trip.origin)} → ${escapeHtml(m.trip.destination)}</strong>
          <span class="badge badge-ai">Match ${m.matchScore}%</span>
        </div>
        <p class="small">
          <strong>${escapeHtml(m.trip.vehicleType)}</strong> (${escapeHtml(m.trip.vehicleLabel)}) ·
          <span class="badge badge-neutral">${escapeHtml(verBadge)}</span>
          ${completed > 0 ? ` · <span>${completed} completed</span>` : ''}
        </p>
        <p class="small">
          <strong>Pickup:</strong> ${escapeHtml(m.trip.departureDate)} (${escapeHtml(m.trip.departureWindow)}) ·
          <strong>Capacity:</strong> ${escapeHtml(m.trip.availableCapacityKg)} kg ·
          <strong>Quote:</strong> $${escapeHtml(m.trip.indicativePriceUsd)} USD${m.trip.isDemo && !hideDemo ? ' (Demo · Indicative)' : ' (Indicative)'}
        </p>
        <ul class="clean-list small">
          ${m.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
        </ul>
        ${
          m.warnings.length
            ? `<div class="alert alert-warn small" style="margin-top:0.5rem;">${m.warnings.map(escapeHtml).join(' ')}</div>`
            : ''
        }
        <div class="driver-detail-box small" id="driver-details-${escapeHtml(m.trip.id)}" hidden>
          <p style="margin:0 0 0.25rem;"><strong>Planned Stops:</strong> ${escapeHtml(stopsLabel)}</p>
          <p style="margin:0;"><strong>Handling &amp; Restrictions:</strong> ${escapeHtml(m.trip.cargoRestrictions || 'Standard dry cargo')}</p>
        </div>
        <div class="btn-row" style="margin-top:0.6rem;">
          <button type="button" class="btn btn-sm btn-outline view-driver-details-btn" data-trip-id="${escapeHtml(m.trip.id)}">View Details</button>
          <button
            type="button"
            class="btn btn-primary btn-sm book-trip-btn"
            data-trip-id="${escapeHtml(m.trip.id)}"
            ${confirmed ? '' : 'disabled title="Confirm the cargo assessment above before booking"'}
          >
            ${confirmed ? 'Request Booking' : 'Confirm Assessment Above to Book'}
          </button>
        </div>
      </div>
    `;
    })
    .join('');
}

$('#confirm-assessment-cb').addEventListener('change', () => {
  if (state.currentMatches) renderMatches(state.currentMatches);
});

$('#matches-list').addEventListener('click', async (e) => {
  const detailsBtn = e.target.closest('.view-driver-details-btn');
  if (detailsBtn) {
    const panel = document.getElementById(`driver-details-${detailsBtn.dataset.tripId}`);
    if (panel) {
      panel.hidden = !panel.hidden;
      detailsBtn.textContent = panel.hidden ? 'View Details' : 'Hide Details';
    }
    return;
  }
  const btn = e.target.closest('.book-trip-btn');
  if (!btn) return;
  if (!$('#confirm-assessment-cb').checked) {
    showToast('Please confirm the cargo assessment first.');
    return;
  }

  if (!state.user) {
    showToast('Please sign in or create an account to submit a delivery request.');
    switchView('auth');
    setAuthTab('login');
    return;
  }

  const tripId = btn.dataset.tripId;
  btn.disabled = true;
  btn.textContent = 'Submitting...';

  try {
    await apiFetch('/api/requests', {
      method: 'POST',
      body: JSON.stringify({
        tripId,
        pickupTown: state.currentInput.pickupTown,
        destinationTown: state.currentInput.destinationTown,
        pickupArea: state.currentInput.pickupArea,
        destinationArea: state.currentInput.destinationArea,
        description: state.currentInput.description,
        category: state.currentAssessment.assessment.item_category,
        weightKg: state.currentInput.weightKg,
        dimensions: state.currentInput.dimensions,
        deadline: state.currentInput.deadline,
        handlingNeeds: state.currentAssessment.assessment.handling_needs,
        hasPhoto: Boolean(state.photoDataUrl),
        photoDataUrl: state.photoDataUrl || null,
        assessmentBadge: state.currentAssessment.badge,
        assessmentSummary: state.currentAssessment.assessment,
        senderConfirmedAssessment: true,
        handoverNote: 'Coordinate at agreed area landmark upon acceptance.',
      }),
    });
    showToast('Delivery request submitted!');
    await Promise.all([loadSenderRequests(), loadOperatorRequests()]);
    setSenderTab('list');
  } catch (err) {
    showToast(err.message);
  } finally {
    const confirmed = Boolean($('#confirm-assessment-cb')?.checked);
    btn.disabled = !confirmed;
    btn.textContent = confirmed ? 'Select & Submit Request' : 'Confirm Assessment Above to Book';
  }
});

async function loadSenderRequests() {
  const list = $('#sender-requests-list');
  if (!state.user) {
    list.innerHTML = '<p class="muted small">Sign in with a Sender account to view your persisted delivery requests.</p>';
    return;
  }
  try {
    const { requests } = await apiFetch('/api/requests');
    state.requests = requests || [];
    renderOverviewAndContext();
    if (!requests.length) {
      list.innerHTML = '<p class="muted small">No delivery requests yet.</p>';
      return;
    }
    list.innerHTML = requests
      .map(
        (r) => `
      <div class="request-item">
        <div class="card-top-row">
          <strong>${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)} · <span class="muted">${escapeHtml(r.publicRef || r.id)}</span></strong>
          <span class="badge badge-neutral">${escapeHtml(r.status.replace('_', ' ').toUpperCase())}</span>
        </div>
        <p class="small">${escapeHtml(r.description)}</p>
        <p class="small muted">Assessment: ${escapeHtml(r.assessmentBadge)}${r.indicativeEstimateUsd !== null ? ` · Est. $${escapeHtml(r.indicativeEstimateUsd)} USD` : ''}</p>
        <div class="request-actions" style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.4rem;">
          ${
            r.status === 'in_transit'
              ? `<button type="button" class="btn btn-sm btn-primary sender-deliver-btn" data-id="${escapeHtml(r.id)}">Confirm Delivery Received</button>`
              : ''
          }
          ${
            ['requested', 'accepted'].includes(r.status)
              ? `<button type="button" class="btn btn-sm btn-outline sender-cancel-btn" data-id="${escapeHtml(r.id)}">Cancel Request</button>`
              : ''
          }
        </div>
      </div>
    `
      )
      .join('');
  } catch (err) {
    showToast(err.message);
  }
}

$('#sender-requests-list').addEventListener('click', async (e) => {
  const cancelBtn = e.target.closest('.sender-cancel-btn');
  const deliverBtn = e.target.closest('.sender-deliver-btn');
  const btn = cancelBtn || deliverBtn;
  if (!btn) return;
  const nextStatus = deliverBtn ? 'delivered' : 'cancelled';
  try {
    await apiFetch(`/api/requests/${btn.dataset.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    showToast(deliverBtn ? 'Delivery confirmed! Thank you.' : 'Request cancelled.');
    await Promise.all([loadSenderRequests(), loadOperatorRequests(), loadTrips()]);
  } catch (err) {
    showToast(err.message);
  }
});

// Operator: List Trip
$('#operator-trip-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#operator-form-error');
  errBox.hidden = true;

  if (!state.user || state.user.role !== 'operator') {
    showToast('Please sign in with an Operator account to publish a trip.');
    switchView('auth');
    setAuthTab('register');
    return;
  }

  const payload = {
    operatorName: $('#opName').value.trim(),
    origin: $('#opOrigin').value,
    destination: $('#opDestination').value,
    departureDate: $('#opDate').value,
    departureWindow: $('#opWindow').value.trim(),
    vehicleType: $('#opVehicleType').value,
    vehicleLabel: $('#opVehicleLabel').value.trim(),
    availableCapacityKg: Number($('#opCapacity').value),
    indicativePriceUsd: Number($('#opPrice').value),
    cargoRestrictions: $('#opRestrictions').value.trim(),
  };

  if (payload.origin === payload.destination) {
    errBox.textContent = 'Origin and destination must be different towns.';
    errBox.hidden = false;
    return;
  }

  try {
    await apiFetch('/api/trips', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    showToast('Trip published!');
    e.target.reset();
    if ($('#opOrigin')) $('#opOrigin').value = 'Harare';
    if ($('#opDestination')) $('#opDestination').value = 'Bulawayo';
    if ($('#opVehicleType')) $('#opVehicleType').value = 'Pickup Bakkie (Covered)';
    if ($('#opName') && state.user?.name) $('#opName').value = state.user.name;
    await loadTrips();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

async function loadOperatorRequests() {
  const list = $('#operator-requests-list');
  if (!state.user || state.user.role !== 'operator') {
    if ($('#op-kpi-trips')) {
      $('#op-kpi-trips').textContent = String(state.trips.filter((t) => t.status === 'open').length);
      $('#op-kpi-pending').textContent = '0';
      $('#op-kpi-transit').textContent = '0';
      $('#op-kpi-delivered').textContent = '0';
    }
    list.innerHTML = '<p class="muted small">Sign in with an Operator account to view and manage requests for your trips.</p>';
    return;
  }
  try {
    const { requests } = await apiFetch('/api/requests');
    state.requests = requests || [];
    renderOverviewAndContext();

    // Update Operator KPI wells
    if ($('#op-kpi-trips')) {
      $('#op-kpi-trips').textContent = String(state.trips.filter((t) => t.status === 'open').length);
      $('#op-kpi-pending').textContent = String(requests.filter((r) => r.status === 'requested').length);
      $('#op-kpi-transit').textContent = String(requests.filter((r) => r.status === 'in_transit').length);
      $('#op-kpi-delivered').textContent = String(requests.filter((r) => r.status === 'delivered').length);
    }

    if (!requests.length) {
      list.innerHTML = '<p class="muted small">No incoming requests yet.</p>';
      return;
    }

    list.innerHTML = requests
      .map((r) => {
        const actions = [];
        if (r.status === 'requested') {
          actions.push(`<button type="button" class="btn btn-sm btn-primary op-status-btn" data-id="${escapeHtml(r.id)}" data-next="accepted">Accept</button>`);
          actions.push(`<button type="button" class="btn btn-sm btn-outline op-status-btn" data-id="${escapeHtml(r.id)}" data-next="cancelled">Decline</button>`);
        } else if (r.status === 'accepted') {
          actions.push(`<button type="button" class="btn btn-sm btn-secondary op-status-btn" data-id="${escapeHtml(r.id)}" data-next="in_transit">Mark In Transit</button>`);
        } else if (r.status === 'in_transit') {
          actions.push(`<button type="button" class="btn btn-sm btn-primary op-status-btn" data-id="${escapeHtml(r.id)}" data-next="delivered">Mark Delivered</button>`);
        }

        return `
          <div class="request-item">
            <div class="card-top-row">
              <strong>${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)}</strong>
              <span class="badge badge-neutral">${escapeHtml(r.status.replace('_', ' ').toUpperCase())}</span>
            </div>
            <p class="small"><strong>Areas:</strong> ${escapeHtml(r.pickupArea)} → ${escapeHtml(r.destinationArea)}</p>
            <p class="small">${escapeHtml(r.description)}</p>
            <p class="small muted"><strong>Handover:</strong> ${escapeHtml(r.handoverNote)}</p>
            <div style="display:flex; gap:0.5rem; margin-top:0.5rem;">
              ${actions.join('')}
            </div>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    showToast(err.message);
  }
}

$('#operator-requests-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('.op-status-btn');
  if (!btn) return;
  try {
    await apiFetch(`/api/requests/${btn.dataset.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: btn.dataset.next }),
    });
    showToast(`Request updated to "${btn.dataset.next.replace('_', ' ')}".`);
    await Promise.all([loadOperatorRequests(), loadSenderRequests()]);
  } catch (err) {
    showToast(err.message);
  }
});

// Safety concern report
$('#concern-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const successBox = $('#concern-success');
  if (successBox) successBox.hidden = true;
  const details = $('#concernDetails').value.trim();
  if (details.length < 5) {
    showToast('Please enter at least 5 characters describing the concern.');
    $('#concernDetails').focus();
    return;
  }
  try {
    const { report } = await apiFetch('/api/concerns', {
      method: 'POST',
      body: JSON.stringify({
        targetType: $('#concernTarget').value,
        targetId: $('#concernTargetId')?.value.trim() || '',
        reason: $('#concernReason').value,
        details,
      }),
    });
    if (successBox) {
      successBox.textContent = `Report ${report.id} logged privately for safety review. Concern reports are never exposed publicly.`;
      successBox.hidden = false;
    }
    showToast('Concern logged for review. Thank you for helping keep ReturnRoute safe.');
    e.target.reset();
  } catch (err) {
    showToast(err.message);
  }
});

async function loadPromptTransparency() {
  try {
    const info = await apiFetch('/api/ai/prompt-info');
    const statusEl = $('#prompt-provider-status');
    const preEl = $('#caimex-system-prompt-preview');
    if (statusEl) {
      statusEl.textContent = info.provider.configured
        ? `CAIMEX Live (${info.provider.model})`
        : 'Demo Mode (CAIMEX Unconfigured)';
      statusEl.className = `badge ${info.provider.configured ? 'badge-ai' : 'badge-demo'}`;
    }
    if (preEl) {
      preEl.textContent = info.systemPrompt;
    }
  } catch {
    const statusEl = $('#prompt-provider-status');
    const preEl = $('#caimex-system-prompt-preview');
    if (statusEl) {
      statusEl.textContent = 'Unavailable';
      statusEl.className = 'badge badge-demo';
    }
    if (preEl) {
      preEl.textContent = 'Unable to load prompt details right now.';
    }
  }
}

$('#demo-reset-btn')?.addEventListener('click', async () => {
  try {
    await apiFetch('/api/demo/reset', { method: 'POST', body: JSON.stringify({}) });
    await Promise.all([loadTrips(), loadSenderRequests(), loadOperatorRequests()]);
    showToast('Demo data reset to clean initial state.');
  } catch (err) {
    showToast(err.message);
  }
});

async function signInWithDemoCredentials(email, password) {
  const errBox = $('#login-error');
  if (errBox) errBox.hidden = true;
  const data = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  state.token = data.token;
  state.user = data.user;
  localStorage.setItem('returnroute-token', data.token);
  updateAuthUI();
  await Promise.all([loadSenderRequests(), loadOperatorRequests()]);
  showToast(`Signed in as ${data.user.name}`);
  switchView(data.user.role === 'operator' ? 'operator' : 'sender');
}

$('#demo-login-sender')?.addEventListener('click', () =>
  signInWithDemoCredentials('demo-sender@returnroute.demo', 'demo1234').catch((err) => showToast(err.message))
);
$('#demo-login-operator')?.addEventListener('click', () =>
  signInWithDemoCredentials('demo-operator@returnroute.demo', 'demo1234').catch((err) => showToast(err.message))
);

const SUN_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>';
const MOON_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('returnroute-theme', next);
  const btn = $('#theme-toggle-btn');
  if (btn) {
    btn.innerHTML = next === 'light'
      ? `${MOON_ICON_SVG}<span>${escapeHtml(t('theme_dark', 'Dark'))}</span>`
      : `${SUN_ICON_SVG}<span>${escapeHtml(t('theme_light', 'Light'))}</span>`;
    btn.setAttribute('aria-pressed', String(next === 'light'));
  }
  if (mapLibreMap) {
    try {
      const isLight = next === 'light';
      mapLibreMap.setStyle(buildMapLibreStyle(isLight));
      mapLibreMap.once('style.load', () => {
        addMapLibreCustomLayers(isLight);
        const selected = state.trips.find((t) => t.id === state.selectedTripId);
        if (selected) updateLeafletTripRoute(selected);
      });
    } catch {
      // Ignore if style update deferred
    }
  }
  const selected = state.trips.find((t) => t.id === state.selectedTripId);
  if (selected && typeof updateLeafletTripRoute === 'function') {
    updateLeafletTripRoute(selected);
  }
}

$('#theme-toggle-btn')?.addEventListener('click', () => {
  const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  applyTheme(current === 'light' ? 'dark' : 'light');
});

function applyDemoAuthVisibility(hidden) {
  const demoPill = $('#demo-mode-pill');
  const resetBtn = $('#demo-reset-btn');
  const masterBtn = $('#master-demo-toggle-btn');
  const aiPill = $('#ai-mode-pill');
  const seedEnabled = state.health ? Boolean(state.health.seedDemo) : true;

  localStorage.setItem('returnroute-hide-demo', String(hidden));
  document.body.classList.toggle('hide-demo-info', hidden);

  if (demoPill) demoPill.hidden = hidden || !seedEnabled;
  if (resetBtn) resetBtn.hidden = hidden || !seedEnabled;

  if (aiPill && state.health && state.health.aiMode !== 'caimex') {
    aiPill.textContent = hidden ? 'Cargo AI Ready' : 'Demo Mode (CAIMEX Unconfigured)';
    aiPill.className = hidden ? 'pill pill-ai' : 'pill pill-demo';
  }

  if (masterBtn) {
    masterBtn.textContent = hidden ? 'Show All Demo Information' : 'Hide All Demo Information';
    masterBtn.setAttribute('aria-pressed', String(hidden));
  }
}

$('#master-demo-toggle-btn')?.addEventListener('click', () => {
  const currentlyHidden = localStorage.getItem('returnroute-hide-demo') === 'true';
  applyDemoAuthVisibility(!currentlyHidden);
  renderExploreTrips();
  if (state.currentMatches?.length) renderMatches(state.currentMatches);
  showToast(!currentlyHidden ? 'All demo indicators hidden.' : 'Demo indicators restored.');
});

function syncPresentModeUI(enabled) {
  state.presentMode = Boolean(enabled);
  const btn = $('#present-mode-toggle-btn');
  const statusEl = $('#present-mode-status');
  if (btn) {
    btn.textContent = state.presentMode ? 'Present: ON' : 'Present: OFF';
    btn.className = state.presentMode ? 'btn btn-primary' : 'btn btn-outline';
    btn.setAttribute('aria-pressed', String(state.presentMode));
  }
  if (statusEl) {
    statusEl.textContent = state.presentMode
      ? 'Present ON: Live CAIMEX AI, Open-Meteo Weather, Geocoding, and Road Routing APIs are active.'
      : 'Present OFF: Live CAIMEX AI, Weather, Geocoding, and Road Routing APIs are paused.';
  }
}

function syncMadnessModeUI(enabled) {
  state.madnessMode = Boolean(enabled);
  const btn = $('#madness-mode-toggle-btn');
  const statusEl = $('#madness-mode-status');
  if (btn) {
    btn.textContent = state.madnessMode ? 'Madness: ON' : 'Madness: OFF';
    btn.className = state.madnessMode ? 'btn btn-primary' : 'btn btn-outline';
    btn.setAttribute('aria-pressed', String(state.madnessMode));
  }
  if (statusEl) {
    statusEl.textContent = state.madnessMode
      ? 'Madness ON: All rate limits are turned OFF.'
      : 'Default OFF: CAIMEX AI is limited to 3 requests/min. Turn ON to disable rate limits.';
  }
}

$('#madness-mode-toggle-btn')?.addEventListener('click', async () => {
  const next = !state.madnessMode;
  try {
    const res = await apiFetch('/api/presenter/madness', {
      method: 'POST',
      body: JSON.stringify({ enabled: next, code: '4545' }),
    });
    syncMadnessModeUI(Boolean(res.madnessMode));
    showToast(res.madnessMode ? 'Madness ON — rate limits turned OFF.' : 'Madness OFF — CAIMEX 3-request limit active.');
  } catch (err) {
    showToast(err.message || 'Unable to update Madness mode.', true);
  }
});

$('#present-mode-toggle-btn')?.addEventListener('click', async () => {
  const next = !state.presentMode;
  try {
    const res = await apiFetch('/api/presenter/present', {
      method: 'POST',
      body: JSON.stringify({ enabled: next, code: '4545' }),
    });
    syncPresentModeUI(Boolean(res.presentMode));
    const selected = (state.trips || []).find((t) => t.id === state.selectedTripId);
    if (selected) {
      updateLeafletTripRoute(selected);
      loadRouteWeatherPreview(selected.origin, selected.destination, selected.departureDate);
    }
    showToast(res.presentMode ? 'Present mode ON — live external APIs enabled.' : 'Present mode OFF — external APIs paused.');
  } catch (err) {
    showToast(err.message || 'Unable to update Present mode.', true);
  }
});

$('#presenter-reset-btn')?.addEventListener('click', () => $('#demo-reset-btn')?.click());

// Secret 4545 Presenter Trigger (requires 3 consecutive taps or clicks)
let brandTapCount = 0;
let brandTapTimer = null;
function openSecretCodeModal() {
  const modal = $('#secret-code-modal');
  const input = $('#secret-code-input');
  const err = $('#secret-code-error');
  if (!modal) return;
  if (err) err.hidden = true;
  if (input) input.value = '';
  modal.hidden = false;
  setTimeout(() => input?.focus(), 40);
}

$('#brand-secret-trigger')?.addEventListener('click', () => {
  brandTapCount += 1;
  clearTimeout(brandTapTimer);
  if (brandTapCount >= 3) {
    brandTapCount = 0;
    openSecretCodeModal();
    return;
  }
  brandTapTimer = setTimeout(() => {
    brandTapCount = 0;
  }, 750);
});

$('#secret-code-cancel')?.addEventListener('click', () => {
  const modal = $('#secret-code-modal');
  if (modal) modal.hidden = true;
});

$('#secret-code-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = ($('#secret-code-input')?.value || '').trim();
  const err = $('#secret-code-error');
  if (code === '4545') {
    $('#secret-code-modal').hidden = true;
    sessionStorage.setItem('returnroute-presenter-unlocked', 'true');
    switchView('presenter');
    showToast('Presenter controls unlocked.');
  } else if (err) {
    err.textContent = 'Invalid access code.';
    err.hidden = false;
  }
});

// Auth Forms & Listeners
$$('[data-auth-tab]').forEach((btn) =>
  btn.addEventListener('click', () => setAuthTab(btn.dataset.authTab))
);

$('#login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#login-error');
  errBox.hidden = true;
  try {
    const data = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: $('#loginEmail').value.trim(),
        password: $('#loginPassword').value,
      }),
    });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem('returnroute-token', data.token);
    updateAuthUI();
    showToast(`Welcome back, ${data.user.name}!`);
    switchView(data.user.role === 'operator' ? 'operator' : 'explore');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

$('#register-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#register-error');
  errBox.hidden = true;
  try {
    const data = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#regName').value.trim(),
        email: $('#regEmail').value.trim(),
        password: $('#regPassword').value,
        role: $('#regRole').value,
      }),
    });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem('returnroute-token', data.token);
    updateAuthUI();
    showToast(`Account created for ${data.user.name}!`);
    switchView(data.user.role === 'operator' ? 'operator' : 'sender');
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
  }
});

$('#logout-btn')?.addEventListener('click', () => {
  state.token = null;
  state.user = null;
  localStorage.removeItem('returnroute-token');
  updateAuthUI();
  showToast('Signed out.');
});

// Navigation listeners
$$('[data-view]').forEach((btn) =>
  btn.addEventListener('click', () => switchView(btn.dataset.view))
);
$$('[data-goto]').forEach((btn) =>
  btn.addEventListener('click', () => switchView(btn.dataset.goto))
);
$$('[data-sender-tab]').forEach((btn) =>
  btn.addEventListener('click', () => setSenderTab(btn.dataset.senderTab))
);
$('#refresh-sender-requests').addEventListener('click', loadSenderRequests);
$('#refresh-op-requests').addEventListener('click', loadOperatorRequests);
$('#refresh-notifs-btn')?.addEventListener('click', loadNotificationsView);
$('#refresh-messages-btn')?.addEventListener('click', loadMessagesWorkspace);

let activeChatRequestId = null;

function openBookingChat(requestId) {
  activeChatRequestId = requestId;
  switchView('messages');
}

async function loadMessagesWorkspace() {
  const listEl = $('#msg-convo-list');
  const threadEl = $('#msg-thread-list');
  const sendForm = $('#msg-send-form');
  const offerForm = $('#msg-offer-form');
  if (!listEl || !threadEl) return;

  if (!state.user) {
    listEl.innerHTML = '<p class="muted small">Sign in to view booking conversations.</p>';
    threadEl.innerHTML = '<p class="muted small">Choose a booking on the left to view messages and offers.</p>';
    if (sendForm) sendForm.hidden = true;
    if (offerForm) offerForm.hidden = true;
    return;
  }

  try {
    const { requests } = await apiFetch('/api/requests');
    state.requests = requests || [];
    if (!state.requests.length) {
      listEl.innerHTML = '<p class="muted small">No active bookings yet.</p>';
      threadEl.innerHTML = '<p class="muted small">Conversations appear once you have a booking.</p>';
      if (sendForm) sendForm.hidden = true;
      if (offerForm) offerForm.hidden = true;
      return;
    }

    if (!activeChatRequestId || !state.requests.some((r) => r.id === activeChatRequestId)) {
      activeChatRequestId = state.requests[0].id;
    }

    listEl.innerHTML = state.requests
      .map(
        (r) => `
        <button type="button" class="roster-item ${r.id === activeChatRequestId ? 'is-selected' : ''}" data-chat-req="${escapeHtml(r.id)}">
          <span class="roster-meta">
            <span class="roster-route">${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)}</span>
            <span class="roster-sub">${escapeHtml(r.publicRef || r.id)} · ${escapeHtml(r.status.replace('_', ' '))}</span>
          </span>
        </button>`
      )
      .join('');

    await loadBookingThread(activeChatRequestId);
  } catch (err) {
    listEl.innerHTML = `<p class="muted small">Unable to load conversations: ${escapeHtml(err.message)}</p>`;
  }
}

async function loadBookingThread(requestId) {
  const threadEl = $('#msg-thread-list');
  const titleEl = $('#msg-thread-title');
  const statusEl = $('#msg-thread-status');
  const sendForm = $('#msg-send-form');
  const offerForm = $('#msg-offer-form');
  if (!threadEl) return;

  try {
    const { booking, messages } = await apiFetch(`/api/requests/${encodeURIComponent(requestId)}/messages`);
    if (titleEl) {
      const priceText = booking.agreedPriceUsd !== null && booking.agreedPriceUsd !== undefined
        ? `Locked $${booking.agreedPriceUsd} USD`
        : (booking.indicativeEstimateUsd !== null ? `Est. $${booking.indicativeEstimateUsd} USD` : '');
      titleEl.textContent = `${booking.publicRef || booking.id} · ${booking.pickupTown} → ${booking.destinationTown}${priceText ? ` (${priceText})` : ''}`;
    }
    if (statusEl) statusEl.textContent = booking.status.replace('_', ' ').toUpperCase();

    threadEl.innerHTML = (messages || []).length
      ? messages
          .map((m) => {
            if (m.messageType === 'system') {
              return `<div class="msg-bubble is-system">${escapeHtml(m.body)}</div>`;
            }
            if (m.messageType === 'offer') {
              const canRespond = state.user?.role === 'sender' && m.offerStatus === 'pending';
              return `
                <div class="msg-bubble is-offer">
                  <div class="card-top-row">
                    <strong>Counter-Offer: $${escapeHtml(m.offerAmountUsd)} USD</strong>
                    <span class="badge badge-neutral">${escapeHtml((m.offerStatus || 'pending').toUpperCase())}</span>
                  </div>
                  <p class="small">${escapeHtml(m.body)}${m.offerTerms ? ` — ${escapeHtml(m.offerTerms)}` : ''}</p>
                  ${
                    canRespond
                      ? `<div class="btn-row mt-sm">
                          <button type="button" class="btn btn-sm btn-primary offer-respond-btn" data-req="${escapeHtml(booking.id)}" data-offer="${escapeHtml(m.id)}" data-action="accept">Accept Offer</button>
                          <button type="button" class="btn btn-sm btn-outline offer-respond-btn" data-req="${escapeHtml(booking.id)}" data-offer="${escapeHtml(m.id)}" data-action="reject">Decline</button>
                        </div>`
                      : ''
                  }
                </div>`;
            }
            return `
              <div class="msg-bubble">
                <span class="small muted">${escapeHtml(m.senderRole === 'operator' ? 'Driver' : 'Sender')}</span>
                <p class="small" style="margin:0.2rem 0 0;">${escapeHtml(m.body)}</p>
              </div>`;
          })
          .join('')
      : '<p class="muted small">No messages yet. Start coordinating pickup/handover below.</p>';

    const isClosed = ['delivered', 'cancelled'].includes(booking.status);
    if (sendForm) sendForm.hidden = isClosed;
    if (offerForm) {
      const priceLocked = booking.agreedPriceUsd !== null && booking.agreedPriceUsd !== undefined;
      offerForm.hidden = isClosed || state.user?.role !== 'operator' || priceLocked;
    }
  } catch (err) {
    threadEl.innerHTML = `<p class="muted small">Unable to load thread: ${escapeHtml(err.message)}</p>`;
  }
}

$('#msg-convo-list')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-chat-req]');
  if (!btn) return;
  activeChatRequestId = btn.dataset.chatReq;
  loadMessagesWorkspace();
});

$('#msg-thread-list')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('.offer-respond-btn');
  if (!btn) return;
  try {
    await apiFetch(`/api/requests/${encodeURIComponent(btn.dataset.req)}/offers/${encodeURIComponent(btn.dataset.offer)}`, {
      method: 'PATCH',
      body: JSON.stringify({ action: btn.dataset.action }),
    });
    showToast(btn.dataset.action === 'accept' ? 'Offer accepted and price locked!' : 'Offer declined.');
    await loadBookingThread(btn.dataset.req);
  } catch (err) {
    showToast(err.message);
  }
});

$('#msg-send-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeChatRequestId) return;
  const input = $('#msg-body-input');
  const body = input?.value.trim() || '';
  if (!body) return;
  try {
    await apiFetch(`/api/requests/${encodeURIComponent(activeChatRequestId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messageType: 'text', body }),
    });
    if (input) input.value = '';
    await loadBookingThread(activeChatRequestId);
  } catch (err) {
    showToast(err.message);
  }
});

$('#msg-offer-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeChatRequestId) return;
  const amount = Number($('#msg-offer-amount')?.value || 0);
  const terms = $('#msg-offer-terms')?.value.trim() || '';
  if (!amount || amount <= 0) {
    showToast('Please enter a valid counter-offer amount.');
    return;
  }
  try {
    await apiFetch(`/api/requests/${encodeURIComponent(activeChatRequestId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        messageType: 'offer',
        body: `Proposed updated quote of $${amount} USD`,
        offerAmountUsd: amount,
        offerTerms: terms,
      }),
    });
    e.target.reset();
    showToast('Counter-offer sent to sender.');
    await loadBookingThread(activeChatRequestId);
  } catch (err) {
    showToast(err.message);
  }
});

async function loadDeliveriesAndContext() {
  const list = $('#deliveries-list');
  if (!list) return;
  if (!state.user) {
    list.innerHTML = '<p class="muted small">Sign in to view your persisted delivery requests.</p>';
    renderOverviewAndContext();
    return;
  }
  try {
    const { requests } = await apiFetch('/api/requests');
    state.requests = requests || [];
    renderOverviewAndContext();
    state.requests = requests || [];
    if (!state.requests.length) {
      list.innerHTML = '<p class="muted small">No deliveries yet. Use Find a Driver to send a package or Operator Trips to publish a route.</p>';
    } else {
      list.innerHTML = state.requests
        .map(
          (r) => `
          <div class="request-item">
            <div class="card-top-row">
              <strong>${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)} · <span class="muted">${escapeHtml(r.publicRef || r.id)}</span></strong>
              <span class="badge badge-neutral">${escapeHtml(r.status.replace('_', ' ').toUpperCase())}</span>
            </div>
            <p class="small">${escapeHtml(r.description)}</p>
          </div>`
        )
        .join('');
    }
    renderOverviewAndContext();
  } catch (err) {
    list.innerHTML = `<p class="muted small">Unable to load deliveries: ${escapeHtml(err.message)}</p>`;
  }
}

async function loadNotificationsView() {
  const list = $('#notifications-list');
  const ctxList = $('#ctx-notifications-list');
  if (!state.user) {
    if (list) list.innerHTML = '<p class="muted small">Sign in to view your delivery notifications.</p>';
    if (ctxList) ctxList.textContent = 'Sign in to view live alerts.';
    return;
  }
  try {
    const data = await apiFetch('/api/notifications');
    const items = data.notifications || [];
    if (list) {
      list.innerHTML = items.length
        ? items
            .map(
              (n) => `
              <div class="request-item">
                <div class="card-top-row">
                  <strong>${escapeHtml(n.route)}</strong>
                  <span class="badge badge-neutral">${escapeHtml(n.status.replace('_', ' ').toUpperCase())}</span>
                </div>
                <p class="small">${escapeHtml(n.message)}</p>
              </div>`
            )
            .join('')
        : '<p class="muted small">No delivery notifications yet.</p>';
    }
    if (ctxList) {
      ctxList.innerHTML = items.length
        ? items
            .slice(0, 3)
            .map((n) => `<p class="small" style="margin:0.25rem 0;">• ${escapeHtml(n.message)}</p>`)
            .join('')
        : 'No recent alerts.';
    }
  } catch (err) {
    if (list) list.innerHTML = `<p class="muted small">Unable to load notifications: ${escapeHtml(err.message)}</p>`;
  }
}

function renderOverviewAndContext() {
  const openTrips = (state.trips || []).filter((t) => t.status === 'open');
  const reqs = state.requests || [];
  const activeReqs = reqs.filter((r) => ['requested', 'accepted', 'in_transit'].includes(r.status));
  const completedReqs = reqs.filter((r) => r.status === 'delivered');

  if ($('#overview-heading')) {
    $('#overview-heading').textContent = state.user
      ? `${t('welcome_back', 'Welcome back')}, ${state.user.name}`
      : t('welcome_guest', 'Welcome to ReturnRoute');
  }
  if ($('#ov-account-status')) {
    $('#ov-account-status').textContent = state.user
      ? `Signed in as ${state.user.role === 'operator' ? 'Transport Operator' : 'Sender'} (${state.user.email}).`
      : 'Zimbabwe spare-capacity logistics — sign in or inspect open corridors below.';
  }
  if ($('#ov-open-trips')) $('#ov-open-trips').textContent = String(openTrips.length);
  if ($('#ov-active-deliveries')) $('#ov-active-deliveries').textContent = String(activeReqs.length);
  if ($('#ov-completed-deliveries')) $('#ov-completed-deliveries').textContent = String(completedReqs.length);

  // Featured Corridor Ring Cards (ref2.webp top row)
  const featuredBox = $('#ov-featured-trips');
  if (featuredBox) {
    const featured = openTrips.slice(0, 2);
    if (!featured.length) {
      featuredBox.innerHTML = `
        <div class="card neu-tile ov-trip-tile">
          <span class="ov-tile-kicker">Open Corridors</span>
          <strong class="ov-tile-route">No active trips listed</strong>
          <p class="small muted">Transport operators can list a return leg to appear here.</p>
        </div>`;
    } else {
      featuredBox.innerHTML = featured
        .map((t, idx) => {
          const cap = Math.max(1, Number(t.capacityKg || t.availableCapacityKg || 100));
          const avail = Math.max(0, Number(t.availableCapacityKg || 0));
          const pct = Math.min(100, Math.round((avail / cap) * 100));
          const dashOffset = Math.round(157 - (157 * pct) / 100);
          return `
            <button type="button" class="card neu-tile ov-trip-tile" data-ov-trip-id="${escapeHtml(t.id)}">
              <div class="ov-tile-head">
                <span class="ov-tile-kicker">${escapeHtml(t.vehicleType || 'Corridor')}</span>
                <span class="badge badge-neutral">${pct}% open</span>
              </div>
              <strong class="ov-tile-route">${escapeHtml(t.origin)} → ${escapeHtml(t.destination)}</strong>
              <div class="ov-ring-wrap">
                <svg class="ov-ring-svg" viewBox="0 0 64 64" aria-hidden="true">
                  <circle class="ov-ring-track" cx="32" cy="32" r="25" />
                  <circle class="ov-ring-fill ${idx === 1 ? 'ov-ring-emerald' : ''}" cx="32" cy="32" r="25" stroke-dasharray="157" stroke-dashoffset="${dashOffset}" />
                </svg>
                <span class="ov-ring-label">${avail} kg</span>
              </div>
              <span class="small muted">${escapeHtml(t.operatorName || 'Verified Driver')} · ${escapeHtml(t.departureDate || 'Scheduled')}</span>
            </button>`;
        })
        .join('');
      featuredBox.querySelectorAll('[data-ov-trip-id]').forEach((card) => {
        card.addEventListener('click', () => {
          state.selectedTripId = card.dataset.ovTripId;
          switchView('explore');
        });
      });
    }
  }

  // Recent Deliveries / Open Corridors Horizontal Row List (ref2.webp + REF2.jpg)
  const recentBox = $('#ov-recent-deliveries');
  if (recentBox) {
    const activeFilter = state.ovFilter === 'complete' ? 'complete' : 'ongoing';
    const filteredReqs = activeFilter === 'complete' ? completedReqs : activeReqs;
    if (!state.user) {
      // Show live open corridor rows for guests so the dashboard feels alive and useful
      const guestTrips = activeFilter === 'complete' ? [] : openTrips.slice(0, 3);
      recentBox.innerHTML = guestTrips.length
        ? guestTrips
            .map(
              (t) => `
              <div class="ov-row-bar" data-ov-row-trip="${escapeHtml(t.id)}">
                <span class="ov-status-dot is-gold" aria-hidden="true"></span>
                <strong class="ov-row-route">${escapeHtml(t.origin)} → ${escapeHtml(t.destination)}</strong>
                <span class="ov-row-meta small muted">${escapeHtml(t.operatorName || 'Driver')}</span>
                <span class="ov-row-meta small muted">${escapeHtml(t.departureDate || 'Open')}</span>
                <span class="ov-row-meta small">${Number(t.availableCapacityKg || 0)} kg</span>
                <span class="badge badge-neutral">OPEN</span>
              </div>`
            )
            .join('')
        : '<div class="ov-row-bar"><span class="ov-status-dot" aria-hidden="true"></span><span class="muted small">Sign in to view your active and completed deliveries.</span></div>';
    } else if (!filteredReqs.length) {
      recentBox.innerHTML = `<div class="ov-row-bar"><span class="ov-status-dot" aria-hidden="true"></span><span class="muted small">${
        activeFilter === 'complete' ? 'No completed deliveries yet.' : 'No ongoing deliveries. Click "+ Send Package" to book a corridor.'
      }</span></div>`;
    } else {
      recentBox.innerHTML = filteredReqs
        .slice(0, 4)
        .map(
          (r) => `
          <div class="ov-row-bar">
            <span class="ov-status-dot ${r.status === 'delivered' ? 'is-emerald' : 'is-gold'}" aria-hidden="true"></span>
            <strong class="ov-row-route">${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)}</strong>
            <span class="ov-row-meta small muted">${escapeHtml(r.publicRef || r.id)}</span>
            <span class="ov-row-meta small muted">${escapeHtml(r.description || 'Parcel')}</span>
            <span class="badge badge-neutral">${escapeHtml(r.status.replace('_', ' ').toUpperCase())}</span>
          </div>`
        )
        .join('');
    }
  }

  // Corridor Capacity Pill Bars (ref.avif)
  const barsBox = $('#ov-capacity-bars');
  if (barsBox) {
    const barTrips = openTrips.slice(0, 5);
    if (barTrips.length) {
      const maxCap = Math.max(100, ...barTrips.map((t) => Number(t.availableCapacityKg || 0)));
      barsBox.innerHTML = barTrips
        .map((t, idx) => {
          const avail = Math.max(0, Number(t.availableCapacityKg || 0));
          const h = Math.max(18, Math.round((avail / maxCap) * 100));
          const code = (t.destination || 'ZIM').slice(0, 3).toUpperCase();
          return `
            <div class="ov-pill-bar-col" title="${escapeHtml(t.origin)} → ${escapeHtml(t.destination)}: ${avail} kg">
              <div class="ov-pill-track"><div class="ov-pill-fill ${idx % 2 === 1 ? 'is-teal' : ''}" style="height:${h}%"></div></div>
              <span class="ov-pill-town">${escapeHtml(code)}</span>
            </div>`;
        })
        .join('');
    }
  }

  // Activity Mix Donut Arcs
  const totalMix = Math.max(1, activeReqs.length + completedReqs.length);
  const activeArc = $('#ov-mix-active-arc');
  const doneArc = $('#ov-mix-done-arc');
  if (activeArc && doneArc) {
    const c = 188.5;
    const activeLen = (activeReqs.length / totalMix) * c;
    const doneLen = (completedReqs.length / totalMix) * c;
    activeArc.setAttribute('stroke-dashoffset', String(Math.round(c - activeLen)));
    doneArc.setAttribute('stroke-dashoffset', String(Math.round(c - doneLen)));
  }

  const selectedTrip = (state.trips || []).find((t) => t.id === state.selectedTripId) || openTrips[0];
  if ($('#ov-route-pickup')) {
    $('#ov-route-pickup').textContent = selectedTrip ? selectedTrip.origin : 'Harare';
  }
  if ($('#ov-route-dropoff')) {
    $('#ov-route-dropoff').textContent = selectedTrip ? selectedTrip.destination : 'Bulawayo';
  }
  if ($('#ov-tracking-summary')) {
    $('#ov-tracking-summary').textContent = selectedTrip
      ? `${selectedTrip.vehicleType || 'Vehicle'} · ${selectedTrip.availableCapacityKg} kg open · ${selectedTrip.operatorName}`
      : 'Inspect live corridor routes, pickup/delivery towns, and active trips on the dedicated Tracking page.';
  }
  if ($('#ctx-corridor-text')) {
    $('#ctx-corridor-text').textContent = selectedTrip
      ? `${selectedTrip.origin} → ${selectedTrip.destination} · ${selectedTrip.vehicleType} (${selectedTrip.availableCapacityKg} kg open)`
      : 'Select a trip on Tracking to inspect route details.';
  }

  const latestActive = activeReqs[0] || reqs[0];
  if ($('#ctx-booking-badge')) {
    $('#ctx-booking-badge').textContent = latestActive ? latestActive.status.replace('_', ' ').toUpperCase() : 'Idle';
  }
  if ($('#ctx-booking-text')) {
    $('#ctx-booking-text').textContent = latestActive
      ? `${latestActive.publicRef || latestActive.id}: ${latestActive.pickupTown} → ${latestActive.destinationTown}`
      : 'No active booking selected yet.';
  }
}

document.querySelectorAll('[data-ov-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.ovFilter = btn.dataset.ovFilter === 'complete' ? 'complete' : 'ongoing';
    document.querySelectorAll('[data-ov-filter]').forEach((b) => {
      b.classList.toggle('is-active', b === btn);
    });
    renderOverviewAndContext();
  });
});

async function loadRouteWeatherPreview(pickupTown, destinationTown, travelDate = '') {
  const box = $('#tracking-weather-body');
  if (!box || !pickupTown || !destinationTown) return;
  try {
    const [w1, w2] = await Promise.all([
      apiFetch(`/api/weather?town=${encodeURIComponent(pickupTown)}&travelDate=${encodeURIComponent(travelDate)}`),
      apiFetch(`/api/weather?town=${encodeURIComponent(destinationTown)}&travelDate=${encodeURIComponent(travelDate)}`),
    ]);
    const renderTownWeather = (w) => {
      if (!w?.available) {
        const msg = w?.mode === 'disabled'
          ? 'Live weather API is OFF (enable Present in Presenter Controls).'
          : 'Weather forecast unavailable right now.';
        return `<div class="request-item"><strong>${escapeHtml(w?.town || 'Town')}</strong><p class="small muted">${escapeHtml(msg)}</p></div>`;
      }
      const td = w.travelDayForecast;
      const daysHtml = (w.forecastDays || []).slice(0, 7).map((d) => `
        <div class="weather-day-cell">
          <span class="weather-day-date">${escapeHtml(d.date.slice(5))}</span>
          <strong class="weather-day-temp">${escapeHtml(d.tempMinC)}–${escapeHtml(d.tempMaxC)}°</strong>
          <span class="weather-day-rain">${escapeHtml(d.rainProbabilityPct ?? 0)}% rain</span>
        </div>
      `).join('');
      return `
        <div class="weather-town-card">
          <div class="card-top-row">
            <strong>${escapeHtml(w.town)} · ${escapeHtml(w.current?.condition || 'Forecast')} (${escapeHtml(w.current?.temperatureC ?? '—')}°C)</strong>
            <span class="badge badge-neutral">${escapeHtml(td ? td.rainRisk : '7-day forecast')}</span>
          </div>
          ${td ? `<p class="small muted" style="margin:0.2rem 0 0;">Planned travel day (${escapeHtml(td.date)}): ${escapeHtml(td.condition)}, ${escapeHtml(td.rainProbabilityPct ?? 0)}% rain risk (${escapeHtml(td.precipitationMm ?? 0)} mm).</p>` : ''}
          <div class="weather-days-grid">${daysHtml}</div>
        </div>
      `;
    };
    box.innerHTML = `${renderTownWeather(w1)}${renderTownWeather(w2)}`;
  } catch {
    box.innerHTML = '<p class="muted small">Weather forecast unavailable right now.</p>';
  }
}

let trackingLiveMarker = null;

async function loadTrackingWorkspace() {
  const sel = $('#tracking-booking-select');
  const body = $('#tracking-info-body');
  const controls = $('#tracking-driver-controls');
  if (!sel || !body) return;

  if (!state.user) {
    sel.innerHTML = '<option value="">Sign in to track a booking</option>';
    body.innerHTML = '<p class="muted small">Sign in and select an active booking to view planned vs. completed stops, routing status, and live driver location (when shared).</p>';
    if (controls) controls.hidden = true;
    return;
  }

  const reqs = state.requests || [];
  if (!reqs.length) {
    sel.innerHTML = '<option value="">No bookings yet</option>';
    body.innerHTML = '<p class="muted small">No active bookings yet.</p>';
    if (controls) controls.hidden = true;
    return;
  }

  const prevVal = sel.value;
  sel.innerHTML = reqs
    .map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.publicRef || r.id)} · ${escapeHtml(r.pickupTown)} → ${escapeHtml(r.destinationTown)}</option>`)
    .join('');
  if (prevVal && reqs.some((r) => r.id === prevVal)) sel.value = prevVal;

  await renderSelectedBookingTracking(sel.value);
}

async function renderSelectedBookingTracking(requestId) {
  const body = $('#tracking-info-body');
  const controls = $('#tracking-driver-controls');
  if (!body || !requestId) return;

  try {
    const data = await apiFetch(`/api/requests/${encodeURIComponent(requestId)}/tracking`);
    const b = data.booking;
    const t = data.tracking;
    const plannedStops = data.trip?.plannedStops || [];
    const completedStops = t?.completedStops || [];
    const live = t?.liveLocation;

    if (controls) {
      const canShare = state.user?.role === 'operator' && !['delivered', 'cancelled'].includes(b.status);
      controls.hidden = !canShare;
    }

    body.innerHTML = `
      <div class="request-item">
        <div class="card-top-row">
          <strong>${escapeHtml(b.publicRef || b.id)} · ${escapeHtml(b.pickupTown)} → ${escapeHtml(b.destinationTown)}</strong>
          <span class="badge badge-neutral">${escapeHtml(b.status.replace('_', ' ').toUpperCase())}</span>
        </div>
        <p class="small"><strong>Planned Stops:</strong> ${escapeHtml(plannedStops.length ? plannedStops.join(' → ') : 'Direct route')}</p>
        <p class="small"><strong>Completed Stops:</strong> ${escapeHtml(completedStops.length ? completedStops.join(', ') : 'None recorded yet')}</p>
        ${t?.routeChangedNote ? `<p class="small"><strong>Route Notice:</strong> ${escapeHtml(t.routeChangedNote)}</p>` : ''}
        <p class="small"><strong>Routing:</strong> ${escapeHtml(data.route?.distanceText ? `${data.route.distanceText} · ${data.route.durationText} (${data.route.provider || 'Routing'})` : (data.route?.note || 'Live road routing unavailable (ORS key unconfigured).'))}</p>
        <p class="small muted"><strong>Live Vehicle Location:</strong> ${
          live
            ? `${live.lat.toFixed(4)}, ${live.lng.toFixed(4)}${live.remainingKm !== null ? ` · ${live.remainingKm} km remaining` : ''}${live.speedKmh !== null ? ` · ${live.speedKmh} km/h` : ''} (${live.stale ? 'Stale' : 'Updated'} ${new Date(live.recordedAt).toLocaleTimeString()})`
            : 'Not currently shared by driver.'
        }</p>
      </div>
    `;

    if (leafletMap) {
      if (trackingLiveMarker) {
        leafletMap.removeLayer(trackingLiveMarker);
        trackingLiveMarker = null;
      }
      if (live) {
        trackingLiveMarker = window.L.circleMarker([live.lat, live.lng], {
          radius: 8,
          color: '#ffffff',
          weight: 2,
          fillColor: '#34c76a',
          fillOpacity: 1,
        }).addTo(leafletMap).bindTooltip('Driver Live Position');
      }
    }
  } catch (err) {
    body.innerHTML = `<p class="muted small">Unable to load tracking: ${escapeHtml(err.message)}</p>`;
  }
}

$('#tracking-booking-select')?.addEventListener('change', (e) => {
  renderSelectedBookingTracking(e.target.value);
});

$('#share-live-loc-btn')?.addEventListener('click', () => {
  const reqId = $('#tracking-booking-select')?.value;
  if (!reqId) return;
  if (!navigator.geolocation) {
    showToast('Device geolocation is not supported in this browser.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      try {
        const speedKmh = pos.coords.speed && pos.coords.speed > 0 ? Number((pos.coords.speed * 3.6).toFixed(1)) : null;
        await apiFetch(`/api/requests/${encodeURIComponent(reqId)}/location`, {
          method: 'POST',
          body: JSON.stringify({
            sharingEnabled: true,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            speedKmh,
          }),
        });
        showToast('Live location shared for this booking.');
        renderSelectedBookingTracking(reqId);
      } catch (err) {
        showToast(err.message);
      }
    },
    () => showToast('Location permission denied or unavailable.')
  );
});

$('#stop-live-loc-btn')?.addEventListener('click', async () => {
  const reqId = $('#tracking-booking-select')?.value;
  if (!reqId) return;
  try {
    await apiFetch(`/api/requests/${encodeURIComponent(reqId)}/location`, {
      method: 'POST',
      body: JSON.stringify({ sharingEnabled: false }),
    });
    showToast('Live location sharing stopped.');
    renderSelectedBookingTracking(reqId);
  } catch (err) {
    showToast(err.message);
  }
});

// Stage F & G: Account Profile, Privacy & 10 Southern African Languages
function t(key, fallback = '') {
  const locales = window.RETURNROUTE_LOCALES;
  if (!locales) return fallback;
  const code = localStorage.getItem('returnroute-lang') || document.documentElement.lang || 'en';
  const strings = locales.LOCALE_STRINGS[code] || locales.LOCALE_STRINGS.en || {};
  return strings[key] || locales.LOCALE_STRINGS.en?.[key] || fallback;
}

function applyLanguage(langCode, persistRemote = true) {
  const locales = window.RETURNROUTE_LOCALES;
  if (!locales) return;
  const meta = locales.SUPPORTED_LANGUAGES.find((l) => l.code === langCode) || locales.SUPPORTED_LANGUAGES[0];
  const strings = locales.LOCALE_STRINGS[meta.code] || locales.LOCALE_STRINGS.en;
  localStorage.setItem('returnroute-lang', meta.code);
  document.documentElement.lang = meta.code;

  if ($('#topbar-lang-select')) $('#topbar-lang-select').value = meta.code;
  if ($('#profile-language')) $('#profile-language').value = meta.code;
  if ($('#lang-coverage-hint')) {
    $('#lang-coverage-hint').textContent = meta.coverage === 'complete'
      ? `${meta.name} (${meta.nativeName}): full interface coverage.`
      : `${meta.name} (${meta.nativeName}): partial coverage.`;
  }

  // Translate all static [data-i18n] and [data-i18n-placeholder] elements across the entire site
  $$('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key && strings[key]) {
      el.textContent = strings[key];
    }
  });
  $$('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    if (key && strings[key]) {
      el.placeholder = strings[key];
    }
  });

  const navMap = {
    overview: strings.nav_overview,
    sender: strings.nav_find,
    deliveries: strings.nav_deliveries,
    explore: strings.nav_tracking,
    messages: strings.nav_messages,
    notifications: strings.nav_notifications,
    auth: strings.nav_account,
    safety: strings.nav_help,
  };
  $$('.rail-btn').forEach((btn) => {
    const label = btn.querySelector('.rail-label');
    if (label && navMap[btn.dataset.view]) label.textContent = navMap[btn.dataset.view];
  });

  const themeBtn = $('#theme-toggle-btn');
  if (themeBtn) {
    const isLight = document.documentElement.dataset.theme === 'light';
    themeBtn.innerHTML = isLight
      ? `${MOON_ICON_SVG}<span>${escapeHtml(strings.theme_dark || 'Dark')}</span>`
      : `${SUN_ICON_SVG}<span>${escapeHtml(strings.theme_light || 'Light')}</span>`;
  }
  if (!state.user && $('#auth-nav-btn')) {
    $('#auth-nav-btn').textContent = strings.btn_sign_in || 'Sign In';
  }
  if ($('#overview-heading')) {
    $('#overview-heading').textContent = state.user
      ? `${strings.welcome_back || 'Welcome back'}, ${state.user.name}`
      : (strings.welcome_guest || 'Welcome to ReturnRoute');
  }

  if (persistRemote && state.user) {
    apiFetch('/api/account/profile', {
      method: 'PATCH',
      body: JSON.stringify({ preferredLanguage: meta.code }),
    }).catch(() => {});
  }
}

$('#topbar-lang-select')?.addEventListener('change', (e) => {
  applyLanguage(e.target.value, true);
});

async function loadAccountProfile() {
  if (!state.user) return;
  try {
    const { profile, onboardingChecklist } = await apiFetch('/api/account/profile');
    if ($('#profile-display-name') && profile.displayName) $('#profile-display-name').value = profile.displayName;
    if ($('#profile-phone') && profile.phone) $('#profile-phone').value = profile.phone;
    if ($('#profile-notify-inapp')) $('#profile-notify-inapp').checked = Boolean(profile.notifyInApp);
    if ($('#profile-notify-email')) $('#profile-notify-email').checked = Boolean(profile.notifyEmail);
    if ($('#profile-saved-area') && profile.savedAreas?.[0]) {
      const a = profile.savedAreas[0];
      $('#profile-saved-area').value = a.area ? `${a.town} - ${a.area}` : a.town;
    }
    if (profile.preferredLanguage) {
      applyLanguage(profile.preferredLanguage, false);
    }
    if ($('#account-onboarding-list') && Array.isArray(onboardingChecklist)) {
      $('#account-onboarding-list').innerHTML = onboardingChecklist
        .map((c) => `<li>${c.complete ? '✓' : '○'} ${escapeHtml(c.label)}</li>`)
        .join('');
    }
  } catch {
    // Non-blocking
  }
}

$('#account-profile-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.user) return;
  const displayName = $('#profile-display-name')?.value.trim();
  const phone = $('#profile-phone')?.value.trim();
  const preferredLanguage = $('#profile-language')?.value || 'en';
  const notifyInApp = Boolean($('#profile-notify-inapp')?.checked);
  const notifyEmail = Boolean($('#profile-notify-email')?.checked);
  const areaRaw = $('#profile-saved-area')?.value.trim() || '';

  const payload = { preferredLanguage, notifyInApp, notifyEmail };
  if (displayName && displayName.length >= 2) payload.displayName = displayName;
  if (phone) payload.phone = phone;
  if (areaRaw) {
    const [townPart, ...rest] = areaRaw.split('-');
    payload.savedAreas = [{ label: 'Primary', town: townPart.trim(), area: rest.join('-').trim() }];
  }

  try {
    const { profile } = await apiFetch('/api/account/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (profile.displayName) {
      state.user.name = profile.displayName;
      updateAuthUI();
    }
    applyLanguage(profile.preferredLanguage || preferredLanguage, false);
    await loadAccountProfile();
    showToast('Account profile saved.');
  } catch (err) {
    showToast(err.message);
  }
});

$('#delete-account-btn')?.addEventListener('click', async () => {
  if (!state.user) return;
  if (!window.confirm('Delete your ReturnRoute account and profile? This cannot be undone.')) return;
  try {
    await apiFetch('/api/account', { method: 'DELETE' });
    state.token = null;
    state.user = null;
    localStorage.removeItem('returnroute-token');
    updateAuthUI();
    renderOverviewAndContext();
    showToast('Your account has been deleted.');
  } catch (err) {
    showToast(err.message);
  }
});

initApp();
