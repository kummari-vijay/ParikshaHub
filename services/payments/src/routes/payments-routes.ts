import { Router } from 'express';
import { createIdempotencyMiddleware, type Clock, type SqlExecutor } from '@parikshahub/shared';
import type { PaymentsController } from '../controllers/payments-controller.js';

export function createPaymentsRouter(
  controller: PaymentsController,
  db: SqlExecutor,
  clock: Clock,
): Router {
  const router = Router();
  const idempotency = createIdempotencyMiddleware(db, clock);

  /**
   * @openapi
   * /api/v1/payments/start:
   *   post:
   *     summary: Start exam fee payment (Rs 500, or Rs 0 if fee waiver eligible)
   *     parameters:
   *       - in: header
   *         name: Idempotency-Key
   *         schema: { type: string }
   *     responses:
   *       200: { description: Waived payment immediately succeeded }
   *       202: { description: Payment initiated at gateway }
   */
  router.post('/api/v1/payments/start', idempotency, controller.startPayment);

  /**
   * @openapi
   * /api/v1/payments/callback:
   *   post:
   *     summary: Receive gateway callback (idempotent; duplicate/late callbacks are safe no-ops)
   */
  router.post('/api/v1/payments/callback', controller.gatewayCallback);

  /**
   * @openapi
   * /api/v1/payments/{paymentId}/status:
   *   get:
   *     summary: Query payment status
   */
  router.get('/api/v1/payments/:paymentId/status', controller.paymentStatus);
  router.get('/api/v1/payments/applicant/:applicantId/exam-fee', controller.applicantExamFeeStatus);

  /**
   * @openapi
   * /api/v1/objections:
   *   post:
   *     summary: File a question objection and pay Rs 100 objection fee
   */
  router.post('/api/v1/objections', idempotency, controller.fileObjection);

  /**
   * @openapi
   * /api/v1/objections/{objectionId}/uphold:
   *   post:
   *     summary: Uphold an objection and issue a single refund
   */
  router.post('/api/v1/objections/:objectionId/uphold', controller.upholdObjection);

  /**
   * @openapi
   * /api/v1/refunds/{objectionId}:
   *   get:
   *     summary: Get refund status for an objection
   */
  router.get('/api/v1/refunds/:objectionId', controller.refundStatus);

  /**
   * @openapi
   * /api/v1/payments/reconcile:
   *   post:
   *     summary: Trigger reconciliation of stuck INITIATED payments
   */
  router.post('/api/v1/payments/reconcile', controller.reconcile);

  return router;
}
