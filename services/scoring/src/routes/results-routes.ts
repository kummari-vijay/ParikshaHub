import { Router } from 'express';
import type { ResultsController } from '../controllers/results-controller.js';

export function createResultsRouter(controller: ResultsController): Router {
  const router = Router();

  router.post('/api/v1/results/publish', controller.publish);
  router.get('/api/v1/results/:candidateId', controller.lookup);

  return router;
}
