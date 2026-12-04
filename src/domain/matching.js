/**
 * Pure domain logic for ranking compatible trips against a cargo assessment.
 * Never fabricates live GPS tracking, route distances, or operator verification.
 */

const CORRIDOR_STOPS = {
  'harare-bulawayo': ['harare', 'chegutu', 'kadoma', 'kwekwe', 'gweru', 'bulawayo'],
  'harare-mutare': ['harare', 'marondera', 'rusape', 'mutare'],
  'harare-masvingo': ['harare', 'chivhu', 'masvingo', 'beitbridge'],
  'harare-kariba': ['harare', 'chinhoyi', 'karoi', 'kariba'],
  'bulawayo-victoria falls': ['bulawayo', 'hwange', 'victoria falls'],
  'harare-bindura': ['harare', 'mazowe', 'bindura'],
};

function isAlongCorridor(tripOrigin, tripDest, reqPickup, reqDest) {
  const o = tripOrigin.toLowerCase();
  const d = tripDest.toLowerCase();
  const p = reqPickup.toLowerCase();
  const t = reqDest.toLowerCase();

  if (o === p && d === t) return 'exact';

  for (const stops of Object.values(CORRIDOR_STOPS)) {
    const oi = stops.indexOf(o);
    const di = stops.indexOf(d);
    const pi = stops.indexOf(p);
    const ti = stops.indexOf(t);

    if (oi !== -1 && di !== -1 && pi !== -1 && ti !== -1) {
      if (oi < di && pi < ti && oi <= pi && di >= ti) {
        return 'corridor_stop';
      }
    }
  }
  return null;
}

export function matchTrips(trips, requestInput, assessment) {
  const { pickupTown, destinationTown, weightKg, deadline } = requestInput;
  const suitableVehicles = new Set(assessment?.suitable_vehicle_types || []);
  const reqHazards = assessment?.prohibited_or_uncertain_hazards || [];

  const ranked = [];

  for (const trip of trips) {
    if (trip.status !== 'open') continue;

    const routeFit = isAlongCorridor(trip.origin, trip.destination, pickupTown, destinationTown);
    if (!routeFit) continue;

    let score = 0;
    const reasons = [];
    const warnings = [];

    // 1. Route match
    if (routeFit === 'exact') {
      score += 40;
      reasons.push(`Direct route match: ${trip.origin} to ${trip.destination}.`);
    } else {
      score += 28;
      reasons.push(`Corridor match: ${pickupTown} to ${destinationTown} lies along ${trip.origin} → ${trip.destination}.`);
    }

    // 2. Vehicle suitability
    if (suitableVehicles.size === 0 || suitableVehicles.has(trip.vehicleType)) {
      score += 30;
      reasons.push(`${trip.vehicleType} is suitable for ${assessment?.item_category || 'this cargo'}.`);
    } else {
      score += 8;
      warnings.push(`${trip.vehicleType} was not top-recommended by cargo assessment; confirm stowage with operator.`);
    }

    // 3. Capacity fit
    if (weightKg && trip.availableCapacityKg < weightKg) {
      continue; // Hard filter: insufficient weight capacity
    }
    if (weightKg) {
      const utilization = weightKg / trip.availableCapacityKg;
      if (utilization <= 0.75) {
        score += 18;
        reasons.push(`Comfortable spare capacity (${trip.availableCapacityKg} kg available vs ${weightKg} kg item).`);
      } else {
        score += 12;
        reasons.push(`Fits within remaining ${trip.availableCapacityKg} kg capacity.`);
      }
    } else {
      score += 10;
      reasons.push(`${trip.availableCapacityKg} kg spare capacity listed (confirm exact item weight at handover).`);
    }

    // 4. Deadline fit
    if (deadline) {
      const tripDate = new Date(trip.departureDate);
      const deadlineDate = new Date(deadline);
      if (!Number.isNaN(tripDate.getTime()) && !Number.isNaN(deadlineDate.getTime())) {
        if (tripDate <= deadlineDate) {
          score += 12;
          reasons.push(`Departs ${trip.departureDate} (${trip.departureWindow}), within your ${deadline} deadline.`);
        } else {
          score -= 10;
          warnings.push(`Departs ${trip.departureDate}, which is after your ${deadline} deadline.`);
        }
      }
    } else {
      score += 8;
      reasons.push(`Scheduled departure: ${trip.departureDate} (${trip.departureWindow}).`);
    }

    // 5. Hazard / restriction check
    if (reqHazards.length > 0) {
      warnings.push('Cargo assessment flagged potential hazards — operator must review before acceptance.');
    }

    ranked.push({
      trip,
      matchScore: Math.max(0, Math.min(100, score)),
      routeFit,
      reasons,
      warnings,
    });
  }

  ranked.sort((a, b) => b.matchScore - a.matchScore);
  return ranked;
}
