import { apiRequest } from './client.js';

export interface CandidateSummaryItem {
  id: string;
  pref_district_1: string;
  needs_ground_floor: boolean;
  needs_scribe: boolean;
  fee_confirmed: boolean;
  allocation_status: string | null;
  seat_number: number | null;
}

export interface CentreSummaryItem {
  id: string;
  code: string;
  name: string;
  district: string;
  active: boolean;
  capacity: number;
  seats_taken: number;
}

export const allocationApi = {
  listCandidates() {
    return apiRequest<{ total: number; allocated: number; items: CandidateSummaryItem[] }>(
      'allocation',
      '/api/v1/candidates',
    );
  },

  listCentres() {
    return apiRequest<{ items: CentreSummaryItem[] }>('allocation', '/api/v1/centres');
  },

  runAllocation(chunkSize = 2000) {
    return apiRequest<{ runId: string; allocated: number; unallocated: number }>(
      'allocation',
      '/api/v1/allocations/run',
      { method: 'POST', body: { chunkSize } },
    );
  },

  runBulkAdmitCards(chunkSize = 1000) {
    return apiRequest<{ processed: number; created: number; completed: boolean }>(
      'allocation',
      '/api/v1/admit-cards/bulk',
      { method: 'POST', body: { chunkSize } },
    );
  },

  cancelCentre(centreId: string) {
    return apiRequest<{
      cancelledCentreId: string;
      affectedCount: number;
      reallocatedCount: number;
    }>('allocation', `/api/v1/centres/${centreId}/cancel`, { method: 'POST' });
  },

  getAdmitCardStatus(candidateId: string) {
    return apiRequest<{ status: string; version: number }>(
      'allocation',
      `/api/v1/admit-cards/${candidateId}/status`,
    );
  },

  getAdmitCardDownloadUrl(candidateId: string) {
    return apiRequest<{ url: string; version: number }>(
      'allocation',
      `/api/v1/admit-cards/${candidateId}/download`,
    );
  },
};
