import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSeedData } from './seed.js';
import { getConfig } from '../config.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

let memoryStore = null;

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
  } catch {
    // On read-only serverless filesystems (e.g., Vercel), keep in-memory state gracefully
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
    hasPhoto: Boolean(reqInput.hasPhoto),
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
    const rows = await supabaseFetch('delivery_requests', {
      method: 'POST',
      body: {
        id: newReq.id,
        trip_id: newReq.tripId,
        pickup_town: newReq.pickupTown,
        destination_town: newReq.destinationTown,
        pickup_area: newReq.pickupArea,
        destination_area: newReq.destinationArea,
        description: newReq.description,
        category: newReq.category,
        weight_kg: newReq.weightKg,
        dimensions: newReq.dimensions,
        deadline: newReq.deadline || null,
        handling_needs: newReq.handlingNeeds,
        assessment_badge: newReq.assessmentBadge,
        assessment_summary: newReq.assessmentSummary,
        sender_confirmed_assessment: newReq.senderConfirmedAssessment,
        handover_note: newReq.handoverNote,
        status: newReq.status,
        is_demo: false,
      },
    });
    return rows?.[0] ? mapRequestRow(rows[0]) : newReq;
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
    const rows = await supabaseFetch('delivery_requests', {
      method: 'PATCH',
      query: `?id=eq.${encodeURIComponent(requestId)}`,
      body: { status: nextStatus, updated_at: new Date().toISOString() },
    });
    return rows?.[0] ? mapRequestRow(rows[0]) : null;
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

export function resetDemoStore({ seed = true } = {}) {
  const fresh = seed ? { users: [], ...createSeedData() } : createEmptyStore();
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
