/**
 * Sustainable per-IP sliding-window rate limiter.
 * Protects AI, Google Maps, and API routes from abuse and quota exhaustion
 * without external Redis dependencies.
 */

export function createRateLimiter({ windowMs = 60_000, max = 60, name = 'api' } = {}) {
  const hits = new Map();
  const MAX_TRACKED_KEYS = 5000;

  function pruneExpired(cutoff) {
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        hits.delete(key);
      } else {
        hits.set(key, fresh);
      }
    }
  }

  // Periodic cleanup to keep memory bounded
  const cleanupInterval = setInterval(() => {
    pruneExpired(Date.now() - windowMs);
  }, windowMs);
  if (cleanupInterval.unref) cleanupInterval.unref();

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const cutoff = now - windowMs;
    if (hits.size > MAX_TRACKED_KEYS) {
      pruneExpired(cutoff);
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${name}:${ip}`;

    const recent = (hits.get(key) || []).filter((t) => t > cutoff);

    res.setHeader('X-RateLimit-Limit', String(max));

    if (recent.length >= max) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `Rate limit exceeded for ${name}. Please retry in ${retryAfterSec}s.`,
        retryAfterSeconds: retryAfterSec,
      });
    }

    recent.push(now);
    hits.set(key, recent);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    return next();
  };
}
