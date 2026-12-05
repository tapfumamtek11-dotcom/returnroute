import { getConfig } from '../config.js';
import { ZIMBABWE_TOWNS } from '../domain/safety.js';
import { ZIMBABWE_TOWN_COORDS } from '../weather/openMeteoAdapter.js';

// 24-hour in-memory cache to minimize routing API calls for repeated corridors
const routeCache = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function getRouteMetrics(originTown, destinationTown, stops = []) {
  const config = getConfig();

  if (!ZIMBABWE_TOWNS.includes(originTown) || !ZIMBABWE_TOWNS.includes(destinationTown)) {
    const err = new Error('Origin and destination must be supported Zimbabwean towns.');
    err.statusCode = 400;
    throw err;
  }

  if (originTown === destinationTown) {
    const err = new Error('Origin and destination must be different towns.');
    err.statusCode = 400;
    throw err;
  }

  const stopKey = Array.isArray(stops) ? stops.join(',') : '';
  const cacheKey = `${originTown.toLowerCase()}->${stopKey.toLowerCase()}->${destinationTown.toLowerCase()}`;
  const cached = routeCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }

  // Prefer current OpenRouteService api.heigit.org endpoint when configured
  if (config.openRouteService?.configured) {
    const waypointTowns = [originTown, ...(Array.isArray(stops) ? stops : []), destinationTown];
    const coordinates = waypointTowns
      .map((t) => ZIMBABWE_TOWN_COORDS[t])
      .filter(Boolean)
      .map(([lat, lng]) => [lng, lat]);

    if (coordinates.length >= 2) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.openRouteService.timeoutMs);
      try {
        const res = await fetch(config.openRouteService.endpoint, {
          method: 'POST',
          headers: {
            Authorization: config.openRouteService.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ coordinates }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`OpenRouteService returned HTTP ${res.status}`);
        const json = await res.json();
        const feature = json?.features?.[0];
        const summary = feature?.properties?.summary;
        const coords = feature?.geometry?.coordinates || [];
        const distanceMeters = summary?.distance ?? null;
        const durationSeconds = summary?.duration ?? null;
        const data = {
          configured: true,
          mode: 'openrouteservice',
          provider: 'OpenRouteService (api.heigit.org)',
          origin: originTown,
          destination: destinationTown,
          distanceMeters,
          distanceKm: distanceMeters !== null ? Number((distanceMeters / 1000).toFixed(1)) : null,
          distanceText: distanceMeters !== null ? `${Math.round(distanceMeters / 1000)} km` : null,
          durationSeconds,
          durationText: durationSeconds !== null
            ? `${Math.floor(durationSeconds / 3600)}h ${Math.round((durationSeconds % 3600) / 60)}m`
            : null,
          geometry: coords.map(([lng, lat]) => [lat, lng]),
          attribution: 'Routing by OpenRouteService',
          cached: false,
        };
        routeCache.set(cacheKey, { ts: Date.now(), data });
        return data;
      } catch (err) {
        clearTimeout(timer);
        return {
          configured: true,
          mode: 'unavailable',
          provider: 'OpenRouteService (api.heigit.org)',
          origin: originTown,
          destination: destinationTown,
          distanceText: null,
          durationText: null,
          geometry: null,
          cached: false,
          error: err.name === 'AbortError' ? 'OpenRouteService request timed out.' : err.message,
        };
      }
    }
  }

  if (!config.googleMaps.configured) {
    // Fallback to free public OSRM (OpenStreetMap) driving route when Present mode enables live APIs
    const waypointTowns = [originTown, ...(Array.isArray(stops) ? stops : []), destinationTown];
    const coords = waypointTowns
      .map((t) => ZIMBABWE_TOWN_COORDS[t])
      .filter(Boolean)
      .map(([lat, lng]) => `${lng},${lat}`);

    if (coords.length >= 2) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coords.join(';')}?overview=full&geometries=geojson`;
        const res = await fetch(osrmUrl, { signal: controller.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`OSRM returned HTTP ${res.status}`);
        const json = await res.json();
        const route = json?.routes?.[0];
        if (!route) throw new Error('No road route returned by OSRM.');
        const distanceMeters = route.distance ?? null;
        const durationSeconds = route.duration ?? null;
        const lineCoords = route.geometry?.coordinates || [];
        const data = {
          configured: true,
          mode: 'osrm',
          provider: 'OSRM · OpenStreetMap',
          origin: originTown,
          destination: destinationTown,
          distanceMeters,
          distanceKm: distanceMeters !== null ? Number((distanceMeters / 1000).toFixed(1)) : null,
          distanceText: distanceMeters !== null ? `${Math.round(distanceMeters / 1000)} km` : null,
          durationSeconds,
          durationText: durationSeconds !== null
            ? `${Math.floor(durationSeconds / 3600)}h ${Math.round((durationSeconds % 3600) / 60)}m`
            : null,
          geometry: lineCoords.map(([lng, lat]) => [lat, lng]),
          attribution: 'Routing by OSRM / OpenStreetMap',
          cached: false,
        };
        routeCache.set(cacheKey, { ts: Date.now(), data });
        return data;
      } catch (err) {
        clearTimeout(timer);
        return {
          configured: false,
          mode: 'unavailable',
          status: 'ROUTING_ERROR',
          origin: originTown,
          destination: destinationTown,
          distanceText: null,
          durationText: null,
          geometry: null,
          cached: false,
          note: err.name === 'AbortError' ? 'Routing request timed out.' : err.message,
        };
      }
    }

    return {
      configured: false,
      mode: 'unavailable',
      status: 'BLOCKED_UNCONFIGURED',
      origin: originTown,
      destination: destinationTown,
      distanceText: null,
      durationText: null,
      geometry: null,
      cached: false,
      note: 'OpenRouteService API key not configured; live road distance and geometry unavailable.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.googleMaps.timeoutMs);

  try {
    const params = new URLSearchParams({
      origins: `${originTown}, Zimbabwe`,
      destinations: `${destinationTown}, Zimbabwe`,
      units: 'metric',
      key: config.googleMaps.apiKey,
    });

    const url = `https://maps.googleapis.com/maps/api/distancematrix/json?${params.toString()}`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Google Maps API returned HTTP ${res.status}`);
    }

    const json = await res.json();
    const element = json?.rows?.[0]?.elements?.[0];
    if (json.status !== 'OK' || !element || element.status !== 'OK') {
      throw new Error(`Google Maps could not resolve route (${element?.status || json.status}).`);
    }

    const data = {
      configured: true,
      mode: 'google_maps',
      origin: originTown,
      destination: destinationTown,
      distanceText: element.distance?.text || null,
      distanceMeters: element.distance?.value ?? null,
      durationText: element.duration?.text || null,
      durationSeconds: element.duration?.value ?? null,
      geometry: null,
      cached: false,
    };

    routeCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  } catch (err) {
    clearTimeout(timer);
    return {
      configured: true,
      mode: 'schematic_fallback',
      origin: originTown,
      destination: destinationTown,
      distanceText: null,
      durationText: null,
      geometry: null,
      cached: false,
      error: err.name === 'AbortError' ? 'Google Maps request timed out.' : err.message,
    };
  }
}
