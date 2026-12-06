import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { scoringApi } from '../api/scoring.js';
import { StatusBadge } from '../components/Primitives.js';
import { VirtualList } from '../components/VirtualList.js';

interface ReviewItem {
  sheetId: string;
  candidateId: string;
  status: 'PENDING' | 'RESOLVED';
}

export default function ReviewQueuePage() {
  const [items, setItems] = useState<ReviewItem[]>([
    { sheetId: '00000000-0000-4000-8000-000000000099', candidateId: 'cand-99', status: 'PENDING' },
  ]);

  const resolveMutation = useMutation({
    mutationFn: (sheetId: string) =>
      scoringApi.resolveUnreadableSheet(
        sheetId,
        Array.from({ length: 150 }, () => 'A'),
      ),
    onSuccess: (res) => {
      setItems((prev) =>
        prev.map((it) => (it.sheetId === res.sheetId ? { ...it, status: 'RESOLVED' } : it)),
      );
    },
  });

  return (
    <section className="card">
      <h2>Unreadable Sheets Human Review Queue</h2>
      <VirtualList
        items={items}
        renderItem={(item) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>
              Sheet <code>{item.sheetId}</code> ({item.candidateId})
            </span>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <StatusBadge status={item.status} />
              {item.status === 'PENDING' && (
                <button
                  type="button"
                  className="btn"
                  disabled={resolveMutation.isPending}
                  onClick={() => resolveMutation.mutate(item.sheetId)}
                >
                  Mark Resolved
                </button>
              )}
            </div>
          </div>
        )}
      />
    </section>
  );
}
