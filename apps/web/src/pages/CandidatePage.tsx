import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext.js';
import { paymentsApi } from '../api/payments.js';
import { allocationApi } from '../api/allocation.js';
import { scoringApi } from '../api/scoring.js';
import { Skeleton, StatusBadge } from '../components/Primitives.js';
import { usePolling } from '../hooks/index.js';

export default function CandidatePage() {
  const { session } = useAuth();
  const candidateId = session?.userId ?? '';
  const [idemKey] = useState(() => `exam-fee-${candidateId}-${Date.now()}`);

  const existingFeeQuery = useQuery({
    queryKey: ['exam-fee', candidateId],
    queryFn: () => paymentsApi.getApplicantExamFeeStatus(candidateId),
    enabled: Boolean(candidateId),
    staleTime: 10_000,
  });

  const payMutation = useMutation({
    mutationFn: () => paymentsApi.startExamFee(candidateId, idemKey),
  });

  const paymentId = payMutation.data?.payment.id;
  const paymentStatusQuery = useQuery({
    queryKey: ['payment-status', paymentId],
    queryFn: () => paymentsApi.getStatus(paymentId!),
    enabled: Boolean(paymentId),
    staleTime: 0,
  });

  const currentPaymentStatus =
    existingFeeQuery.data?.payment?.status ??
    paymentStatusQuery.data?.payment.status ??
    payMutation.data?.payment.status;

  usePolling(currentPaymentStatus === 'INITIATED', 1500, () => {
    void paymentStatusQuery.refetch();
  });

  const admitStatusQuery = useQuery({
    queryKey: ['admit-status', candidateId],
    queryFn: () => allocationApi.getAdmitCardStatus(candidateId),
    staleTime: 10_000,
    retry: false,
  });

  usePolling(admitStatusQuery.data?.status === 'PENDING', 3000, () => {
    void admitStatusQuery.refetch();
  });

  const resultQuery = useQuery({
    queryKey: ['candidate-result', candidateId],
    queryFn: () => scoringApi.getCandidateResult(candidateId),
    staleTime: 30_000,
    retry: false,
  });

  const isPaid = currentPaymentStatus === 'SUCCESS';

  return (
    <div>
      <h2>Candidate Portal ({candidateId})</h2>

      <section className="card">
        <h3>1. Exam Fee Payment (Rs 500)</h3>
        {existingFeeQuery.isLoading && <Skeleton />}
        {!isPaid && !existingFeeQuery.isLoading && (
          <button
            type="button"
            className="btn"
            disabled={payMutation.isPending}
            onClick={() => payMutation.mutate()}
          >
            {payMutation.isPending ? 'Processing...' : 'Pay Exam Fee'}
          </button>
        )}
        {currentPaymentStatus && (
          <p>
            Payment Status: <StatusBadge status={currentPaymentStatus} />
          </p>
        )}
        {payMutation.error && (
          <p role="alert" style={{ color: '#b91c1c' }}>
            {payMutation.error.message}
          </p>
        )}
      </section>

      <section className="card">
        <h3>2. Admit Card</h3>
        {admitStatusQuery.isLoading && <Skeleton />}
        {admitStatusQuery.data && (
          <p>
            Status: <StatusBadge status={admitStatusQuery.data.status} /> (v
            {admitStatusQuery.data.version})
          </p>
        )}
        {admitStatusQuery.error && <p>Admit card not yet generated.</p>}
      </section>

      <section className="card">
        <h3>3. Result &amp; Revision History</h3>
        {resultQuery.isLoading && <Skeleton />}
        {resultQuery.data && (
          <div>
            <p>
              Rank: <strong>{String(resultQuery.data.latest['rank'])}</strong> | Normalised Marks:{' '}
              <strong>{String(resultQuery.data.latest['normalisedMarks'])}</strong>
            </p>
            <ul>
              {resultQuery.data.history.map((h) => (
                <li key={h.id}>
                  Revision {h.revision}: {h.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {resultQuery.error && <p>Results not published yet.</p>}
      </section>
    </div>
  );
}
