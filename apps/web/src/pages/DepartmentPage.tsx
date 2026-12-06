import { useState } from 'react';
import { DataTable } from '../components/VirtualList.js';
import { Pagination, StatusBadge } from '../components/Primitives.js';

interface DeptNotification {
  id: string;
  revision: number;
  status: string;
  selectedCount: number;
}

export default function DepartmentPage() {
  const [page, setPage] = useState(1);
  const rows: DeptNotification[] = [
    { id: 'deliv-1', revision: 1, status: 'DELIVERED', selectedCount: 1200 },
  ];

  return (
    <section className="card">
      <h2>Department Notifications &amp; Revisions</h2>
      <DataTable
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: 'rev', header: 'Revision', render: (r) => `v${r.revision}` },
          { key: 'count', header: 'Selected', render: (r) => r.selectedCount },
          { key: 'status', header: 'Delivery', render: (r) => <StatusBadge status={r.status} /> },
        ]}
      />
      <div style={{ marginTop: '0.75rem' }}>
        <Pagination
          page={page}
          hasNext={false}
          onPrev={() => setPage((p) => Math.max(1, p - 1))}
          onNext={() => setPage((p) => p + 1)}
        />
      </div>
    </section>
  );
}
