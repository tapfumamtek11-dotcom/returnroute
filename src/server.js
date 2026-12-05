import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { getConfig } from './config.js';
import { assessCargo, suggestCargoFromImage, VEHICLE_TYPES } from './ai/caimexAdapter.js';
import { CAIMEX_SYSTEM_PROMPT } from './ai/prompt.js';
import { matchTrips } from './domain/matching.js';
import { getRouteMetrics } from './maps/googleMapsAdapter.js';
import {
  geocodePlace,
  getTownWeatherForecast,
  haversineKm,
  ZIMBABWE_TOWN_COORDS,
} from './weather/openMeteoAdapter.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import {
  RegisterSchema,
  LoginSchema,
  hashPassword,
  verifyPassword,
  signAuthToken,
  verifyAuthToken,
  sanitizeUser,
} from './auth/authService.js';
import {
  PROHIBITED_ITEMS,
  ZIMBABWE_TOWNS,
  ConcernSchema,
  normalizeZimbabweTown,
  validatePhotoDataUrl,
  sanitizeRequestForViewer,
} from './domain/safety.js';
import {
  getTrips,
  createTrip,
  updateTripStatus,
  getRequests,
  createDeliveryRequest,
  updateRequestStatus,
  uploadCargoPhoto,
  createConcernReport,
  getConcernsByReporter,
  getBookingMessages,
  createBookingMessage,
  respondToBookingOffer,
  getBookingTracking,
  upsertBookingTracking,
  getUserProfile,
  upsertUserProfile,
  deleteUserAccount,
  resetDemoStore,
  findUserByEmail,
  createUserRecord,
} from './data/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const ALLOWED_STATUS_TRANSITIONS = {
  requested: ['accepted', 'cancelled'],
  accepted: ['in_transit', 'cancelled'],
  in_transit: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const CreateTripSchema = z.object({
  operatorName: z.string().trim().min(2).max(60),
  origin: z.string().trim().min(2).max(60),
  destination: z.string().trim().min(2).max(60),
  stops: z.array(z.string().trim().max(60)).max(10).optional().default([]),
  departureDate: z.string().trim().min(4).max(30),
  departureWindow: z.string().trim().min(3).max(40),
  vehicleType: z.enum(VEHICLE_TYPES),
  vehicleLabel: z.string().trim().min(2).max(80),
  availableCapacityKg: z.number().positive().max(25000),
  cargoRestrictions: z.string().trim().max(300).optional().default(''),
  indicativePriceUsd: z.number().nonnegative().max(5000),
});

const CreateRequestSchema = z.object({
  tripId: z.string().trim().min(2).max(80),
  pickupTown: z.string().trim().min(2).max(60),
  destinationTown: z.string().trim().min(2).max(60),
  pickupArea: z.string().trim().max(100).optional().default(''),
  destinationArea: z.string().trim().max(100).optional().default(''),
  description: z.string().trim().min(5).max(800),
  category: z.string().trim().min(2).max(80),
  weightKg: z.union([z.number().positive().max(5000), z.null()]).optional().default(null),
  dimensions: z.string().trim().max(80).optional().default(''),
  deadline: z.string().trim().max(30).optional().default(''),
  handlingNeeds: z.array(z.string().trim().max(80)).max(10).optional().default([]),
  hasPhoto: z.boolean().optional().default(false),
  photoDataUrl: z.string().nullable().optional().default(null),
  assessmentBadge: z.string().trim().max(60).optional().default('Automated assessment'),
  assessmentSummary: z.record(z.any()).nullable().optional().default(null),
  senderConfirmedAssessment: z.literal(true, {
    errorMap: () => ({ message: 'You must confirm the cargo assessment details before submitting a booking.' }),
  }),
  handoverNote: z.string().trim().max(240).optional().default(''),
});

const StatusUpdateSchema = z.object({
  status: z.enum(['requested', 'accepted', 'in_transit', 'delivered', 'cancelled']),
});

const TripStatusUpdateSchema = z.object({
  status: z.enum(['open', 'closed', 'completed']),
});

export function createApp() {
  const app = express();
  const config = getConfig();
  app.set('trust proxy', 1);

  const idempotencyCache = new Map();
  const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

  function getCachedIdempotencyResponse(userId, routeKey, req) {
    const rawKey = req.header('idempotency-key');
    const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!trimmed) return null;
    const key = `${userId}:${routeKey}:${trimmed.slice(0, 128)}`;
    const entry = idempotencyCache.get(key);
    if (!entry) return { key, hit: null };
    if (Date.now() - entry.createdAt > IDEMPOTENCY_TTL_MS) {
      idempotencyCache.delete(key);
      return { key, hit: null };
    }
    return { key, hit: entry };
  }

  function storeIdempotencyResponse(key, status, body) {
    if (!key) return;
    if (idempotencyCache.size >= 1000) {
      const oldestKey = idempotencyCache.keys().next().value;
      if (oldestKey) idempotencyCache.delete(oldestKey);
    }
    idempotencyCache.set(key, { status, body, createdAt: Date.now() });
  }

  function safeServerError(res, err, fallbackMessage) {
    const status = err?.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) {
      console.error(`[API 500] ${fallbackMessage}:`, err?.message || err);
    }
    return res.status(status).json({
      error: status < 500 ? err.message : fallbackMessage,
    });
  }

  let presentModeEnabled = true;
  let madnessModeEnabled = false;

  function isPresentMode(req) {
    const cookieHeader = String(req?.headers?.cookie || '');
    if (/(?:^|;\s*)rr_present=0(?:;|$)/.test(cookieHeader)) return false;
    if (/(?:^|;\s*)rr_present=1(?:;|$)/.test(cookieHeader)) return true;
    return Boolean(presentModeEnabled);
  }

  function isMadnessMode(req) {
    const cookieHeader = String(req?.headers?.cookie || '');
    if (/(?:^|;\s*)rr_madness=1(?:;|$)/.test(cookieHeader)) return true;
    if (/(?:^|;\s*)rr_madness=0(?:;|$)/.test(cookieHeader)) return false;
    return Boolean(madnessModeEnabled);
  }

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; img-src 'self' data: https: blob:; connect-src 'self' https:; font-src 'self' data: https://fonts.gstatic.com; worker-src 'self' blob:; child-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'"
    );
    if (config.nodeEnv === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const origin = req.header('origin');
    const host = req.header('host');
    const isSameOrigin = origin && host && (origin === `https://${host}` || origin === `http://${host}`);
    const isAllowedConfigured = origin && config.allowedOrigins.includes(origin);
    const isLocalDevOrigin =
      config.nodeEnv !== 'production' && origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);

    if (origin && (isSameOrigin || isAllowedConfigured || isLocalDevOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });
  app.use(express.json({ limit: '4mb' }));

  const apiLimiter = createRateLimiter({ windowMs: 60_000, max: config.rateLimit.apiPerMin, name: 'api' });
  const caimexLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 3,
    name: 'caimex',
  });
  const authLimiter = createRateLimiter({ windowMs: 60_000, max: 10, name: 'auth' });

  function caimexRateLimitMiddleware(req, res, next) {
    if (isMadnessMode(req)) return next();
    return caimexLimiter(req, res, next);
  }

  app.use('/api', (req, res, next) => {
    if (isMadnessMode(req)) return next();
    return apiLimiter(req, res, next);
  });

  function getAuthUser(req) {
    const authHeader = req.header('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    return verifyAuthToken(token);
  }

  function requireAuth(req, res, next) {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Please sign in or register to continue.' });
    }
    req.user = user;
    return next();
  }

  // Auth: Register, Login, Current User
  app.post('/api/auth/register', authLimiter, async (req, res) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid registration details.',
      });
    }
    try {
      const existing = await findUserByEmail(parsed.data.email);
      if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      const user = await createUserRecord({
        name: parsed.data.name,
        email: parsed.data.email,
        passwordHash: hashPassword(parsed.data.password),
        role: parsed.data.role,
      });
      const token = signAuthToken(user);
      return res.status(201).json({ token, user: sanitizeUser(user) });
    } catch (err) {
      return safeServerError(res, err, 'Registration failed.');
    }
  });

  app.post('/api/auth/login', authLimiter, async (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Please enter a valid email and password.' });
    }
    try {
      const user = await findUserByEmail(parsed.data.email);
      if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }
      const token = signAuthToken(user);
      return res.json({ token, user: sanitizeUser(user) });
    } catch (err) {
      return safeServerError(res, err, 'Sign in failed.');
    }
  });

  app.get('/api/auth/me', (req, res) => {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in.' });
    return res.json({ user });
  });

  // Health & public platform capabilities (never leaks server secrets)
  app.get('/api/health', (req, res) => {
    const cfg = getConfig();
    res.json({
      ok: true,
      product: 'ReturnRoute',
      seedDemo: cfg.seedDemo,
      presentMode: isPresentMode(req),
      madnessMode: isMadnessMode(req),
      aiMode: cfg.caimex.configured ? 'caimex' : 'demo',
      aiModel: cfg.caimex.configured ? cfg.caimex.model : null,
      dbMode: cfg.supabase.configured ? 'supabase' : 'local',
      googleMaps: {
        configured: cfg.googleMaps.configured,
      },
      rateLimits: cfg.rateLimit,
      towns: ZIMBABWE_TOWNS,
      vehicleTypes: VEHICLE_TYPES,
      prohibitedItems: PROHIBITED_ITEMS,
    });
  });

  app.get('/api/ai/prompt-info', (_req, res) => {
    const cfg = getConfig();
    res.json({
      provider: {
        configured: cfg.caimex.configured,
        model: cfg.caimex.configured ? cfg.caimex.model : null,
        timeoutMs: cfg.caimex.timeoutMs,
        maxRetries: cfg.caimex.maxRetries,
      },
      systemPrompt: CAIMEX_SYSTEM_PROMPT,
      notes: [
        'Treats user item text and images as untrusted input.',
        'Refuses to identify people or infer exact weight/dimensions from unscaled photos.',
        'Requires user confirmation before an assessment can be used for a booking.',
      ],
    });
  });

  // Presenter Present-Mode Toggle (gates live external APIs; default ON)
  app.post('/api/presenter/present', (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (code !== '4545') {
      return res.status(403).json({ error: 'Valid presenter code is required.' });
    }
    presentModeEnabled = Boolean(req.body?.enabled);
    res.setHeader(
      'Set-Cookie',
      presentModeEnabled
        ? 'rr_present=1; Path=/; SameSite=Lax; Max-Age=86400'
        : 'rr_present=0; Path=/; SameSite=Lax; Max-Age=86400'
    );
    return res.json({ ok: true, presentMode: presentModeEnabled });
  });

  // Presenter Madness-Mode Toggle (turns OFF rate limits when ON; default OFF)
  app.post('/api/presenter/madness', (req, res) => {
    const code = String(req.body?.code || '').trim();
    if (code !== '4545') {
      return res.status(403).json({ error: 'Valid presenter code is required.' });
    }
    madnessModeEnabled = Boolean(req.body?.enabled);
    res.setHeader(
      'Set-Cookie',
      madnessModeEnabled
        ? 'rr_madness=1; Path=/; SameSite=Lax; Max-Age=86400'
        : 'rr_madness=0; Path=/; SameSite=Lax; Max-Age=0'
    );
    return res.json({ ok: true, madnessMode: madnessModeEnabled });
  });

  // OpenRouteService (api.heigit.org) / OSRM route proxy (24h cached, gated by Present mode)
  app.get('/api/maps/route', async (req, res) => {
    const origin = String(req.query.origin || '').trim();
    const destination = String(req.query.destination || '').trim();
    const stopsRaw = String(req.query.stops || '').trim();
    const stops = stopsRaw ? stopsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    if (!isPresentMode(req)) {
      return res.json({
        configured: false,
        available: false,
        mode: 'unavailable',
        status: 'PRESENT_OFF',
        origin,
        destination,
        distanceText: null,
        durationText: null,
        geometry: null,
        cached: false,
        note: 'Live routing API is paused (Present mode is OFF).',
      });
    }
    try {
      const metrics = await getRouteMetrics(origin, destination, stops);
      return res.json(metrics);
    } catch (err) {
      return safeServerError(res, err, 'Failed to fetch route metrics.');
    }
  });

  // Open-Meteo 7-day forecast (Africa/Harare, free non-commercial, cached 30m, gated by Present mode)
  app.get('/api/weather', async (req, res) => {
    const town = String(req.query.town || '').trim();
    const travelDate = String(req.query.travelDate || '').trim();
    if (!town) {
      return res.status(400).json({ error: 'Please provide a town name.' });
    }
    if (!isPresentMode(req)) {
      return res.json({
        available: false,
        mode: 'disabled',
        town,
        reason: 'Live weather API is paused (Present mode is OFF).',
        daily: [],
      });
    }
    try {
      const forecast = await getTownWeatherForecast(town, travelDate);
      return res.json(forecast);
    } catch (err) {
      return safeServerError(res, err, 'Failed to load weather forecast.');
    }
  });

  // Open-Meteo Geocoding place lookup (gated by Present mode)
  app.get('/api/places/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.status(400).json({ error: 'Please provide a place query.' });
    }
    if (!isPresentMode(req)) {
      return res.json({
        available: false,
        mode: 'disabled',
        query: q,
        result: null,
        reason: 'Live place lookup API is paused (Present mode is OFF).',
      });
    }
    try {
      const result = await geocodePlace(q);
      return res.json({
        available: Boolean(result),
        query: q,
        result,
        attribution: 'Geocoding by Open-Meteo.com',
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to look up place.');
    }
  });

  app.get('/api/trips', async (_req, res) => {
    try {
      const trips = await getTrips();
      res.json({ trips });
    } catch (err) {
      safeServerError(res, err, 'Failed to load trips.');
    }
  });

  app.post('/api/trips', requireAuth, async (req, res) => {
    if (req.user.role !== 'operator') {
      return res.status(403).json({ error: 'Only operator accounts can list trips.' });
    }

    const idem = getCachedIdempotencyResponse(req.user.id, 'POST:/api/trips', req);
    if (idem?.hit) {
      return res.status(idem.hit.status).json(idem.hit.body);
    }

    const parsed = CreateTripSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid trip details.', details: parsed.error.flatten() });
    }
    const origin = normalizeZimbabweTown(parsed.data.origin);
    const destination = normalizeZimbabweTown(parsed.data.destination);
    if (!origin || !destination) {
      return res.status(400).json({ error: 'Origin and destination must be supported Zimbabwe corridor towns.' });
    }
    if (origin === destination) {
      return res.status(400).json({ error: 'Origin and destination must be different towns.' });
    }

    try {
      const trip = await createTrip({ ...parsed.data, origin, destination, operatorId: req.user.id });
      const payload = { trip };
      storeIdempotencyResponse(idem?.key, 201, payload);
      return res.status(201).json(payload);
    } catch (err) {
      return safeServerError(res, err, 'Failed to create trip.');
    }
  });

  app.patch('/api/trips/:id/status', requireAuth, async (req, res) => {
    if (req.user.role !== 'operator') {
      return res.status(403).json({ error: 'Only operator accounts can update trip status.' });
    }
    const parsed = TripStatusUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid trip status value.' });
    }
    try {
      const trips = await getTrips();
      const target = trips.find((t) => t.id === req.params.id);
      if (!target) {
        return res.status(404).json({ error: 'Trip not found.' });
      }
      if (target.operatorId !== req.user.id) {
        return res.status(403).json({ error: 'You are not authorized to update this trip.' });
      }
      const updated = await updateTripStatus(req.params.id, parsed.data.status);
      return res.json({ trip: updated });
    } catch (err) {
      return safeServerError(res, err, 'Failed to update trip status.');
    }
  });

  function requireAuthWhenCaimexConfigured(req, res, next) {
    const cfg = getConfig();
    if (cfg.caimex.configured && !getAuthUser(req)) {
      return res.status(401).json({ error: 'Please sign in to run live CAIMEX AI requests.' });
    }
    return next();
  }

  app.post('/api/assess/image-suggest', requireAuthWhenCaimexConfigured, caimexRateLimitMiddleware, async (req, res) => {
    const photoCheck = validatePhotoDataUrl(req.body?.photoDataUrl);
    if (!photoCheck.valid) {
      return res.status(400).json({ error: photoCheck.error });
    }
    if (!isPresentMode(req)) {
      return res.json({
        mode: 'demo',
        isSuggestion: true,
        paused: true,
        disclaimer: 'Presenter mode is OFF; live CAIMEX AI is paused.',
        suggestion: {
          description: req.body?.description || 'Boxed parcel (Presenter mode OFF)',
          category: 'Documents & Parcels',
          handlingNeeds: ['Keep dry'],
        },
      });
    }
    try {
      const result = await suggestCargoFromImage({
        photoDataUrl: req.body?.photoDataUrl,
        currentDescription: req.body?.description || '',
      });
      return res.json(result);
    } catch (err) {
      return safeServerError(res, err, 'Image suggestion failed.');
    }
  });

  app.post('/api/assess', requireAuthWhenCaimexConfigured, caimexRateLimitMiddleware, async (req, res) => {
    const photoCheck = validatePhotoDataUrl(req.body?.photoDataUrl);
    if (!photoCheck.valid) {
      return res.status(400).json({ error: photoCheck.error });
    }
    if (!isPresentMode(req)) {
      return res.json({
        mode: 'demo',
        paused: true,
        notice: 'Presenter mode is OFF; live CAIMEX assessment is paused.',
        assessment: {
          item_category: req.body?.category || 'Documents & Parcels',
          visible_item_count: null,
          approximate_dimensions_cm: req.body?.dimensions || null,
          handling_needs: Array.isArray(req.body?.handlingNeeds) ? req.body.handlingNeeds : ['Keep dry'],
          prohibited_or_uncertain_hazards: [],
          suitable_vehicle_types: ['Sedan Boot', 'Hatchback / Station Wagon', 'Pickup Bakkie (Covered)'],
          confidence: 'low',
          assumptions: ['Presenter mode is OFF; enable Present mode for live CAIMEX analysis.'],
          clarifying_questions: [],
        },
      });
    }

    try {
      const assessmentResult = await assessCargo(req.body);
      const [trips, requests] = await Promise.all([getTrips(), getRequests()]);
      const deliveredByTripId = new Set(trips.map((t) => t.id));
      const completedByOperator = new Map();
      for (const r of requests) {
        if (r.status === 'delivered' && deliveredByTripId.has(r.tripId)) {
          const tripObj = trips.find((t) => t.id === r.tripId);
          if (tripObj?.operatorId) {
            completedByOperator.set(tripObj.operatorId, (completedByOperator.get(tripObj.operatorId) || 0) + 1);
          }
        }
      }
      const matches = matchTrips(trips, req.body, assessmentResult.assessment).map((m) => ({
        ...m,
        driverProfile: {
          displayName: m.trip.operatorName,
          verificationStatus: m.trip.isDemo ? 'Demo Operator · Unverified' : 'Registered Operator',
          completedDeliveries: m.trip.operatorId ? (completedByOperator.get(m.trip.operatorId) || 0) : 0,
          vehicleType: m.trip.vehicleType,
          vehicleLabel: m.trip.vehicleLabel,
          availableCapacityKg: m.trip.availableCapacityKg,
          pickupWindow: `${m.trip.departureDate} · ${m.trip.departureWindow}`,
          cargoRestrictions: m.trip.cargoRestrictions,
        },
      }));
      return res.json({
        ...assessmentResult,
        matches,
      });
    } catch (err) {
      return safeServerError(res, err, 'Cargo assessment failed.');
    }
  });

  app.get('/api/requests', requireAuth, async (req, res) => {
    const viewerRole = req.user.role;
    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const ownedTripIds = new Set(trips.filter((t) => t.operatorId === req.user.id).map((t) => t.id));
      const scoped = requests.filter((r) =>
        viewerRole === 'operator' ? ownedTripIds.has(r.tripId) : r.senderId === req.user.id
      );
      res.json({
        requests: scoped.map((r) => sanitizeRequestForViewer(r, viewerRole)),
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load requests.');
    }
  });

  app.post('/api/requests', requireAuth, async (req, res) => {
    if (req.user.role !== 'sender') {
      return res.status(403).json({ error: 'Only sender accounts can submit delivery requests.' });
    }

    const idem = getCachedIdempotencyResponse(req.user.id, 'POST:/api/requests', req);
    if (idem?.hit) {
      return res.status(idem.hit.status).json(idem.hit.body);
    }

    const parsed = CreateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid booking request.',
        details: parsed.error.flatten(),
      });
    }
    const pickupTown = normalizeZimbabweTown(parsed.data.pickupTown);
    const destinationTown = normalizeZimbabweTown(parsed.data.destinationTown);
    if (!pickupTown || !destinationTown) {
      return res.status(400).json({ error: 'Pickup and destination must be supported Zimbabwe corridor towns.' });
    }
    if (pickupTown === destinationTown) {
      return res.status(400).json({ error: 'Pickup and destination must be different towns.' });
    }

    try {
      const trips = await getTrips();
      const targetTrip = trips.find((t) => t.id === parsed.data.tripId && t.status === 'open');
      if (!targetTrip) {
        return res.status(404).json({ error: 'Selected trip is no longer available.' });
      }
      if (parsed.data.weightKg && parsed.data.weightKg > targetTrip.availableCapacityKg) {
        return res.status(400).json({
          error: `Item weight (${parsed.data.weightKg} kg) exceeds trip capacity (${targetTrip.availableCapacityKg} kg).`,
        });
      }

      const photoCheck = validatePhotoDataUrl(parsed.data.photoDataUrl);
      if (!photoCheck.valid) {
        return res.status(400).json({ error: photoCheck.error });
      }
      const upload = parsed.data.photoDataUrl
        ? await uploadCargoPhoto({ photoDataUrl: parsed.data.photoDataUrl, ownerId: req.user.id })
        : { objectPath: null, stored: false };

      const created = await createDeliveryRequest({
        ...parsed.data,
        pickupTown,
        destinationTown,
        hasPhoto: Boolean(parsed.data.hasPhoto || upload.objectPath),
        photoObjectPath: upload.objectPath,
        senderId: req.user.id,
        indicativeEstimateUsd: targetTrip.indicativePriceUsd,
      });
      const payload = { request: sanitizeRequestForViewer(created, 'sender') };
      storeIdempotencyResponse(idem?.key, 201, payload);
      return res.status(201).json(payload);
    } catch (err) {
      return safeServerError(res, err, 'Failed to create delivery request.');
    }
  });

  app.patch('/api/requests/:id/status', requireAuth, async (req, res) => {
    const role = req.user.role;
    const parsed = StatusUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid status value.' });
    }

    const nextStatus = parsed.data.status;
    if (role === 'sender' && !['cancelled', 'delivered'].includes(nextStatus)) {
      return res.status(403).json({
        error: 'Senders may only cancel a request or confirm delivery once in transit.',
      });
    }

    try {
      const [all, trips] = await Promise.all([getRequests(), getTrips()]);
      const current = all.find((r) => r.id === req.params.id);
      if (!current) {
        return res.status(404).json({ error: 'Delivery request not found.' });
      }

      if (role === 'sender') {
        if (current.senderId !== req.user.id) {
          return res.status(403).json({ error: 'You are not authorized to modify this request.' });
        }
        if (nextStatus === 'delivered' && current.status !== 'in_transit') {
          return res.status(403).json({ error: 'Delivery can only be confirmed once the parcel is in transit.' });
        }
      }
      if (role === 'operator') {
        const trip = trips.find((t) => t.id === current.tripId);
        if (!trip || trip.operatorId !== req.user.id) {
          return res.status(403).json({ error: 'You are not authorized to manage requests for this trip.' });
        }
      }

      const allowed = ALLOWED_STATUS_TRANSITIONS[current.status] || [];
      if (!allowed.includes(nextStatus)) {
        return res.status(400).json({
          error: `Cannot move request from "${current.status}" to "${nextStatus}".`,
        });
      }

      const updated = await updateRequestStatus(req.params.id, nextStatus);
      if (['delivered', 'cancelled'].includes(nextStatus)) {
        await upsertBookingTracking(req.params.id, { sharingEnabled: false }).catch(() => {});
      }
      await createBookingMessage({
        requestId: req.params.id,
        senderRole: 'system',
        messageType: 'system',
        body: `Booking status updated to "${nextStatus.replace('_', ' ')}".`,
      }).catch(() => {});
      return res.json({
        request: sanitizeRequestForViewer(updated, role),
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to update status.');
    }
  });

  app.get('/api/requests/:id/tracking', requireAuth, async (req, res) => {
    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const current = requests.find((r) => r.id === req.params.id);
      if (!current) return res.status(404).json({ error: 'Delivery request not found.' });
      const trip = trips.find((t) => t.id === current.tripId);
      const isSender = current.senderId === req.user.id;
      const isOperator = trip && trip.operatorId === req.user.id;
      if (!isSender && !isOperator) {
        return res.status(403).json({ error: 'You are not authorized to view tracking for this booking.' });
      }

      const tracking = await getBookingTracking(current.id);
      const isActive = !['delivered', 'cancelled'].includes(current.status);
      const liveAllowed = Boolean(isActive && tracking?.sharingEnabled && tracking?.lat !== null && tracking?.lng !== null);
      const destCoords = ZIMBABWE_TOWN_COORDS[current.destinationTown] || null;
      const remainingKm = liveAllowed && destCoords
        ? haversineKm(tracking.lat, tracking.lng, destCoords[0], destCoords[1])
        : null;
      const stale = liveAllowed && tracking.recordedAt
        ? (Date.now() - new Date(tracking.recordedAt).getTime()) > 15 * 60 * 1000
        : false;

      const [route, pickupWeather, destinationWeather] = isPresentMode(req)
        ? await Promise.all([
            getRouteMetrics(current.pickupTown, current.destinationTown, trip?.stops || []).catch(() => ({
              mode: 'unavailable',
              distanceText: null,
              durationText: null,
              geometry: null,
            })),
            getTownWeatherForecast(current.pickupTown, trip?.departureDate || '').catch(() => ({
              available: false,
              status: 'unavailable',
              town: current.pickupTown,
            })),
            getTownWeatherForecast(current.destinationTown, trip?.departureDate || '').catch(() => ({
              available: false,
              status: 'unavailable',
              town: current.destinationTown,
            })),
          ])
        : [
            {
              mode: 'unavailable',
              status: 'PRESENT_OFF',
              distanceText: null,
              durationText: null,
              geometry: null,
              note: 'Live routing API is paused (Present mode is OFF).',
            },
            {
              available: false,
              status: 'PRESENT_OFF',
              town: current.pickupTown,
              reason: 'Live weather API is paused (Present mode is OFF).',
            },
            {
              available: false,
              status: 'PRESENT_OFF',
              town: current.destinationTown,
              reason: 'Live weather API is paused (Present mode is OFF).',
            },
          ];

      return res.json({
        booking: sanitizeRequestForViewer(current, req.user.role),
        trip: trip
          ? {
              id: trip.id,
              operatorName: trip.operatorName,
              vehicleType: trip.vehicleType,
              vehicleLabel: trip.vehicleLabel,
              departureDate: trip.departureDate,
              departureWindow: trip.departureWindow,
              plannedStops: trip.stops || [],
            }
          : null,
        tracking: {
          sharingEnabled: Boolean(isActive && tracking?.sharingEnabled),
          liveLocation: liveAllowed
            ? {
                lat: tracking.lat,
                lng: tracking.lng,
                speedKmh: tracking.speedKmh ?? null,
                recordedAt: tracking.recordedAt,
                stale,
                remainingKm,
              }
            : null,
          completedStops: tracking?.completedStops || [],
          routeChangedNote: tracking?.routeChangedNote || '',
          approachingNotified: Boolean(tracking?.approachingNotified),
          recordedAt: tracking?.recordedAt || null,
        },
        route,
        weather: {
          pickup: pickupWeather,
          destination: destinationWeather,
        },
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load tracking details.');
    }
  });

  app.post('/api/requests/:id/location', requireAuth, async (req, res) => {
    const schema = z.object({
      sharingEnabled: z.boolean(),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
      speedKmh: z.number().min(0).max(200).nullable().optional(),
      completedStops: z.array(z.string().trim().max(60)).max(12).optional(),
      routeChangedNote: z.string().trim().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid location update payload.' });
    }

    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const current = requests.find((r) => r.id === req.params.id);
      if (!current) return res.status(404).json({ error: 'Delivery request not found.' });
      const trip = trips.find((t) => t.id === current.tripId);
      if (!trip || trip.operatorId !== req.user.id) {
        return res.status(403).json({ error: 'Only the assigned driver/operator can update live location.' });
      }
      if (['delivered', 'cancelled'].includes(current.status)) {
        return res.status(400).json({ error: `Location sharing is disabled for ${current.status} bookings.` });
      }

      const prev = await getBookingTracking(current.id);
      let approachingNotified = Boolean(prev?.approachingNotified);

      const destCoords = ZIMBABWE_TOWN_COORDS[current.destinationTown];
      const hasCoords = parsed.data.sharingEnabled && parsed.data.lat != null && parsed.data.lng != null;
      const remainingKm = hasCoords && destCoords
        ? haversineKm(parsed.data.lat, parsed.data.lng, destCoords[0], destCoords[1])
        : null;

      // "Almost here" idempotent threshold: <= 15 km from destination while in_transit
      let almostHereTriggered = false;
      if (!approachingNotified && current.status === 'in_transit' && remainingKm !== null && remainingKm <= 15) {
        approachingNotified = true;
        almostHereTriggered = true;
        await createBookingMessage({
          requestId: current.id,
          senderRole: 'system',
          messageType: 'system',
          body: `Almost here: driver is within ${remainingKm} km of ${current.destinationTown}.`,
        }).catch(() => {});
      }

      const saved = await upsertBookingTracking(current.id, {
        sharingEnabled: parsed.data.sharingEnabled,
        lat: hasCoords ? parsed.data.lat : null,
        lng: hasCoords ? parsed.data.lng : null,
        speedKmh: hasCoords ? (parsed.data.speedKmh ?? null) : null,
        completedStops: parsed.data.completedStops ?? prev?.completedStops ?? [],
        routeChangedNote: parsed.data.routeChangedNote ?? prev?.routeChangedNote ?? '',
        approachingNotified,
      });

      return res.json({ tracking: saved, remainingKm, almostHereTriggered });
    } catch (err) {
      return safeServerError(res, err, 'Failed to update live location.');
    }
  });

  app.get('/api/requests/:id/messages', requireAuth, async (req, res) => {
    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const current = requests.find((r) => r.id === req.params.id);
      if (!current) return res.status(404).json({ error: 'Delivery request not found.' });
      const trip = trips.find((t) => t.id === current.tripId);
      const isSender = current.senderId === req.user.id;
      const isOperator = trip && trip.operatorId === req.user.id;
      if (!isSender && !isOperator) {
        return res.status(403).json({ error: 'You are not authorized to view this conversation.' });
      }
      const messages = await getBookingMessages(current.id);
      return res.json({
        booking: sanitizeRequestForViewer(current, req.user.role),
        messages,
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load messages.');
    }
  });

  app.post('/api/requests/:id/messages', requireAuth, async (req, res) => {
    const schema = z.object({
      messageType: z.enum(['text', 'offer']).optional().default('text'),
      body: z.string().trim().min(1).max(600),
      offerAmountUsd: z.number().positive().max(5000).optional(),
      offerTerms: z.string().trim().max(240).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid message payload.' });
    }

    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const current = requests.find((r) => r.id === req.params.id);
      if (!current) return res.status(404).json({ error: 'Delivery request not found.' });
      const trip = trips.find((t) => t.id === current.tripId);
      const isSender = current.senderId === req.user.id;
      const isOperator = trip && trip.operatorId === req.user.id;
      if (!isSender && !isOperator) {
        return res.status(403).json({ error: 'You are not authorized to message on this booking.' });
      }
      if (['delivered', 'cancelled'].includes(current.status)) {
        return res.status(400).json({ error: `Cannot send messages on a ${current.status} booking.` });
      }

      if (parsed.data.messageType === 'offer') {
        if (!isOperator) {
          return res.status(403).json({ error: 'Only the assigned driver/operator can submit a counter-offer.' });
        }
        if (current.agreedPriceUsd !== null && current.agreedPriceUsd !== undefined) {
          return res.status(409).json({ error: 'Price is already locked for this booking.' });
        }
        if (!parsed.data.offerAmountUsd) {
          return res.status(400).json({ error: 'Counter-offer requires a positive USD amount.' });
        }
      }

      const message = await createBookingMessage({
        requestId: current.id,
        senderUserId: req.user.id,
        senderRole: req.user.role,
        messageType: parsed.data.messageType,
        body: parsed.data.body,
        offerAmountUsd: parsed.data.messageType === 'offer' ? parsed.data.offerAmountUsd : null,
        offerTerms: parsed.data.messageType === 'offer' ? parsed.data.offerTerms : '',
        offerStatus: parsed.data.messageType === 'offer' ? 'pending' : null,
      });
      return res.status(201).json({ message });
    } catch (err) {
      return safeServerError(res, err, 'Failed to send message.');
    }
  });

  app.patch('/api/requests/:id/offers/:offerId', requireAuth, async (req, res) => {
    const schema = z.object({ action: z.enum(['accept', 'reject']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Action must be "accept" or "reject".' });
    }
    try {
      const requests = await getRequests();
      const current = requests.find((r) => r.id === req.params.id);
      if (!current) return res.status(404).json({ error: 'Delivery request not found.' });
      if (current.senderId !== req.user.id) {
        return res.status(403).json({ error: 'Only the booking sender can accept or reject an offer.' });
      }
      if (['delivered', 'cancelled'].includes(current.status)) {
        return res.status(400).json({ error: `Cannot update offers on a ${current.status} booking.` });
      }
      if (parsed.data.action === 'accept' && current.agreedPriceUsd !== null && current.agreedPriceUsd !== undefined) {
        return res.status(409).json({ error: 'Price is already locked for this booking.' });
      }
      const result = await respondToBookingOffer({
        requestId: current.id,
        offerId: req.params.offerId,
        action: parsed.data.action,
      });
      if (result.error) {
        return res.status(result.statusCode || 400).json({ error: result.error });
      }
      return res.json(result);
    } catch (err) {
      return safeServerError(res, err, 'Failed to respond to offer.');
    }
  });

  app.get('/api/account/profile', requireAuth, async (req, res) => {
    try {
      const profile = await getUserProfile(req.user);
      const onboardingChecklist = [
        { key: 'displayName', label: 'Display name set', complete: Boolean(profile.displayName) },
        { key: 'phone', label: 'Private contact number added', complete: Boolean(profile.phone) },
        { key: 'preferredLanguage', label: 'Preferred language selected', complete: Boolean(profile.preferredLanguage) },
        { key: 'savedAreas', label: 'At least one saved pickup/drop-off area', complete: (profile.savedAreas || []).length > 0 },
      ];
      return res.json({ profile, onboardingChecklist });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load account profile.');
    }
  });

  app.patch('/api/account/profile', requireAuth, async (req, res) => {
    const schema = z.object({
      displayName: z.string().trim().min(2).max(60).optional(),
      phone: z.string().trim().max(30).optional(),
      preferredLanguage: z.enum(['en', 'sn', 'nd', 'zu', 'xh', 'st', 'tn', 'ss', 've', 'ts']).optional(),
      notifyInApp: z.boolean().optional(),
      notifyEmail: z.boolean().optional(),
      savedAreas: z
        .array(
          z.object({
            label: z.string().trim().min(1).max(40),
            town: z.string().trim().min(2).max(60),
            area: z.string().trim().max(80).optional().default(''),
          })
        )
        .max(5)
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update.' });
    }
    try {
      const profile = await upsertUserProfile(req.user, parsed.data);
      return res.json({ profile });
    } catch (err) {
      return safeServerError(res, err, 'Failed to update account profile.');
    }
  });

  app.delete('/api/account', requireAuth, async (req, res) => {
    try {
      await deleteUserAccount(req.user.id);
      return res.json({ deleted: true });
    } catch (err) {
      return safeServerError(res, err, 'Failed to delete account.');
    }
  });

  app.get('/api/concerns', requireAuth, async (req, res) => {
    try {
      const reports = await getConcernsByReporter(req.user.id);
      return res.json({ reports });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load concern reports.');
    }
  });

  app.get('/api/operator/ledger', requireAuth, async (req, res) => {
    if (req.user.role !== 'operator') {
      return res.status(403).json({ error: 'Only operator accounts can view the operator ledger.' });
    }
    try {
      const [trips, requests] = await Promise.all([getTrips(), getRequests()]);
      const ownedTrips = trips.filter((t) => t.operatorId === req.user.id);
      const ownedTripIds = new Set(ownedTrips.map((t) => t.id));
      const ownedRequests = requests.filter((r) => ownedTripIds.has(r.tripId));

      const sumByStatuses = (statuses) =>
        Number(
          ownedRequests
            .filter((r) => statuses.includes(r.status))
            .reduce((acc, r) => acc + Number(r.indicativeEstimateUsd || 0), 0)
            .toFixed(2)
        );

      return res.json({
        summary: {
          openTripsCount: ownedTrips.filter((t) => t.status === 'open').length,
          totalTripsCount: ownedTrips.length,
          indicativeCompletedUsd: sumByStatuses(['delivered']),
          indicativeCommittedUsd: sumByStatuses(['accepted', 'in_transit']),
          indicativePendingUsd: sumByStatuses(['requested']),
        },
        entries: ownedRequests.map((r) => ({
          id: r.id,
          publicRef: r.publicRef || r.id,
          tripId: r.tripId,
          route: `${r.pickupTown} → ${r.destinationTown}`,
          status: r.status,
          indicativeEstimateUsd: r.indicativeEstimateUsd ?? null,
          updatedAt: r.updatedAt || r.createdAt,
        })),
        paymentGateway: {
          configured: false,
          status: 'BLOCKED_UNCONFIGURED',
          note: 'Live EcoCash/Paynow/card settlement is unconfigured. All figures are indicative estimates only.',
        },
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load operator ledger.');
    }
  });

  app.get('/api/notifications', requireAuth, async (req, res) => {
    try {
      const [requests, trips] = await Promise.all([getRequests(), getTrips()]);
      const ownedTripIds = new Set(trips.filter((t) => t.operatorId === req.user.id).map((t) => t.id));
      const scoped = requests.filter((r) =>
        req.user.role === 'operator' ? ownedTripIds.has(r.tripId) : r.senderId === req.user.id
      );

      const notifications = scoped
        .map((r) => ({
          id: `notif-${r.id}-${r.status}`,
          requestId: r.id,
          publicRef: r.publicRef || r.id,
          route: `${r.pickupTown} → ${r.destinationTown}`,
          status: r.status,
          message: `Delivery ${r.publicRef || r.id} (${r.pickupTown} → ${r.destinationTown}) is ${r.status.replace('_', ' ')}.`,
          timestamp: r.updatedAt || r.createdAt,
        }))
        .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
        .slice(0, 30);

      return res.json({
        notifications,
        externalChannels: {
          email: false,
          sms: false,
          note: 'External email/SMS notifications are unconfigured.',
        },
      });
    } catch (err) {
      return safeServerError(res, err, 'Failed to load notifications.');
    }
  });

  app.post('/api/concerns', async (req, res) => {
    const parsed = ConcernSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Please provide a valid concern reason and details.' });
    }
    try {
      const user = getAuthUser(req);
      const report = await createConcernReport({ ...parsed.data, reporterId: user?.id || null });
      return res.status(201).json({ report });
    } catch (err) {
      return safeServerError(res, err, 'Failed to log concern.');
    }
  });

  // Optional seed/reset endpoint (enabled when SEED_DEMO is active)
  app.post('/api/demo/reset', (req, res) => {
    const cfg = getConfig();
    if (!cfg.seedDemo) {
      return res.status(403).json({ error: 'Seed reset is disabled when SEED_DEMO is false.' });
    }
    const seed = req.body?.empty === true ? false : true;
    const fresh = resetDemoStore({ seed });
    return res.json({
      ok: true,
      tripsCount: fresh.trips.length,
      requestsCount: fresh.requests.length,
    });
  });

  // Serve frontend static HTML, CSS, JS
  app.use(express.static(PUBLIC_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const config = getConfig();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`ReturnRoute server running at http://localhost:${config.port}`);
    console.log(
      `AI: ${config.caimex.configured ? 'CAIMEX' : 'Automated'} | DB: ${config.supabase.configured ? 'Supabase' : 'Local'} | Maps: ${config.googleMaps.configured ? 'Google Maps' : 'Schematic'}`
    );
  });
}
