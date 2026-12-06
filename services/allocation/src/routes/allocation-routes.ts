import { Router } from 'express';
import type { AllocationController } from '../controllers/allocation-controller.js';

export function createAllocationRouter(controller: AllocationController): Router {
  const router = Router();

  /**
   * @openapi
   * /api/v1/allocations/run:
   *   post:
   *     summary: Run deterministic chunked centre allocation
   */
  router.get('/api/v1/candidates', controller.listCandidates);
  router.get('/api/v1/centres', controller.listCentres);
  router.post('/api/v1/allocations/run', controller.runAllocation);

  /**
   * @openapi
   * /api/v1/centres/{centreId}/cancel:
   *   post:
   *     summary: Cancel a centre and reallocate only affected candidates
   */
  router.post('/api/v1/centres/:centreId/cancel', controller.cancelCentre);

  return router;
}
