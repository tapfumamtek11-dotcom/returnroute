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

const ALLOWED_IMAGE_PREFIXES = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 MB

export function validatePhotoDataUrl(photoDataUrl) {
  if (!photoDataUrl) return { valid: true };
  if (typeof photoDataUrl !== 'string') {
    return { valid: false, error: 'Photo must be a valid image.' };
  }
  const hasAllowedPrefix = ALLOWED_IMAGE_PREFIXES.some((prefix) => photoDataUrl.startsWith(prefix));
  if (!hasAllowedPrefix) {
    return { valid: false, error: 'Only JPEG, PNG, and WebP images are supported.' };
  }
  const base64Part = photoDataUrl.split(',')[1] || '';
  const approxBytes = Math.ceil((base64Part.length * 3) / 4);
  if (approxBytes > MAX_PHOTO_BYTES) {
    return { valid: false, error: 'Photo exceeds the 2 MB upload limit.' };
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
