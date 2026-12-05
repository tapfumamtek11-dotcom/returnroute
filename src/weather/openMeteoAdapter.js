// Open-Meteo Weather & Geocoding adapter (free non-commercial API, timezone=Africa/Harare)
// Attribution required: Weather data by Open-Meteo.com (CC BY 4.0)

export const ZIMBABWE_TOWN_COORDS = {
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

const weatherCache = new Map();
const WEATHER_TTL_MS = 30 * 60 * 1000; // 30 minutes
const geocodeCache = new Map();

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Number((2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

export async function geocodePlace(query) {
  const clean = String(query || '').trim();
  if (!clean) return null;

  const builtInKey = Object.keys(ZIMBABWE_TOWN_COORDS).find(
    (k) => k.toLowerCase() === clean.toLowerCase()
  );
  if (builtInKey) {
    const [lat, lng] = ZIMBABWE_TOWN_COORDS[builtInKey];
    return { name: builtInKey, lat, lng, source: 'built_in_towns' };
  }

  const cacheKey = clean.toLowerCase();
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const params = new URLSearchParams({
      name: clean,
      count: '5',
      language: 'en',
      format: 'json',
      countryCode: 'ZW',
    });
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    const first = json?.results?.[0];
    if (!first) return null;
    const result = {
      name: first.name,
      lat: Number(first.latitude),
      lng: Number(first.longitude),
      source: 'Open-Meteo Geocoding',
    };
    geocodeCache.set(cacheKey, result);
    return result;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export function describeWmoWeatherCode(code) {
  const c = Number(code);
  if (c === 0) return 'Clear sky';
  if ([1, 2, 3].includes(c)) return 'Partly cloudy';
  if ([45, 48].includes(c)) return 'Fog';
  if ([51, 53, 55, 56, 57].includes(c)) return 'Drizzle';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(c)) return 'Rain';
  if ([95, 96, 99].includes(c)) return 'Thunderstorm';
  return 'Variable conditions';
}

export async function getTownWeatherForecast(town, travelDate = '') {
  const resolved = await geocodePlace(town);
  if (!resolved) {
    return {
      available: false,
      status: 'unavailable',
      town: String(town || ''),
      reason: 'Location coordinates unavailable for weather lookup.',
    };
  }

  const cacheKey = `${resolved.name.toLowerCase()}`;
  const cached = weatherCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < WEATHER_TTL_MS) {
    const travelDayForecast = travelDate
      ? cached.data.forecastDays.find((d) => d.date === travelDate) || null
      : null;
    return { ...cached.data, cached: true, travelDayForecast };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const params = new URLSearchParams({
      latitude: String(resolved.lat),
      longitude: String(resolved.lng),
      timezone: 'Africa/Harare',
      forecast_days: '7',
      current: 'temperature_2m,precipitation,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum',
    });
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`Open-Meteo returned HTTP ${res.status}`);
    }
    const json = await res.json();
    const times = json?.daily?.time || [];
    const forecastDays = times.map((date, idx) => {
      const rainProb = json?.daily?.precipitation_probability_max?.[idx] ?? null;
      const rainMm = json?.daily?.precipitation_sum?.[idx] ?? null;
      const code = json?.daily?.weather_code?.[idx] ?? null;
      return {
        date,
        condition: describeWmoWeatherCode(code),
        tempMaxC: json?.daily?.temperature_2m_max?.[idx] ?? null,
        tempMinC: json?.daily?.temperature_2m_min?.[idx] ?? null,
        rainProbabilityPct: rainProb,
        precipitationMm: rainMm,
        rainRisk: rainProb !== null && rainProb >= 50 ? 'High rain risk' : rainProb !== null && rainProb >= 25 ? 'Moderate rain chance' : 'Low rain risk',
      };
    });

    const data = {
      available: true,
      isForecast: true,
      source: 'Open-Meteo',
      attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)',
      timezone: 'Africa/Harare',
      town: resolved.name,
      fetchedAt: new Date().toISOString(),
      current: json?.current
        ? {
            temperatureC: json.current.temperature_2m ?? null,
            precipitationMm: json.current.precipitation ?? null,
            condition: describeWmoWeatherCode(json.current.weather_code),
            observedAt: json.current.time || null,
          }
        : null,
      forecastDays,
      cached: false,
    };

    weatherCache.set(cacheKey, { ts: Date.now(), data });
    const travelDayForecast = travelDate
      ? forecastDays.find((d) => d.date === travelDate) || null
      : null;
    return { ...data, travelDayForecast };
  } catch (err) {
    clearTimeout(timer);
    return {
      available: false,
      status: 'unavailable',
      town: resolved.name,
      timezone: 'Africa/Harare',
      reason: err.name === 'AbortError' ? 'Open-Meteo request timed out.' : err.message,
    };
  }
}
