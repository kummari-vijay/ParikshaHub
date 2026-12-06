import { useMutation, useQuery } from '@tanstack/react-query';
import { scoringApi } from '../api/scoring.js';
import { Skeleton, StatusBadge } from '../components/Primitives.js';
import { VirtualList } from '../components/VirtualList.js';

export default function ReviewQueuePage() {
  const queueQuery = useQuery({
    queryKey: ['review-queue'],
    queryFn: () => scoringApi.listReviewQueue(),
    staleTime: 5_000,
  });

  const resolveMutation = useMutation({
    mutationFn: (sheetId: string) =>
      scoringApi.resolveUnreadableSheet(
        sheetId,
        Array.from({ length: 150 }, () => 'A'),
      ),
    onSuccess: () => {
      void queueQuery.refetch();
    },
  });

  const items = queueQuery.data?.items ?? [];

  return (
    <section className="card">
      <h2>Unreadable Sheets Human Review Queue</h2>
      {queueQuery.isLoading && <Skeleton height={80} />}
      {queueQuery.error && (
        <p role="alert" style={{ color: '#b91c1c' }}>
          {queueQuery.error.message}
        </p>
      )}
      {!queueQuery.isLoading && (
        <VirtualList
          items={items}
          renderItem={(item) => (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                Sheet <code>{item.sheet_id}</code> ({item.candidate_id})
              </span>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <StatusBadge status={item.status} />
                {item.status === 'PENDING' && (
                  <button
                    type="button"
                    className="btn"
                    disabled={resolveMutation.isPending}
                    onClick={() => resolveMutation.mutate(item.sheet_id)}
                  >
                    Mark Resolved
                  </button>
                )}
              </div>
            </div>
          )}
        />
      )}
    </section>
  );
}
