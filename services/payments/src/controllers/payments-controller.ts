import type { Request, Response, NextFunction } from 'express';
import { parseWithZod, z } from '@parikshahub/shared';
import type { PaymentsService } from '../services/payments-service.js';

const StartPaymentSchema = z.object({
  applicantId: z.string().uuid(),
});

const GatewayCallbackSchema = z.object({
  paymentId: z.string().uuid(),
  gatewayRef: z.string().min(1),
  status: z.enum(['SUCCESS', 'FAILED']),
  raw: z.record(z.unknown()).default({}),
});

const FileObjectionSchema = z.object({
  applicantId: z.string().uuid(),
  questionId: z.string().min(1),
});

export class PaymentsController {
  constructor(private readonly service: PaymentsService) {}

  startPayment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(StartPaymentSchema, req.body);
      const result = await this.service.startExamFeePayment({
        applicantId: body.applicantId,
        traceId: req.traceId,
      });
      res.status(result.payment.status === 'SUCCESS' ? 200 : 202).json(result);
    } catch (err) {
      next(err);
    }
  };

  gatewayCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(GatewayCallbackSchema, req.body);
      const result = await this.service.handleGatewayCallback({
        paymentId: body.paymentId,
        gatewayRef: body.gatewayRef,
        status: body.status,
        raw: body.raw ?? {},
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  paymentStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const paymentId = String(req.params['paymentId'] ?? '');
      const payment = await this.service.getPaymentStatus(paymentId);
      res.status(200).json({ payment });
    } catch (err) {
      next(err);
    }
  };

  applicantExamFeeStatus = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const applicantId = String(req.params['applicantId'] ?? '');
      const payment = await this.service.getExamFeeStatusForApplicant(applicantId);
      res.status(200).json({ payment });
    } catch (err) {
      next(err);
    }
  };

  fileObjection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parseWithZod(FileObjectionSchema, req.body);
      const result = await this.service.fileObjection({
        applicantId: body.applicantId,
        questionId: body.questionId,
        traceId: req.traceId,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  upholdObjection = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const objectionId = String(req.params['objectionId'] ?? '');
      const result = await this.service.upholdObjectionAndRefund({
        objectionId,
        traceId: req.traceId,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  refundStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const objectionId = String(req.params['objectionId'] ?? '');
      const refund = await this.service.getRefundStatus(objectionId);
      res.status(200).json({ refund });
    } catch (err) {
      next(err);
    }
  };

  reconcile = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const summary = await this.service.reconcileStuckPayments();
      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  };
}
