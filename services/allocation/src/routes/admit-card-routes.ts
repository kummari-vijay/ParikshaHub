import { Router } from 'express';
import type { AdmitCardController } from '../controllers/admit-card-controller.js';

export function createAdmitCardRouter(controller: AdmitCardController): Router {
  const router = Router();

  router.post('/api/v1/admit-cards/bulk', controller.runBulk);
  router.post('/api/v1/admit-cards/:candidateId/reissue', controller.reissue);
  router.get('/api/v1/admit-cards/:candidateId/status', controller.status);
  router.get('/api/v1/admit-cards/:candidateId/download', controller.download);
  router.get('/api/v1/admit-cards/verify', controller.verifyQr);

  return router;
}
