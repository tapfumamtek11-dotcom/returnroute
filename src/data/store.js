import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSeedData } from './seed.js';
import { getConfig } from '../config.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

let memoryStore = null;
let warnedReadOnlyFs = false;

function createEmptyStore() {
  return { users: [], trips: [], requests: [], concerns: [] };
}

function loadLocalStore() {
  if (memoryStore) return memoryStore;
  const config = getConfig();
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const isEmpty =
        (!parsed.trips || parsed.trips.length === 0) &&
        (!parsed.users || parsed.users.length === 0) &&
        (!parsed.requests || parsed.requests.length === 0);
      if (!isEmpty || !config.seedDemo) {
        memoryStore = parsed;
        return memoryStore;
      }
    }
  } catch {
    // Fallback to fresh store if unreadable
  }
  memoryStore = config.seedDemo ? createSeedData() : createEmptyStore();
  saveLocalStore(memoryStore);
  return memoryStore;
}

function saveLocalStore(store) {
  memoryStore = store;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    // On read-only serverless filesystems (e.g., Vercel), keep in-memory state gracefully
    if (!warnedReadOnlyFs) {
      warnedReadOnlyFs = true;
      console.warn('Local store disk persistence unavailable; using in-memory store:', err.message);
    }
  }
}

async function supabaseFetch(table, options = {}) {
  const config = getConfig();
  const url = `${config.supabase.url}/rest/v1/${table}${options.query || ''}`;
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      apikey: config.supabase.serviceRoleKey,
      Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
      'Content-Type': 'application/json',
      Prefer: options.prefer || 'return=representation',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase error (${res.status}): ${errText.slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

function mapTripRow(r) {
  return {
    id: r.id,
    operatorId: r.operator_id || null,
    operatorName: r.operator_name,
    operatorBadge: r.is_demo ? 'Independent Operator' : 'Registered Operator',
    origin: r.origin,
    destination: r.destination,
    stops: r.stops || [],
    departureDate: r.departure_date,
    departureWindow: r.departure_window,
    vehicleType: r.vehicle_type,
    vehicleLabel: r.vehicle_label,
    availableCapacityKg: Number(r.available_capacity_kg),
    cargoRestrictions: r.cargo_restrictions,
    indicativePriceUsd: Number(r.indicative_price_usd),
    priceNote: 'Indicative estimate',
    status: r.status,
    isDemo: Boolean(r.is_demo),
    createdAt: r.created_at,
  };
}

function mapRequestRow(r) {
  return {
    id: r.id,
    publicRef: r.public_ref || r.id,
    tripId: r.trip_id,
    senderId: r.sender_id || null,
    pickupTown: r.pickup_town,
    destinationTown: r.destination_town,
    pickupArea: r.pickup_area,
    destinationArea: r.destination_area,
    description: r.description,
    category: r.category,
    weightKg: r.weight_kg !== null ? Number(r.weight_kg) : null,
    dimensions: r.dimensions || '',
    deadline: r.deadline || '',
    handlingNeeds: r.handling_needs || [],
    hasPhoto: Boolean(r.photo_object_path),
    assessmentBadge: r.assessment_badge,
    assessmentSummary: r.assessment_summary,
    senderConfirmedAssessment: Boolean(r.sender_confirmed_assessment),
    indicativeEstimateUsd: r.indicative_estimate_usd !== null && r.indicative_estimate_usd !== undefined
      ? Number(r.indicative_estimate_usd)
      : null,
    handoverNote: r.handover_note || '',
    status: r.status,
    isDemo: Boolean(r.is_demo),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getTrips() {
  const config = getConfig();
  if (config.supabase.configured) {
    try {
      const rows = await supabaseFetch('trips', { query: '?select=*&order=departure_date.asc' });
      return rows.map(mapTripRow);
    } catch (err) {
      console.warn('Supabase getTrips failed, falling back to local store:', err.message);
    }
  }
  return loadLocalStore().trips;
}

export async function createTrip(tripInput) {
  const newTrip = {
    id: `trip_${crypto.randomBytes(6).toString('hex')}`,
    operatorId: tripInput.operatorId || null,
    operatorName: tripInput.operatorName,
    operatorBadge: 'Independent Operator',
    origin: tripInput.origin,
    destination: tripInput.destination,
    stops: tripInput.stops || [],
    departureDate: tripInput.departureDate,
    departureWindow: tripInput.departureWindow,
    vehicleType: tripInput.vehicleType,
    vehicleLabel: tripInput.vehicleLabel,
    availableCapacityKg: tripInput.availableCapacityKg,
    cargoRestrictions: tripInput.cargoRestrictions || 'Standard dry goods only.',
    indicativePriceUsd: tripInput.indicativePriceUsd,
    priceNote: 'Indicative estimate',
    status: 'open',
    isDemo: false,
    createdAt: new Date().toISOString(),
  };

  const config = getConfig();
  if (config.supabase.configured) {
    const rows = await supabaseFetch('trips', {
      method: 'POST',
      body: {
        id: newTrip.id,
        operator_id: newTrip.operatorId,
        operator_name: newTrip.operatorName,
        origin: newTrip.origin,
        destination: newTrip.destination,
        stops: newTrip.stops,
        departure_date: newTrip.departureDate,
        departure_window: newTrip.departureWindow,
        vehicle_type: newTrip.vehicleType,
        vehicle_label: newTrip.vehicleLabel,
        available_capacity_kg: newTrip.availableCapacityKg,
        cargo_restrictions: newTrip.cargoRestrictions,
        indicative_price_usd: newTrip.indicativePriceUsd,
        status: newTrip.status,
        is_demo: false,
      },
    });
    return rows?.[0] ? mapTripRow(rows[0]) : newTrip;
  }

  const store = loadLocalStore();
  store.trips.unshift(newTrip);
  saveLocalStore(store);
  return newTrip;
}

export async function updateTripStatus(tripId, nextStatus) {
  const config = getConfig();
  if (config.supabase.configured) {
    const rows = await supabaseFetch('trips', {
      method: 'PATCH',
      query: `?id=eq.${encodeURIComponent(tripId)}`,
      body: { status: nextStatus },
    });
    return rows?.[0] ? mapTripRow(rows[0]) : null;
  }

  const store = loadLocalStore();
  const idx = store.trips.findIndex((t) => t.id === tripId);
  if (idx === -1) return null;
  store.trips[idx] = {
    ...store.trips[idx],
    status: nextStatus,
  };
  saveLocalStore(store);
  return store.trips[idx];
}

export async function getRequests() {
  const config = getConfig();
  if (config.supabase.configured) {
    try {
      const rows = await supabaseFetch('delivery_requests', { query: '?select=*&order=created_at.desc' });
      return rows.map(mapRequestRow);
    } catch (err) {
      console.warn('Supabase getRequests failed, falling back to local store:', err.message);
    }
  }
  return loadLocalStore().requests;
}

export async function uploadCargoPhoto({ photoDataUrl, ownerId }) {
  if (!photoDataUrl) return { objectPath: null, stored: false };
  const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(photoDataUrl);
  if (!match) return { objectPath: null, stored: false };

  const mime = match[1];
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[2], 'base64');
  const config = getConfig();
  if (!config.supabase.configured) {
    return { objectPath: null, stored: false };
  }

  const safeOwner = String(ownerId || 'anon').replace(/[^a-zA-Z0-9_-]/g, '');
  const objectPath = `${safeOwner}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const bucket = config.supabase.storageBucket || 'cargo-photos';
  const uploadUrl = `${config.supabase.url}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`;
  const res = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      apikey: config.supabase.serviceRoleKey,
      Authorization: `Bearer ${config.supabase.serviceRoleKey}`,
      'Content-Type': mime,
      'x-upsert': 'false',
    },
    body: buffer,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (${res.status}): ${errText.slice(0, 160)}`);
  }
  return { objectPath, stored: true };
}

export async function createDeliveryRequest(reqInput) {
  const now = new Date().toISOString();
  const weightToReserve = reqInput.weightKg ? Number(reqInput.weightKg) : 0;
  const newReq = {
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    publicRef: `RR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    tripId: reqInput.tripId,
    senderId: reqInput.senderId || null,
    pickupTown: reqInput.pickupTown,
    destinationTown: reqInput.destinationTown,
    pickupArea: reqInput.pickupArea || `${reqInput.pickupTown} (Area only)`,
    destinationArea: reqInput.destinationArea || `${reqInput.destinationTown} (Area only)`,
    description: reqInput.description,
    category: reqInput.category,
    weightKg: reqInput.weightKg ?? null,
    dimensions: reqInput.dimensions || '',
    deadline: reqInput.deadline || '',
    handlingNeeds: reqInput.handlingNeeds || [],
    hasPhoto: Boolean(reqInput.hasPhoto || reqInput.photoObjectPath),
    photoObjectPath: reqInput.photoObjectPath || null,
    assessmentBadge: reqInput.assessmentBadge || 'Automated assessment',
    assessmentSummary: reqInput.assessmentSummary || null,
    senderConfirmedAssessment: Boolean(reqInput.senderConfirmedAssessment),
    indicativeEstimateUsd: reqInput.indicativeEstimateUsd ?? null,
    pricingNote: 'Indicative estimate only — not a final payment',
    handoverNote: reqInput.handoverNote || 'Coordinate at agreed area landmark upon acceptance.',
    status: 'requested',
    isDemo: false,
    createdAt: now,
    updatedAt: now,
  };

  const config = getConfig();
  if (config.supabase.configured) {
    try {
      const row = await supabaseFetch('rpc/create_delivery_request_atomic', {
        method: 'POST',
        body: {
          p_id: newReq.id,
          p_public_ref: newReq.publicRef,
          p_trip_id: newReq.tripId,
          p_sender_id: newReq.senderId,
          p_pickup_town: newReq.pickupTown,
          p_destination_town: newReq.destinationTown,
          p_pickup_area: newReq.pickupArea,
          p_destination_area: newReq.destinationArea,
          p_description: newReq.description,
          p_category: newReq.category,
          p_weight_kg: newReq.weightKg,
          p_dimensions: newReq.dimensions,
          p_deadline: newReq.deadline || null,
          p_handling_needs: newReq.handlingNeeds,
          p_assessment_badge: newReq.assessmentBadge,
          p_assessment_summary: newReq.assessmentSummary,
          p_sender_confirmed: newReq.senderConfirmedAssessment,
          p_indicative_estimate_usd: newReq.indicativeEstimateUsd,
          p_handover_note: newReq.handoverNote,
        },
      });
      if (row && reqInput.photoObjectPath) {
        await supabaseFetch('delivery_requests', {
          method: 'PATCH',
          query: `?id=eq.${encodeURIComponent(newReq.id)}`,
          body: { photo_object_path: reqInput.photoObjectPath },
        }).catch(() => {});
        row.photo_object_path = reqInput.photoObjectPath;
      }
      return row ? mapRequestRow(row) : newReq;
    } catch (err) {
      const msg = err.message || '';
      if (msg.includes('DUPLICATE_REQUEST:')) {
        const dupErr = new Error(msg.split('DUPLICATE_REQUEST:')[1]);
        dupErr.statusCode = 409;
        throw dupErr;
      }
      if (msg.includes('TRIP_UNAVAILABLE:')) {
        const tripErr = new Error(msg.split('TRIP_UNAVAILABLE:')[1]);
        tripErr.statusCode = 404;
        throw tripErr;
      }
      if (msg.includes('CAPACITY_EXCEEDED:')) {
        const capErr = new Error(msg.split('CAPACITY_EXCEEDED:')[1]);
        capErr.statusCode = 400;
        throw capErr;
      }
      throw err;
    }
  }

  const store = loadLocalStore();

  // Duplicate active request guard (same sender + same trip)
  const dup = store.requests.find(
    (r) =>
      r.tripId === newReq.tripId &&
      r.senderId === newReq.senderId &&
      ['requested', 'accepted', 'in_transit'].includes(r.status)
  );
  if (dup) {
    const err = new Error(`You already have an active request (${dup.publicRef || dup.id}) for this trip.`);
    err.statusCode = 409;
    throw err;
  }

  // Atomic capacity check & reservation
  const tripIdx = store.trips.findIndex((t) => t.id === newReq.tripId && t.status === 'open');
  if (tripIdx === -1) {
    const err = new Error('Selected trip is no longer available.');
    err.statusCode = 404;
    throw err;
  }
  const trip = store.trips[tripIdx];
  if (weightToReserve > trip.availableCapacityKg) {
    const err = new Error(
      `Item weight (${weightToReserve} kg) exceeds remaining trip capacity (${trip.availableCapacityKg} kg).`
    );
    err.statusCode = 400;
    throw err;
  }
  if (weightToReserve > 0) {
    store.trips[tripIdx] = {
      ...trip,
      availableCapacityKg: Math.max(0, Number((trip.availableCapacityKg - weightToReserve).toFixed(2))),
    };
  }

  store.requests.unshift(newReq);
  saveLocalStore(store);
  return newReq;
}

export async function updateRequestStatus(requestId, nextStatus) {
  const config = getConfig();
  if (config.supabase.configured) {
    const row = await supabaseFetch('rpc/update_delivery_request_status_atomic', {
      method: 'POST',
      body: {
        p_request_id: requestId,
        p_next_status: nextStatus,
      },
    });
    return row ? mapRequestRow(row) : null;
  }

  const store = loadLocalStore();
  const idx = store.requests.findIndex((r) => r.id === requestId);
  if (idx === -1) return null;

  const prev = store.requests[idx];
  const wasActive = ['requested', 'accepted', 'in_transit'].includes(prev.status);
  if (wasActive && nextStatus === 'cancelled' && prev.weightKg) {
    const tripIdx = store.trips.findIndex((t) => t.id === prev.tripId);
    if (tripIdx !== -1) {
      store.trips[tripIdx] = {
        ...store.trips[tripIdx],
        availableCapacityKg: Number((store.trips[tripIdx].availableCapacityKg + Number(prev.weightKg)).toFixed(2)),
      };
    }
  }

  store.requests[idx] = {
    ...prev,
    status: nextStatus,
    updatedAt: new Date().toISOString(),
  };
  saveLocalStore(store);
  return store.requests[idx];
}

export async function createConcernReport(concernInput) {
  const report = {
    id: `concern-${Date.now()}`,
    ...concernInput,
    status: 'logged_for_review',
    createdAt: new Date().toISOString(),
  };

  const config = getConfig();
  if (config.supabase.configured) {
    await supabaseFetch('concern_reports', {
      method: 'POST',
      body: {
        id: report.id,
        reporter_id: report.reporterId || null,
        target_type: report.targetType,
        target_id: report.targetId || '',
        reason: report.reason,
        details: report.details,
        status: report.status,
      },
    });
    return report;
  }

  const store = loadLocalStore();
  store.concerns.unshift(report);
  saveLocalStore(store);
  return report;
}

export async function getConcernsByReporter(reporterId) {
  if (!reporterId) return [];
  const config = getConfig();
  if (config.supabase.configured) {
    try {
      const rows = await supabaseFetch('concern_reports', {
        query: `?reporter_id=eq.${encodeURIComponent(reporterId)}&order=created_at.desc`,
      });
      return (rows || []).map((r) => ({
        id: r.id,
        reporterId: r.reporter_id,
        targetType: r.target_type,
        targetId: r.target_id || '',
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.created_at,
      }));
    } catch (err) {
      console.warn('Supabase getConcernsByReporter failed, falling back to local store:', err.message);
    }
  }
  const store = loadLocalStore();
  return (store.concerns || []).filter((c) => c.reporterId === reporterId);
}

export function resetDemoStore({ seed = true } = {}) {
  const fresh = seed ? createSeedData() : createEmptyStore();
  saveLocalStore(fresh);
  return fresh;
}

export async function findUserByEmail(email) {
  const normalized = email.toLowerCase();
  const config = getConfig();
  if (config.supabase.configured) {
    try {
      const rows = await supabaseFetch('app_users', {
        query: `?email=eq.${encodeURIComponent(normalized)}&limit=1`,
      });
      if (rows?.[0]) {
        const r = rows[0];
        return {
          id: r.id,
          name: r.name,
          email: r.email,
          passwordHash: r.password_hash,
          role: r.role,
          createdAt: r.created_at,
        };
      }
      return null;
    } catch (err) {
      console.warn('Supabase findUserByEmail failed, falling back to local store:', err.message);
    }
  }
  const store = loadLocalStore();
  if (!Array.isArray(store.users)) store.users = [];
  return store.users.find((u) => u.email === normalized) || null;
}

export async function createUserRecord({ name, email, passwordHash, role }) {
  const user = {
    id: `usr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    email: email.toLowerCase(),
    passwordHash,
    role,
    createdAt: new Date().toISOString(),
  };

  const config = getConfig();
  if (config.supabase.configured) {
    await supabaseFetch('app_users', {
      method: 'POST',
      body: {
        id: user.id,
        name: user.name,
        email: user.email,
        password_hash: user.passwordHash,
        role: user.role,
      },
    });
    return user;
  }

  const store = loadLocalStore();
  if (!Array.isArray(store.users)) store.users = [];
  store.users.push(user);
  saveLocalStore(store);
  return user;
}
