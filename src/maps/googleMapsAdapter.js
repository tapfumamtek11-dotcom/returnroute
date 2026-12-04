import { getConfig } from '../config.js';
import { ZIMBABWE_TOWNS } from '../domain/safety.js';

// 24-hour in-memory cache to minimize Google Maps API calls for repeated corridors
const routeCache = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export async function getRouteMetrics(originTown, destinationTown) {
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

  if (!config.googleMaps.configured) {
    return {
      configured: false,
      mode: 'schematic',
      origin: originTown,
      destination: destinationTown,
      distanceText: null,
      durationText: null,
      cached: false,
      note: 'Google Maps API key not configured; using schematic corridor view.',
    };
  }

  const cacheKey = `${originTown.toLowerCase()}->${destinationTown.toLowerCase()}`;
  const cached = routeCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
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
      cached: false,
      error: err.name === 'AbortError' ? 'Google Maps request timed out.' : err.message,
    };
  }
}
