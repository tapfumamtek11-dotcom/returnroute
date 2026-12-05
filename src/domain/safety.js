import { z } from 'zod';

export const PROHIBITED_ITEMS = [
  'Flammable fuels, petrol, diesel, gas cylinders, or explosives',
  'Unsealed toxic chemicals, industrial acids, or restricted pesticides',
  'Illegal drugs, narcotics, firearms, ammunition, or weapons',
  'Live animals or unpermitted wildlife/agricultural quarantine goods',
  'Cash, bearer financial instruments, or unsealed high-value jewellery',
  'Stolen goods or items without lawful ownership/consignment authority',
];

export const ZIMBABWE_TOWNS = [
  'Harare',
  'Bulawayo',
  'Mutare',
  'Gweru',
  'Masvingo',
  'Kwekwe',
  'Kadoma',
  'Chinhoyi',
  'Marondera',
  'Bindura',
  'Kariba',
  'Victoria Falls',
  'Hwange',
  'Zvishavane',
  'Beitbridge',
  'Rusape',
];

export function normalizeZimbabweTown(town) {
  if (typeof town !== 'string') return null;
  const trimmed = town.trim().toLowerCase();
  if (!trimmed) return null;
  return ZIMBABWE_TOWNS.find((t) => t.toLowerCase() === trimmed) || null;
}

const ALLOWED_IMAGE_PREFIXES = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB

function hasValidImageMagicBytes(prefix, base64Part) {
  if (!base64Part || base64Part.length < 8) return false;
  let header;
  try {
    header = Buffer.from(base64Part.slice(0, 24), 'base64');
  } catch {
    return false;
  }
  if (prefix.includes('image/jpeg')) {
    return header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  }
  if (prefix.includes('image/png')) {
    return (
      header.length >= 8 &&
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    );
  }
  if (prefix.includes('image/webp')) {
    return (
      header.length >= 12 &&
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function validatePhotoDataUrl(photoDataUrl) {
  if (!photoDataUrl) return { valid: true };
  if (typeof photoDataUrl !== 'string') {
    return { valid: false, error: 'Photo must be a valid image.' };
  }
  const matchedPrefix = ALLOWED_IMAGE_PREFIXES.find((prefix) => photoDataUrl.startsWith(prefix));
  if (!matchedPrefix) {
    return { valid: false, error: 'Only JPEG, PNG, and WebP images are supported.' };
  }
  const base64Part = photoDataUrl.split(',')[1] || '';
  const approxBytes = Math.ceil((base64Part.length * 3) / 4);
  if (approxBytes > MAX_PHOTO_BYTES) {
    return { valid: false, error: 'Photo exceeds the 2 MB upload limit.' };
  }
  if (!hasValidImageMagicBytes(matchedPrefix, base64Part)) {
    return { valid: false, error: 'Photo file signature does not match a valid JPEG, PNG, or WebP image.' };
  }
  return { valid: true, approxBytes };
}

export const ConcernSchema = z.object({
  targetType: z.enum(['trip', 'request', 'general']),
  targetId: z.string().trim().max(80).optional().default(''),
  reason: z.enum([
    'prohibited_item',
    'unsafe_handling',
    'misleading_listing',
    'privacy_concern',
    'other',
  ]),
  details: z.string().trim().min(5).max(600),
});

/**
 * Strips private contact/address fields from requests when viewed in public/list contexts
 * or before acceptance. Only reveals handover details to the sender or assigned operator
 * once a request is accepted/in_transit/delivered.
 */
export function sanitizeRequestForViewer(reqItem, viewerRole) {
  const canSeeHandover =
    viewerRole === 'sender' ||
    (viewerRole === 'operator' && ['accepted', 'in_transit', 'delivered'].includes(reqItem.status));

  return {
    id: reqItem.id,
    publicRef: reqItem.publicRef || reqItem.id,
    tripId: reqItem.tripId,
    senderId: reqItem.senderId || null,
    pickupTown: reqItem.pickupTown,
    destinationTown: reqItem.destinationTown,
    pickupArea: reqItem.pickupArea,
    destinationArea: reqItem.destinationArea,
    description: reqItem.description,
    category: reqItem.category,
    weightKg: reqItem.weightKg,
    dimensions: reqItem.dimensions,
    deadline: reqItem.deadline,
    handlingNeeds: reqItem.handlingNeeds,
    hasPhoto: Boolean(reqItem.hasPhoto),
    assessmentBadge: reqItem.assessmentBadge,
    assessmentSummary: reqItem.assessmentSummary,
    senderConfirmedAssessment: reqItem.senderConfirmedAssessment,
    indicativeEstimateUsd: reqItem.indicativeEstimateUsd ?? null,
    pricingNote: reqItem.pricingNote || 'Indicative estimate only — not a final payment',
    status: reqItem.status,
    createdAt: reqItem.createdAt,
    updatedAt: reqItem.updatedAt,
    isDemo: reqItem.isDemo,
    handoverNote: canSeeHandover
      ? reqItem.handoverNote
      : 'Private handover contact & exact landmark hidden until operator accepts.',
  };
}
