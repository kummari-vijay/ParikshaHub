import { Router } from 'express';
import type { ScanIngestController } from '../controllers/scan-ingest-controller.js';

export function createScanIngestRouter(controller: ScanIngestController): Router {
  const router = Router();

  router.post('/api/v1/scans/uploads/init', controller.initUpload);
  router.put('/api/v1/scans/uploads/:uploadId/chunks/:chunkIndex', controller.uploadChunk);
  router.post('/api/v1/scans/uploads/:uploadId/complete', controller.completeUpload);
  router.get('/api/v1/scans/review', controller.listReviewQueue);
  router.post('/api/v1/scans/review/:sheetId/resolve', controller.resolveReview);

  return router;
}
