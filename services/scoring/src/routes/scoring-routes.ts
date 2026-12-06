import { Router } from 'express';
import type { ScoringController } from '../controllers/scoring-controller.js';

export function createScoringRouter(controller: ScoringController): Router {
  const router = Router();

  router.post('/api/v1/keys', controller.publishKey);
  router.post('/api/v1/scoring/sheets', controller.scoreSheet);
  router.post('/api/v1/scoring/normalise', controller.normalise);
  router.post('/api/v1/scoring/rescore-sagas/:sagaId/run', controller.runRescoreSaga);

  return router;
}
