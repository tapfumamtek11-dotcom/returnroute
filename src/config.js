import dotenv from 'dotenv';

dotenv.config();

export function getConfig() {
  const caimexUrl = (process.env.CAIMEX_API_URL || '').trim();
  const caimexKey = (process.env.CAIMEX_API_KEY || '').trim();
  const caimexModel = (process.env.CAIMEX_MODEL || '').trim();

  const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
  const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const googleMapsApiKey = (process.env.GOOGLE_MAPS_API_KEY || '').trim();
  const orsApiKey = (process.env.OPENROUTESERVICE_API_KEY || '').trim();

  const caimexConfigured = Boolean(caimexUrl && caimexKey && caimexModel);
  const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey && supabaseServiceKey);

  const nodeEnv = process.env.NODE_ENV || 'development';
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  return {
    port: Number(process.env.PORT || 3000),
    nodeEnv,
    seedDemo: nodeEnv === 'production'
      ? process.env.SEED_DEMO === 'true'
      : process.env.SEED_DEMO !== 'false',
    allowedOrigins,
    authSecretConfigured: Boolean(process.env.AUTH_SECRET && process.env.AUTH_SECRET.trim().length >= 16),
    rateLimit: {
      apiPerMin: Math.max(10, Number(process.env.RATE_LIMIT_API_PER_MIN || 60)),
      expensivePerMin: Math.max(3, Number(process.env.RATE_LIMIT_AI_PER_MIN || 12)),
    },
    caimex: {
      configured: caimexConfigured,
      apiUrl: caimexUrl,
      apiKey: caimexKey,
      model: caimexModel,
      timeoutMs: Math.max(2000, Math.min(30000, Number(process.env.CAIMEX_TIMEOUT_MS || 12000))),
      maxRetries: Math.max(0, Math.min(2, Number(process.env.CAIMEX_MAX_RETRIES || 1))),
    },
    googleMaps: {
      configured: Boolean(googleMapsApiKey),
      apiKey: googleMapsApiKey,
      timeoutMs: 6000,
    },
    openRouteService: {
      configured: Boolean(orsApiKey),
      apiKey: orsApiKey,
      endpoint: 'https://api.heigit.org/v2/directions/driving-car/geojson',
      timeoutMs: 8000,
    },
    supabase: {
      configured: supabaseConfigured,
      url: supabaseUrl,
      anonKey: supabaseAnonKey,
      serviceRoleKey: supabaseServiceKey,
      storageBucket: process.env.SUPABASE_STORAGE_BUCKET || 'cargo-photos',
    },
  };
}
