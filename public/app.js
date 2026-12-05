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
  const validViews = ['explore', 'sender', 'operator', 'safety', 'auth', 'presenter'];
  const safeView = validViews.includes(viewName) ? viewName : 'explore';
  $$('.view').forEach((v) => v.classList.remove('is-active'));
  $$('.rail-btn, .mobile-nav-btn').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.view === safeView);
  });

  const target = $(`#view-${safeView}`);
  if (target) target.classList.add('is-active');
  localStorage.setItem('returnroute-active-view', safeView);

  if (safeView === 'explore') {
    loadTrips();
    if (leafletMap) setTimeout(() => leafletMap.invalidateSize(), 50);
  }
  if (safeView === 'sender') loadSenderRequests();
  if (safeView === 'operator') loadOperatorRequests();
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

    initLeafletMap();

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
    initLeafletMap();
  }

  setSenderTab(localStorage.getItem('returnroute-sender-tab') || 'new');
  setAuthTab(localStorage.getItem('returnroute-auth-tab') || 'login');
  await restoreSession();
  await Promise.allSettled([
    loadTrips(),
    loadSenderRequests(),
    loadOperatorRequests(),
    loadPromptTransparency(),
  ]);

  const routeViewMap = {
    '/map': 'explore',
    '/explore': 'explore',
    '/send': 'sender',
    '/sender': 'sender',
    '/operator': 'operator',
    '/trips': 'operator',
    '/safety': 'safety',
    '/auth': 'auth',
  };
  const pathView = routeViewMap[window.location.pathname.toLowerCase()];
  const savedView = pathView || localStorage.getItem('returnroute-active-view') || 'explore';
  const canRestorePresenter = savedView !== 'presenter' || sessionStorage.getItem('returnroute-presenter-unlocked') === 'true';
  switchView(canRestorePresenter ? savedView : 'explore');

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
    if (navBtn) navBtn.textContent = 'Sign In';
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

  // Fetch cached corridor route metrics
  fetchRouteMetrics(trip.origin, trip.destination);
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
let leafletMap = null;
let leafletRouteLayer = null;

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
  if (!leafletMap || !leafletRouteLayer || !trip) return;
  leafletRouteLayer.clearLayers();

  const towns = [trip.origin, ...(trip.stops || []), trip.destination];
  const points = towns.map((t) => ZIMBABWE_TOWN_COORDS[t]).filter(Boolean);
  if (points.length < 2) return;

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

async function fetchRouteMetrics(origin, destination) {
  const cacheKey = `${origin}|${destination}`;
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
      `/api/maps/route?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}`
    );
    if (data.mode !== 'schematic_fallback' && data.distanceText && data.durationText) {
      routeMetricsCache.set(cacheKey, data);
    }
    if (data.distanceText && data.durationText && isStillSelected()) {
      $('#map-route-badge').textContent = `${origin} → ${destination} · ${data.distanceText} (${data.durationText})`;
    }
    if (googleDirectionsRenderer && window.google?.maps) {
      const ds = new window.google.maps.DirectionsService();
      ds.route(
        {
          origin: `${origin}, Zimbabwe`,
          destination: `${destination}, Zimbabwe`,
          travelMode: window.google.maps.TravelMode.DRIVING,
        },
        (result, status) => {
          if (status === 'OK') googleDirectionsRenderer.setDirections(result);
        }
      );
    }
  } catch {
    // Schematic badge remains intact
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
  if (leafletMap) {
    leafletMap.zoomIn();
    return;
  }
  mapView.scale = Math.min(2.2, Number((mapView.scale + 0.25).toFixed(2)));
  applyMapTransform();
});

$('#map-zoom-out')?.addEventListener('click', () => {
  if (leafletMap) {
    leafletMap.zoomOut();
    return;
  }
  mapView.scale = Math.max(0.85, Number((mapView.scale - 0.25).toFixed(2)));
  applyMapTransform();
});

$('#map-reset-view')?.addEventListener('click', () => {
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

// Photo upload handling
$('#cargoPhoto').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    state.photoDataUrl = null;
    $('#photo-preview-wrap').hidden = true;
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('Photo exceeds 2 MB limit. Please choose a smaller image.');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    state.photoDataUrl = reader.result;
    $('#photo-preview-img').src = reader.result;
    $('#photo-preview-wrap').hidden = false;
  };
  reader.readAsDataURL(file);
});

$('#clear-photo-btn').addEventListener('click', () => {
  state.photoDataUrl = null;
  $('#cargoPhoto').value = '';
  $('#photo-preview-wrap').hidden = true;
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
        No open trips currently match ${escapeHtml(state.currentInput.pickupTown)} → ${escapeHtml(state.currentInput.destinationTown)} with sufficient capacity.
        Try listing a matching trip in the Operator tab.
      </div>
    `;
    return;
  }

  const confirmed = $('#confirm-assessment-cb').checked;

  list.innerHTML = matches
    .map(
      (m) => `
      <div class="match-item">
        <div class="card-top-row">
          <strong>${escapeHtml(m.trip.origin)} → ${escapeHtml(m.trip.destination)} (${escapeHtml(m.trip.departureDate)})</strong>
          <span class="badge badge-ai">Match ${m.matchScore}%</span>
        </div>
        <p class="small">
          <strong>${escapeHtml(m.trip.vehicleType)}</strong> · ${escapeHtml(m.trip.vehicleLabel)} ·
          <span class="badge badge-neutral">${escapeHtml(m.trip.isDemo && hideDemo ? 'Independent Operator' : m.trip.operatorBadge)}</span>
        </p>
        <p class="small">
          <strong>Capacity:</strong> ${escapeHtml(m.trip.availableCapacityKg)} kg ·
          <strong>Indicative Estimate:</strong> $${escapeHtml(m.trip.indicativePriceUsd)} USD${m.trip.isDemo && !hideDemo ? ' (Demo · No live payment)' : ''}
        </p>
        <ul class="clean-list small">
          ${m.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}
        </ul>
        ${
          m.warnings.length
            ? `<div class="alert alert-warn small" style="margin-top:0.5rem;">${m.warnings.map(escapeHtml).join(' ')}</div>`
            : ''
        }
        <button
          type="button"
          class="btn btn-primary btn-sm book-trip-btn"
          data-trip-id="${escapeHtml(m.trip.id)}"
          ${confirmed ? '' : 'disabled title="Confirm the cargo assessment above before booking"'}
        >
          ${confirmed ? 'Select & Submit Request' : 'Confirm Assessment Above to Book'}
        </button>
      </div>
    `
    )
    .join('');
}

$('#confirm-assessment-cb').addEventListener('change', () => {
  if (state.currentMatches) renderMatches(state.currentMatches);
});

$('#matches-list').addEventListener('click', async (e) => {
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
      ? `${MOON_ICON_SVG}<span>Dark</span>`
      : `${SUN_ICON_SVG}<span>Light</span>`;
    btn.setAttribute('aria-pressed', String(next === 'light'));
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

initApp();
