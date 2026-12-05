import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, PassThrough } from 'node:stream';
import { createApp } from '../src/server.js';
import { verifyAuthToken, signAuthToken } from '../src/auth/authService.js';
import { matchTrips } from '../src/domain/matching.js';
import { sanitizeRequestForViewer, validatePhotoDataUrl } from '../src/domain/safety.js';
import { assessCargo } from '../src/ai/caimexAdapter.js';
import { createSeedData } from '../src/data/seed.js';
import { createRateLimiter } from '../src/middleware/rateLimit.js';

function invokeApp(app, { method = 'GET', url = '/', body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = new Readable({
      read() {
        if (payload) this.push(payload);
        this.push(null);
      },
    });
    req.method = method;
    req.url = url;
    const socket = new PassThrough();
    socket.remoteAddress = '127.0.0.1';
    req.socket = socket;
    req.headers = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    };

    const chunks = [];
    const resHeaders = {};
    const res = {
      statusCode: 200,
      setHeader(name, val) {
        resHeaders[name.toLowerCase()] = val;
      },
      getHeader(name) {
        return resHeaders[name.toLowerCase()];
      },
      writeHead(code) {
        this.statusCode = code;
        return this;
      },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      },
      end(chunk) {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: this.statusCode, body: json, text, headers: resHeaders });
      },
    };

    app.handle(req, res, reject);
  });
}

test('matchTrips ranks corridor matches and filters overweight cargo', () => {
  const { trips } = createSeedData();
  const assessment = {
    item_category: 'Electronics & Solar Equipment',
    suitable_vehicle_types: ['Pickup Bakkie (Covered)', 'Panel Van / Sprinter'],
    prohibited_or_uncertain_hazards: [],
  };

  // Harare -> Gweru should match Harare -> Bulawayo corridor trips
  const matches = matchTrips(
    trips,
    { pickupTown: 'Harare', destinationTown: 'Gweru', weightKg: 14, deadline: '2026-12-12' },
    assessment
  );
  assert.ok(matches.length >= 2);
  assert.equal(matches[0].routeFit, 'corridor_stop');

  // Overweight item (5000 kg) should be filtered out
  const tooHeavy = matchTrips(
    trips,
    { pickupTown: 'Harare', destinationTown: 'Gweru', weightKg: 5000, deadline: '2026-12-12' },
    assessment
  );
  assert.equal(tooHeavy.length, 0);
});

test('assessCargo returns explicit Demo assessment when unconfigured or simulated failure', async () => {
  const res = await assessCargo({
    pickupTown: 'Harare',
    destinationTown: 'Mutare',
    description: '20-litre petrol jerrycan and gas cylinder',
    simulateFailure: true,
  });

  assert.equal(res.source, 'demo');
  assert.equal(res.badge, 'Demo assessment');
  assert.equal(res.simulatedError, true);
  assert.ok(res.assessment.prohibited_or_uncertain_hazards.length > 0);
});

test('sanitizeRequestForViewer hides handoverNote from operator until accepted', () => {
  const reqItem = {
    id: 'req-1',
    tripId: 'trip-1',
    pickupTown: 'Harare',
    destinationTown: 'Gweru',
    pickupArea: 'Msasa',
    destinationArea: 'CBD',
    description: 'Solar kit',
    category: 'Electronics',
    status: 'requested',
    handoverNote: 'Call 077-000-0000 at Gate 2',
  };

  const beforeAccept = sanitizeRequestForViewer(reqItem, 'operator');
  assert.ok(!beforeAccept.handoverNote.includes('Gate 2'));

  const afterAccept = sanitizeRequestForViewer({ ...reqItem, status: 'accepted' }, 'operator');
  assert.ok(afterAccept.handoverNote.includes('Gate 2'));
});

test('validatePhotoDataUrl rejects non-image payloads', () => {
  const bad = validatePhotoDataUrl('data:text/plain;base64,SGVsbG8=');
  assert.equal(bad.valid, false);
  const ok = validatePhotoDataUrl('data:image/png;base64,iVBORw0KGgo=');
  assert.equal(ok.valid, true);
});

test('API end-to-end: auth register/login, trip creation, assess, booking, and operator status lifecycle', async () => {
  const app = createApp();

  const healthRes = await invokeApp(app, { method: 'GET', url: '/api/health' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.body.ok, true);

  const resetRes = await invokeApp(app, { method: 'POST', url: '/api/demo/reset' });
  assert.equal(resetRes.status, 200);

  // Register an operator and a sender
  const opReg = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Operator One',
      email: 'op1@returnroute.co.zw',
      password: 'password123',
      role: 'operator',
    },
  });
  assert.equal(opReg.status, 201);
  assert.ok(opReg.body.token);

  const senderReg = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Sender One',
      email: 'sender1@returnroute.co.zw',
      password: 'password123',
      role: 'sender',
    },
  });
  assert.equal(senderReg.status, 201);

  // Login works
  const loginRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'sender1@returnroute.co.zw', password: 'password123' },
  });
  assert.equal(loginRes.status, 200);
  const senderToken = loginRes.body.token;

  // Unauthenticated trip creation must fail (401)
  const unauthTrip = await invokeApp(app, {
    method: 'POST',
    url: '/api/trips',
    body: {
      operatorName: 'Anon',
      origin: 'Harare',
      destination: 'Bulawayo',
      departureDate: '2026-12-15',
      departureWindow: '08:00 CAT',
      vehicleType: 'Pickup Bakkie (Covered)',
      vehicleLabel: 'Hilux',
      availableCapacityKg: 300,
      indicativePriceUsd: 20,
    },
  });
  assert.equal(unauthTrip.status, 401);

  // Authenticated operator publishes a trip
  const tripCreate = await invokeApp(app, {
    method: 'POST',
    url: '/api/trips',
    headers: { Authorization: `Bearer ${opReg.body.token}` },
    body: {
      operatorName: 'Operator One',
      origin: 'Harare',
      destination: 'Bulawayo',
      departureDate: '2026-12-15',
      departureWindow: '08:00 CAT',
      vehicleType: 'Pickup Bakkie (Covered)',
      vehicleLabel: 'Hilux Canopy',
      availableCapacityKg: 300,
      indicativePriceUsd: 20,
    },
  });
  assert.equal(tripCreate.status, 201);

  const assessRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/assess',
    body: {
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: 'Boxed solar inverter',
      weightKg: 10,
    },
  });
  assert.equal(assessRes.status, 200);
  assert.ok(assessRes.body.matches.length > 0);

  // Booking without confirmation must fail (400)
  const unconfirmedRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/requests',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: {
      tripId: assessRes.body.matches[0].trip.id,
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: 'Boxed solar inverter',
      category: 'Electronics',
      senderConfirmedAssessment: false,
    },
  });
  assert.equal(unconfirmedRes.status, 400);

  // Confirmed booking succeeds (201)
  const createRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/requests',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: {
      tripId: assessRes.body.matches[0].trip.id,
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: 'Boxed solar inverter',
      category: 'Electronics',
      weightKg: 10,
      senderConfirmedAssessment: true,
    },
  });
  assert.equal(createRes.status, 201);
  const { request } = createRes.body;
  assert.ok(request.publicRef.startsWith('RR-'));
  assert.equal(request.indicativeEstimateUsd, 20);

  // Duplicate active booking on same trip by same sender must be rejected (409)
  const dupRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/requests',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: {
      tripId: assessRes.body.matches[0].trip.id,
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: 'Boxed solar inverter',
      category: 'Electronics',
      weightKg: 10,
      senderConfirmedAssessment: true,
    },
  });
  assert.equal(dupRes.status, 409);

  // Another sender cannot see or cancel someone else's request (403)
  const otherSender = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Other Sender', email: 'other@returnroute.co.zw', password: 'password123', role: 'sender' },
  });
  const unauthCancel = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/requests/${request.id}/status`,
    headers: { Authorization: `Bearer ${otherSender.body.token}` },
    body: { status: 'cancelled' },
  });
  assert.equal(unauthCancel.status, 403);

  // Operator advances status: requested -> accepted
  const acceptRes = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/requests/${request.id}/status`,
    headers: { Authorization: `Bearer ${opReg.body.token}` },
    body: { status: 'accepted' },
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.body.request.status, 'accepted');

  // Verify capacity was reserved (300 -> 290) and is released on cancel (290 -> 300)
  const tripsBeforeCancel = await invokeApp(app, { method: 'GET', url: '/api/trips' });
  const createdTripBefore = tripsBeforeCancel.body.trips.find((t) => t.id === tripCreate.body.trip.id);
  assert.equal(createdTripBefore.availableCapacityKg, 290);

  const cancelRes = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/requests/${request.id}/status`,
    headers: { Authorization: `Bearer ${senderToken}` },
    body: { status: 'cancelled' },
  });
  assert.equal(cancelRes.status, 200);

  const tripsAfterCancel = await invokeApp(app, { method: 'GET', url: '/api/trips' });
  const createdTripAfter = tripsAfterCancel.body.trips.find((t) => t.id === tripCreate.body.trip.id);
  assert.equal(createdTripAfter.availableCapacityKg, 300);

  // Maps route endpoint returns clean schematic mode when unconfigured
  const mapRes = await invokeApp(app, {
    method: 'GET',
    url: '/api/maps/route?origin=Harare&destination=Bulawayo',
  });
  assert.equal(mapRes.status, 200);
  assert.equal(mapRes.body.mode, 'schematic');

  // Leave local store clean (empty) after test run
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: { empty: true } });
});

test('rateLimiter blocks requests above sustainable quota with 429', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, name: 'test-ai' });
  const makeRes = () => {
    const headers = {};
    return {
      statusCode: 200,
      body: null,
      setHeader(k, v) { headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; },
      headers,
    };
  };
  const req = { headers: {}, ip: '10.0.0.1' };
  let nextCount = 0;
  limiter(req, makeRes(), () => { nextCount++; });
  limiter(req, makeRes(), () => { nextCount++; });
  assert.equal(nextCount, 2);

  const blockedRes = makeRes();
  limiter(req, blockedRes, () => { nextCount++; });
  assert.equal(blockedRes.statusCode, 429);
  assert.ok(blockedRes.headers['Retry-After']);
});

test('seeded demo journey: Harare->Gweru Solar Kit matches trip-demo-101, demo accounts authenticate, and prompt-info is public without secrets', async () => {
  const app = createApp();

  const resetRes = await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.body.tripsCount, 6);

  const promptInfoRes = await invokeApp(app, { method: 'GET', url: '/api/ai/prompt-info' });
  assert.equal(promptInfoRes.status, 200);
  assert.ok(promptInfoRes.body.systemPrompt.includes('UNTRUSTED DATA'));
  assert.equal(promptInfoRes.body.provider.apiKey, undefined);

  const assessRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/assess',
    body: {
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: '2 boxed solar charge controllers and mounting brackets for a school lab.',
      weightKg: 14,
      dimensions: '45 x 35 x 25 cm',
    },
  });
  assert.equal(assessRes.status, 200);
  assert.equal(assessRes.body.badge, 'Demo assessment');
  assert.ok(assessRes.body.matches.length >= 1);
  assert.ok(assessRes.body.matches.some((m) => m.trip.id === 'trip-demo-101'));

  const senderLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: {
      email: 'demo-sender@returnroute.demo',
      password: 'demo1234',
    },
  });
  assert.equal(senderLogin.status, 200);
  assert.equal(senderLogin.body.user.role, 'sender');

  const opLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: {
      email: 'demo-operator@returnroute.demo',
      password: 'demo1234',
    },
  });
  assert.equal(opLogin.status, 200);
  assert.equal(opLogin.body.user.role, 'operator');

  const opRequests = await invokeApp(app, {
    method: 'GET',
    url: '/api/requests',
    headers: { Authorization: `Bearer ${opLogin.body.token}` },
  });
  assert.equal(opRequests.status, 200);
  assert.ok(opRequests.body.requests.some((r) => r.id === 'req-demo-201'));
});

test('security hardening: headers, restricted CORS, 8-char password policy, tampered token rejection, and single rate-limit count on maps', async () => {
  const app = createApp();

  // Security headers + untrusted origin blocked from CORS allow header
  const health = await invokeApp(app, {
    method: 'GET',
    url: '/api/health',
    headers: { Origin: 'https://untrusted.example' },
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.ok(health.headers['content-security-policy']);
  assert.equal(health.headers['access-control-allow-origin'], undefined);

  // Weak password (< 8 chars) rejected
  const weakReg = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: {
      name: 'Short Pass',
      email: 'short@returnroute.co.zw',
      password: '123456',
      role: 'sender',
    },
  });
  assert.equal(weakReg.status, 400);

  // Tampered token rejected
  assert.equal(verifyAuthToken('eyJzdWIiOiJ1c3IifQ.invalid_sig'), null);

  // Maps route applies apiLimiter once (remaining decrements by 1, not 2)
  const map1 = await invokeApp(app, { method: 'GET', url: '/api/maps/route?origin=Harare&destination=Bulawayo' });
  const map2 = await invokeApp(app, { method: 'GET', url: '/api/maps/route?origin=Harare&destination=Mutare' });
  assert.equal(map1.status, 200);
  assert.equal(map2.status, 200);
  const rem1 = Number(map1.headers['x-ratelimit-remaining']);
  const rem2 = Number(map2.headers['x-ratelimit-remaining']);
  assert.equal(rem1 - rem2, 1);
});

test('concerns validation and SEED_DEMO=false demo reset gating', async () => {
  const app = createApp();

  const badConcern = await invokeApp(app, {
    method: 'POST',
    url: '/api/concerns',
    body: { targetType: 'general', reason: 'unsafe_handling', details: '' },
  });
  assert.equal(badConcern.status, 400);

  const okConcern = await invokeApp(app, {
    method: 'POST',
    url: '/api/concerns',
    body: { targetType: 'general', reason: 'unsafe_handling', details: 'Package looked tampered at depot.' },
  });
  assert.equal(okConcern.status, 201);
  assert.equal(okConcern.body.report.status, 'logged_for_review');

  const prevSeed = process.env.SEED_DEMO;
  process.env.SEED_DEMO = 'false';
  try {
    const blockedReset = await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });
    assert.equal(blockedReset.status, 403);
  } finally {
    if (prevSeed === undefined) delete process.env.SEED_DEMO;
    else process.env.SEED_DEMO = prevSeed;
  }
});

test('Stage 03 API contracts: magic-byte photo validation, Zimbabwe town validation, and Idempotency-Key', async () => {
  // Spoofed PNG prefix with text payload must fail magic-byte verification
  const spoofedPng = validatePhotoDataUrl('data:image/png;base64,SGVsbG8gd29ybGQ=');
  assert.equal(spoofedPng.valid, false);

  const app = createApp();
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });

  const opLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-operator@returnroute.demo', password: 'demo1234' },
  });
  const opToken = opLogin.body.token;

  // Unsupported town rejected
  const badTownTrip = await invokeApp(app, {
    method: 'POST',
    url: '/api/trips',
    headers: { Authorization: `Bearer ${opToken}` },
    body: {
      operatorName: 'Tafadzwa M.',
      origin: 'Atlantis',
      destination: 'Bulawayo',
      departureDate: '2026-12-20',
      departureWindow: '08:00 CAT',
      vehicleType: 'Pickup Bakkie (Covered)',
      vehicleLabel: 'Hilux',
      availableCapacityKg: 250,
      indicativePriceUsd: 25,
    },
  });
  assert.equal(badTownTrip.status, 400);

  // Idempotency-Key prevents duplicate trip creation on retry
  const idemHeaders = { Authorization: `Bearer ${opToken}`, 'Idempotency-Key': 'trip-idem-001' };
  const tripPayload = {
    operatorName: 'Tafadzwa M.',
    origin: 'harare',
    destination: 'gweru',
    departureDate: '2026-12-20',
    departureWindow: '08:00 CAT',
    vehicleType: 'Pickup Bakkie (Covered)',
    vehicleLabel: 'Hilux',
    availableCapacityKg: 250,
    indicativePriceUsd: 25,
  };
  const firstTrip = await invokeApp(app, { method: 'POST', url: '/api/trips', headers: idemHeaders, body: tripPayload });
  const retryTrip = await invokeApp(app, { method: 'POST', url: '/api/trips', headers: idemHeaders, body: tripPayload });
  assert.equal(firstTrip.status, 201);
  assert.equal(retryTrip.status, 201);
  assert.equal(firstTrip.body.trip.id, retryTrip.body.trip.id);
  assert.equal(firstTrip.body.trip.origin, 'Harare');
  assert.equal(firstTrip.body.trip.destination, 'Gweru');
});

test('Stage 05 workflows: operator trip status update and sender delivery confirmation (POD)', async () => {
  const app = createApp();
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });

  const opLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-operator@returnroute.demo', password: 'demo1234' },
  });
  const senderLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-sender@returnroute.demo', password: 'demo1234' },
  });
  const opToken = opLogin.body.token;
  const senderToken = senderLogin.body.token;

  // Sender cannot update trip status (403)
  const senderTripPatch = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/trips/trip-demo-101/status',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: { status: 'closed' },
  });
  assert.equal(senderTripPatch.status, 403);

  // Owning operator can close a trip
  const opTripPatch = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/trips/trip-demo-102/status',
    headers: { Authorization: `Bearer ${opToken}` },
    body: { status: 'closed' },
  });
  assert.equal(opTripPatch.status, 200);
  assert.equal(opTripPatch.body.trip.status, 'closed');

  // Sender cannot confirm delivery before in_transit (req-demo-201 starts as requested)
  const earlyDeliver = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: { status: 'delivered' },
  });
  assert.equal(earlyDeliver.status, 403);

  // Operator advances req-demo-201: requested -> accepted -> in_transit
  const acc = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${opToken}` },
    body: { status: 'accepted' },
  });
  assert.equal(acc.status, 200);
  const trn = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${opToken}` },
    body: { status: 'in_transit' },
  });
  assert.equal(trn.status, 200);

  // Sender confirms delivery received
  const pod = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${senderToken}` },
    body: { status: 'delivered' },
  });
  assert.equal(pod.status, 200);
  assert.equal(pod.body.request.status, 'delivered');
});

test('Stage 07-08 hardening: live CAIMEX auth guard, request photo magic-byte check, and scoped GET /api/concerns', async () => {
  const app = createApp();
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });

  // Live CAIMEX mode requires authentication on POST /api/assess
  const prevUrl = process.env.CAIMEX_API_URL;
  const prevKey = process.env.CAIMEX_API_KEY;
  const prevModel = process.env.CAIMEX_MODEL;
  process.env.CAIMEX_API_URL = 'https://caimex.invalid/v1/chat/completions';
  process.env.CAIMEX_API_KEY = 'test-key-placeholder';
  process.env.CAIMEX_MODEL = 'caimex-test-model';
  try {
    const unauthAssess = await invokeApp(app, {
      method: 'POST',
      url: '/api/assess',
      body: { pickupTown: 'Harare', destinationTown: 'Gweru', description: 'Boxed inverter unit' },
    });
    assert.equal(unauthAssess.status, 401);
  } finally {
    if (prevUrl === undefined) delete process.env.CAIMEX_API_URL;
    else process.env.CAIMEX_API_URL = prevUrl;
    if (prevKey === undefined) delete process.env.CAIMEX_API_KEY;
    else process.env.CAIMEX_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.CAIMEX_MODEL;
    else process.env.CAIMEX_MODEL = prevModel;
  }

  const senderLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-sender@returnroute.demo', password: 'demo1234' },
  });
  const opLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-operator@returnroute.demo', password: 'demo1234' },
  });

  // Spoofed photoDataUrl rejected on POST /api/requests
  const badPhotoReq = await invokeApp(app, {
    method: 'POST',
    url: '/api/requests',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
    body: {
      tripId: 'trip-demo-101',
      pickupTown: 'Harare',
      destinationTown: 'Gweru',
      description: 'Solar controller kit',
      category: 'Electronics',
      weightKg: 10,
      photoDataUrl: 'data:image/jpeg;base64,SGVsbG8=',
      senderConfirmedAssessment: true,
    },
  });
  assert.equal(badPhotoReq.status, 400);

  // Scoped GET /api/concerns returns only the reporter's own reports
  const c1 = await invokeApp(app, {
    method: 'POST',
    url: '/api/concerns',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
    body: {
      targetType: 'trip',
      targetId: 'trip-demo-101',
      reason: 'unsafe_handling',
      details: 'Sender reported packaging question.',
    },
  });
  assert.equal(c1.status, 201);
  assert.equal(c1.body.report.targetId, 'trip-demo-101');

  const senderConcerns = await invokeApp(app, {
    method: 'GET',
    url: '/api/concerns',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
  });
  assert.equal(senderConcerns.status, 200);
  assert.ok(senderConcerns.body.reports.some((r) => r.id === c1.body.report.id));

  const opConcerns = await invokeApp(app, {
    method: 'GET',
    url: '/api/concerns',
    headers: { Authorization: `Bearer ${opLogin.body.token}` },
  });
  assert.equal(opConcerns.status, 200);
  assert.equal(opConcerns.body.reports.some((r) => r.id === c1.body.report.id), false);
});

test('Stage 09-10: operator ledger RBAC + honest BLOCKED payment status and scoped notifications', async () => {
  const app = createApp();
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });

  const senderLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-sender@returnroute.demo', password: 'demo1234' },
  });
  const opLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-operator@returnroute.demo', password: 'demo1234' },
  });

  // Sender blocked from operator ledger (403)
  const senderLedger = await invokeApp(app, {
    method: 'GET',
    url: '/api/operator/ledger',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
  });
  assert.equal(senderLedger.status, 403);

  // Operator receives honest indicative ledger + BLOCKED_UNCONFIGURED gateway notice
  const opLedger = await invokeApp(app, {
    method: 'GET',
    url: '/api/operator/ledger',
    headers: { Authorization: `Bearer ${opLogin.body.token}` },
  });
  assert.equal(opLedger.status, 200);
  assert.equal(opLedger.body.paymentGateway.configured, false);
  assert.equal(opLedger.body.paymentGateway.status, 'BLOCKED_UNCONFIGURED');
  assert.ok(opLedger.body.summary.openTripsCount >= 1);

  // Scoped notifications for sender
  const senderNotifs = await invokeApp(app, {
    method: 'GET',
    url: '/api/notifications',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
  });
  assert.equal(senderNotifs.status, 200);
  assert.ok(Array.isArray(senderNotifs.body.notifications));
  assert.equal(senderNotifs.body.externalChannels.email, false);
});

test('Stage 12 edge cases: invalid status transitions, cross-operator isolation, and production AUTH_SECRET guard', async () => {
  const app = createApp();
  await invokeApp(app, { method: 'POST', url: '/api/demo/reset', body: {} });

  // Production mode must throw if AUTH_SECRET is unset
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.AUTH_SECRET;
  process.env.NODE_ENV = 'production';
  delete process.env.AUTH_SECRET;
  try {
    assert.throws(
      () => signAuthToken({ id: 'u1', email: 'u1@test.zw', name: 'U1', role: 'sender' }),
      /AUTH_SECRET must be configured/
    );
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevSecret !== undefined) process.env.AUTH_SECRET = prevSecret;
  }

  // Register two independent operators
  const op1 = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Op One', email: 'op1-iso@returnroute.co.zw', password: 'password123', role: 'operator' },
  });
  const op2 = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/register',
    body: { name: 'Op Two', email: 'op2-iso@returnroute.co.zw', password: 'password123', role: 'operator' },
  });

  const tripRes = await invokeApp(app, {
    method: 'POST',
    url: '/api/trips',
    headers: { Authorization: `Bearer ${op1.body.token}` },
    body: {
      operatorName: 'Op One',
      origin: 'Harare',
      destination: 'Mutare',
      departureDate: '2026-12-22',
      departureWindow: '07:00 CAT',
      vehicleType: 'Panel Van / Sprinter',
      vehicleLabel: 'Sprinter',
      availableCapacityKg: 500,
      indicativePriceUsd: 30,
    },
  });
  assert.equal(tripRes.status, 201);

  // Op2 cannot update Op1's trip status (403)
  const crossTrip = await invokeApp(app, {
    method: 'PATCH',
    url: `/api/trips/${tripRes.body.trip.id}/status`,
    headers: { Authorization: `Bearer ${op2.body.token}` },
    body: { status: 'closed' },
  });
  assert.equal(crossTrip.status, 403);

  // Delivered request cannot transition to cancelled (400)
  const senderLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-sender@returnroute.demo', password: 'demo1234' },
  });
  const opDemoLogin = await invokeApp(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { email: 'demo-operator@returnroute.demo', password: 'demo1234' },
  });
  await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${opDemoLogin.body.token}` },
    body: { status: 'accepted' },
  });
  await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${opDemoLogin.body.token}` },
    body: { status: 'in_transit' },
  });
  await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
    body: { status: 'delivered' },
  });
  const invalidCancel = await invokeApp(app, {
    method: 'PATCH',
    url: '/api/requests/req-demo-201/status',
    headers: { Authorization: `Bearer ${senderLogin.body.token}` },
    body: { status: 'cancelled' },
  });
  assert.equal(invalidCancel.status, 400);
});
