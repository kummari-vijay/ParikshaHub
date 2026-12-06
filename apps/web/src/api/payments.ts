import { apiRequest } from './client.js';

export interface PaymentSummary {
  id: string;
  applicant_id: string;
  purpose: string;
  amount_paise: number;
  status: 'INITIATED' | 'SUCCESS' | 'FAILED';
  waived: boolean;
}

export const paymentsApi = {
  startExamFee(applicantId: string, idempotencyKey: string) {
    return apiRequest<{ payment: PaymentSummary; gatewayTimeout: boolean }>(
      'payments',
      '/api/v1/payments/start',
      {
        method: 'POST',
        body: { applicantId },
        idempotencyKey,
      },
    );
  },

  getStatus(paymentId: string) {
    return apiRequest<{ payment: PaymentSummary }>(
      'payments',
      `/api/v1/payments/${paymentId}/status`,
    );
  },

  getApplicantExamFeeStatus(applicantId: string) {
    return apiRequest<{ payment: PaymentSummary | null }>(
      'payments',
      `/api/v1/payments/applicant/${applicantId}/exam-fee`,
    );
  },
};
