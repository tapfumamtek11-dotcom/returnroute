import { z } from 'zod';
import { getConfig } from '../config.js';
import { CAIMEX_SYSTEM_PROMPT, buildCaimexUserPrompt } from './prompt.js';

export const VEHICLE_TYPES = [
  'Sedan / Hatchback Boot',
  'Pickup Bakkie (Covered)',
  'Pickup Bakkie (Open)',
  'Panel Van / Sprinter',
  'Box Truck',
  'Intercity Coach Cargo Hold',
];

export const CargoAssessmentSchema = z.object({
  item_category: z.string().min(1).max(80),
  visible_item_count: z.number().int().nonnegative().nullable(),
  approximate_dimensions_cm: z.string().max(120).nullable(),
  handling_needs: z.array(z.string().max(120)).max(10),
  prohibited_or_uncertain_hazards: z.array(z.string().max(220)).max(10),
  suitable_vehicle_types: z.array(z.enum(VEHICLE_TYPES)).min(1).max(6),
  confidence: z.enum(['high', 'medium', 'low']),
  assumptions: z.array(z.string().max(200)).max(8),
  clarifying_questions: z.array(z.string().max(200)).min(1).max(5),
});

export const AssessRequestSchema = z.object({
  pickupTown: z.string().trim().min(2).max(60),
  destinationTown: z.string().trim().min(2).max(60),
  description: z.string().trim().min(5).max(800),
  category: z.string().trim().max(60).optional().default(''),
  dimensions: z.string().trim().max(80).optional().default(''),
  weightKg: z.union([z.number().positive().max(5000), z.null()]).optional().default(null),
  handlingNeeds: z.array(z.string().trim().max(60)).max(8).optional().default([]),
  photoDataUrl: z.string().max(3_000_000).optional().nullable().default(null),
  simulateFailure: z.boolean().optional().default(false),
});

/**
 * Deterministic demo assessment used ONLY when CAIMEX is not configured
 * or when explicitly falling back after a visible error notice.
 * Never labelled as a live CAIMEX response.
 */
export function buildDemoAssessment(input, reason, setupNote = null) {
  const desc = input.description.toLowerCase();
  const hasPhoto = Boolean(input.photoDataUrl);
  const hasDims = Boolean(input.dimensions && input.dimensions.trim().length > 0);

  let itemCategory = input.category || 'General Goods';
  const handling = new Set(input.handlingNeeds || []);
  const hazards = [];
  let vehicles = ['Pickup Bakkie (Covered)', 'Panel Van / Sprinter', 'Intercity Coach Cargo Hold'];
  let confidence = hasDims && input.weightKg ? 'medium' : 'low';

  if (/solar|battery|inverter|laptop|phone|tv|screen|electronics/.test(desc)) {
    itemCategory = 'Electronics & Solar Equipment';
    handling.add('Keep dry & weather-protected');
    handling.add('Shock-pad against road vibration');
    vehicles = ['Sedan / Hatchback Boot', 'Pickup Bakkie (Covered)', 'Panel Van / Sprinter'];
    if (/lithium|battery|acid|inverter/.test(desc)) {
      hazards.push('Batteries/power units may be subject to heat or lithium/acid transport rules — operator must inspect terminals and packaging.');
    }
  } else if (/tomato|maize|grain|produce|veg|fruit|avocado|crate/.test(desc)) {
    itemCategory = 'Agricultural Produce';
    handling.add('Ventilated stowage');
    handling.add('Avoid stacking heavy items on top');
    vehicles = ['Pickup Bakkie (Covered)', 'Pickup Bakkie (Open)', 'Panel Van / Sprinter', 'Box Truck'];
  } else if (/glass|mirror|ceramic|bottle|fragile/.test(desc)) {
    itemCategory = 'Fragile / Glassware';
    handling.add('Fragile — upright & cushioned');
    handling.add('Do not stack');
    vehicles = ['Sedan / Hatchback Boot', 'Pickup Bakkie (Covered)', 'Panel Van / Sprinter'];
  } else if (/fuel|petrol|diesel|gas|cylinder|acid|chemical|pesticide|firearm|ammunition|cash/.test(desc)) {
    itemCategory = 'Restricted / Hazardous Review';
    hazards.push('Potentially prohibited or regulated goods detected (flammables, chemicals, gas, or restricted items). Cannot be cleared in demo.');
    confidence = 'low';
  } else if (/spare|engine|tyre|tire|part|metal|pump|tool/.test(desc)) {
    itemCategory = 'Auto Parts & Hardware';
    handling.add('Secure against shifting');
    vehicles = ['Pickup Bakkie (Covered)', 'Pickup Bakkie (Open)', 'Panel Van / Sprinter', 'Box Truck'];
  }

  if (handling.size === 0) {
    handling.add('Standard dry stowage');
  }

  const assumptions = [
    hasDims
      ? `Using sender-stated dimensions (${input.dimensions.trim()}) without independent measurement.`
      : 'No exact dimensions provided; vehicle fit is estimated from item description only.',
    hasPhoto
      ? 'Photo attached in demo mode: visual inspection is NOT performed in Demo Assessment mode.'
      : 'No photo provided; assessment relies solely on text description.',
    'Advisory estimate only — sender and operator must confirm actual size, weight, and packaging at handover.',
  ];

  const questions = [
    hasDims ? 'Is the item already boxed or crated for transit?' : 'What are the approximate length, width, and height in cm?',
    input.weightKg ? `Can one person lift the ${input.weightKg} kg load, or is loading help needed?` : 'Approximately how heavy is the item in kg?',
    'Are there any spillable liquids, batteries, or fragile components inside?',
  ];

  return {
    source: 'demo',
    badge: 'Demo assessment',
    notice: reason,
    setupNote,
    assessment: CargoAssessmentSchema.parse({
      item_category: itemCategory,
      visible_item_count: null,
      approximate_dimensions_cm: hasDims ? `${input.dimensions.trim()} (sender-stated)` : null,
      handling_needs: Array.from(handling).slice(0, 8),
      prohibited_or_uncertain_hazards: hazards,
      suitable_vehicle_types: vehicles,
      confidence,
      assumptions,
      clarifying_questions: questions,
    }),
  };
}

function extractJsonFromText(rawText) {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * Calls CAIMEX server-side with timeout, bounded retries, and schema validation.
 * Supports OpenAI-compatible chat/completions or generic JSON endpoint shapes.
 */
export async function assessCargo(rawInput) {
  const parsed = AssessRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    const err = new Error('Invalid cargo assessment input.');
    err.statusCode = 400;
    err.details = parsed.error.flatten();
    throw err;
  }

  const input = parsed.data;
  const config = getConfig();

  if (input.simulateFailure) {
    return {
      ...buildDemoAssessment(
        input,
        'Simulated CAIMEX timeout/error triggered in Demo Mode. Showing explicit Demo assessment fallback instead of failing silently.'
      ),
      simulatedError: true,
      errorMessage: 'CAIMEX_SIMULATED_ERROR: Upstream AI request timed out after 12000ms.',
    };
  }

  if (!config.caimex.configured) {
    return buildDemoAssessment(
      input,
      'Deterministic Demo assessment (CAIMEX credentials not configured). Advisory only — please confirm details before booking.',
      'CAIMEX is not configured on this server (missing CAIMEX_API_URL / CAIMEX_API_KEY / CAIMEX_MODEL). Showing deterministic Demo assessment rather than a live AI response.'
    );
  }

  const userContent = input.photoDataUrl
    ? [
        { type: 'text', text: buildCaimexUserPrompt(input) },
        { type: 'image_url', image_url: { url: input.photoDataUrl } },
      ]
    : buildCaimexUserPrompt(input);

  const requestBody = {
    model: config.caimex.model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: CAIMEX_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };

  let lastError = null;

  for (let attempt = 0; attempt <= config.caimex.maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.caimex.timeoutMs);

    try {
      const response = await fetch(config.caimex.apiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.caimex.apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const isTransient = response.status >= 500 || response.status === 429;
        lastError = new Error(`CAIMEX returned HTTP ${response.status}: ${text.slice(0, 200)}`);
        if (isTransient && attempt < config.caimex.maxRetries) {
          continue;
        }
        break;
      }

      const data = await response.json();
      const rawContent =
        data?.choices?.[0]?.message?.content ??
        data?.output_text ??
        (typeof data?.assessment === 'object' ? JSON.stringify(data.assessment) : null);

      if (!rawContent) {
        lastError = new Error('CAIMEX response did not contain a structured message payload.');
        break;
      }

      const jsonObj = typeof rawContent === 'string' ? extractJsonFromText(rawContent) : rawContent;
      const validated = CargoAssessmentSchema.safeParse(jsonObj);
      if (!validated.success) {
        lastError = new Error('CAIMEX response failed schema validation.');
        break;
      }

      return {
        source: 'caimex',
        badge: 'CAIMEX AI assessment',
        notice: `Assessed via CAIMEX (${config.caimex.model}). Advisory only — please confirm details before booking.`,
        setupNote: null,
        assessment: validated.data,
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err.name === 'AbortError'
        ? new Error(`CAIMEX request timed out after ${config.caimex.timeoutMs}ms.`)
        : err;
      if (attempt < config.caimex.maxRetries) {
        continue;
      }
    }
  }

  return {
    ...buildDemoAssessment(
      input,
      `Live CAIMEX call failed (${lastError?.message || 'Unknown error'}). Showing explicit Demo assessment fallback.`
    ),
    caimexError: lastError?.message || 'Unknown CAIMEX error',
  };
}

export const ImageSuggestionSchema = z.object({
  suggestedCategory: z.string().max(80).nullable().optional(),
  suggestedPackaging: z.string().max(120).nullable().optional(),
  suggestedDescription: z.string().min(2).max(400),
  uncertainConcerns: z.array(z.string()).max(6).default([]),
  tooUnclear: z.boolean().default(false),
});

export async function suggestCargoFromImage({ photoDataUrl, currentDescription = '' } = {}) {
  const disclaimer =
    'AI suggestions are editable and never infer exact weight, dimensions, internal contents, or prohibited-item clearance.';
  if (!photoDataUrl) {
    return {
      source: 'manual',
      badge: 'No photo provided',
      isSuggestion: true,
      disclaimer,
      suggestion: {
        suggestedCategory: 'Documents & Parcels',
        suggestedPackaging: 'Please enter packaging type manually',
        suggestedDescription: currentDescription || '',
        uncertainConcerns: ['No photo supplied — manual entry required.'],
        tooUnclear: true,
      },
    };
  }

  const config = getConfig();
  if (!config.caimex.configured) {
    return {
      source: 'demo',
      badge: 'Demo AI Suggestion (CAIMEX Unconfigured)',
      isSuggestion: true,
      disclaimer,
      suggestion: {
        suggestedCategory: 'Household Goods',
        suggestedPackaging: 'Boxed / wrapped parcel (verify packaging before handover)',
        suggestedDescription: currentDescription || 'Boxed parcel from uploaded photo — please confirm contents and exact weight.',
        uncertainConcerns: [
          'Uncertain: internal contents, exact weight, and dimensions cannot be determined from a photo.',
        ],
        tooUnclear: false,
      },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.caimex.timeoutMs);
  try {
    const res = await fetch(config.caimex.apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.caimex.apiKey}`,
      },
      body: JSON.stringify({
        model: config.caimex.model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'Return JSON only with keys suggestedCategory, suggestedPackaging, suggestedDescription, uncertainConcerns (array), tooUnclear (boolean). Never infer exact weight, exact dimensions, internal contents, value, or prohibited-item clearance.',
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: `Suggest visible parcel attributes. User note: ${String(currentDescription).slice(0, 200)}` },
              { type: 'image_url', image_url: { url: photoDataUrl } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const rawMsg = json?.choices?.[0]?.message?.content ?? '{}';
    const jsonObj = typeof rawMsg === 'string' ? extractJsonFromText(rawMsg) : rawMsg;
    const parsed = ImageSuggestionSchema.safeParse(jsonObj);
    if (!parsed.success) throw new Error('Invalid AI suggestion schema');
    return {
      source: 'caimex',
      badge: `AI Suggestion (${config.caimex.model})`,
      isSuggestion: true,
      disclaimer,
      suggestion: parsed.data,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      source: 'demo_fallback',
      badge: 'Fallback Suggestion (AI Unavailable)',
      isSuggestion: true,
      disclaimer,
      error: err.name === 'AbortError' ? 'AI image suggestion timed out.' : err.message,
      suggestion: {
        suggestedCategory: 'Household Goods',
        suggestedPackaging: 'Standard parcel — verify manually',
        suggestedDescription: currentDescription || 'Parcel from photo — please review and edit description.',
        uncertainConcerns: ['AI image analysis unavailable; please enter and confirm parcel details manually.'],
        tooUnclear: true,
      },
    };
  }
}
