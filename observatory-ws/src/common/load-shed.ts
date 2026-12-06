import type { NextFunction, Request, Response } from 'express';

/**
 * Answers 503 at once when too many requests are already in progress, instead of queueing them.
 *
 * Without it, an overloaded API kept working through requests whose clients had long since given
 * up, and stayed unreachable -- /api/health included -- for about two minutes after the load
 * stopped (local load test, 2026-12-06). Refusing early keeps the backlog bounded, so the service
 * recovers as soon as the burst ends. Health checks are never refused.
 */
export function loadShed(maxInFlight: number, exemptPrefix = '/api/health') {
  let inFlight = 0;
  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (req.path.startsWith(exemptPrefix)) return next();
    if (inFlight >= maxInFlight) {
      res.setHeader('Retry-After', '5');
      res.status(503).json({
        statusCode: 503,
        message: 'The service is busy. Retry in a few seconds.',
      });
      return;
    }
    inFlight += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      inFlight -= 1;
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
  return Object.assign(middleware, { inFlight: () => inFlight });
}
