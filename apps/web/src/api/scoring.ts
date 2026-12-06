import { apiRequest } from './client.js';

export interface ResultRevision {
  id: string;
  revision: number;
  reason: string;
  published_at: string;
  document: Record<string, unknown>;
}

export const scoringApi = {
  getCandidateResult(candidateId: string) {
    return apiRequest<{ latest: Record<string, unknown>; history: ResultRevision[] }>(
      'scoring',
      `/api/v1/results/${candidateId}`,
    );
  },

  listReviewQueue() {
    return apiRequest<{
      items: Array<{ sheet_id: string; candidate_id: string; status: 'PENDING' | 'RESOLVED' }>;
    }>('scoring', '/api/v1/scans/review');
  },

  resolveUnreadableSheet(sheetId: string, answers: Array<string | null>) {
    return apiRequest<{ sheetId: string; status: string }>(
      'scoring',
      `/api/v1/scans/review/${sheetId}/resolve`,
      { method: 'POST', body: { answers } },
    );
  },
};
