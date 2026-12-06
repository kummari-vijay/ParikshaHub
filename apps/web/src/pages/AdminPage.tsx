import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { allocationApi } from '../api/allocation.js';
import { FormField, StatusBadge } from '../components/Primitives.js';
import { VirtualList } from '../components/VirtualList.js';
import { useDebounce } from '../hooks/index.js';

export default function AdminPage() {
  const [centreId, setCentreId] = useState('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 200);

  const candidatesQuery = useQuery({
    queryKey: ['admin-candidates'],
    queryFn: () => allocationApi.listCandidates(),
    staleTime: 5_000,
  });

  const allocMutation = useMutation({
    mutationFn: () => allocationApi.runAllocation(2000),
    onSuccess: () => {
      void candidatesQuery.refetch();
    },
  });

  const bulkAdmitMutation = useMutation({
    mutationFn: () => allocationApi.runBulkAdmitCards(1000),
  });

  const cancelMutation = useMutation({
    mutationFn: () => allocationApi.cancelCentre(centreId),
    onSuccess: () => {
      void candidatesQuery.refetch();
    },
  });

  const demoCentres = useMemo(
    () =>
      Array.from({ length: 450 }, (_, i) => ({
        id: `centre-${i + 1}`,
        code: `C${String(i + 1).padStart(4, '0')}`,
        district: `DIST-${String((i % 30) + 1).padStart(2, '0')}`,
        status: 'ACTIVE',
      })).filter((c) => c.code.toLowerCase().includes(debouncedSearch.toLowerCase())),
    [debouncedSearch],
  );

  return (
    <div>
      <h2>Board Admin Console</h2>

      <section className="card">
        <h3>Centre Allocation &amp; Admit Cards</h3>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={allocMutation.isPending}
            onClick={() => allocMutation.mutate()}
          >
            {allocMutation.isPending ? 'Running...' : 'Run Deterministic Allocation'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={bulkAdmitMutation.isPending}
            onClick={() => bulkAdmitMutation.mutate()}
          >
            {bulkAdmitMutation.isPending ? 'Generating...' : 'Generate Bulk Admit Cards'}
          </button>
        </div>
        {allocMutation.data && (
          <p>
            Allocated: {allocMutation.data.allocated} | Unallocated: {allocMutation.data.unallocated}
          </p>
        )}
        {bulkAdmitMutation.data && (
          <p>
            Admit Cards Processed: {bulkAdmitMutation.data.processed} (Created:{' '}
            {bulkAdmitMutation.data.created})
          </p>
        )}
      </section>

      <section className="card">
        <h3>Cancel Centre &amp; Reallocate Affected (Scenario 3)</h3>
        <FormField id="cancel-centre-id" label="Select Active Centre">
          <select
            id="cancel-centre-id"
            value={centreId}
            onChange={(e) => setCentreId(e.target.value)}
            style={{ padding: '0.4rem', width: '100%' }}
          >
            <option value="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa">
              C0001 — Saptagiri Govt College (DIST-01)
            </option>
            <option value="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb">
              C0002 — Saptagiri Polytechnic (DIST-02)
            </option>
          </select>
        </FormField>
        <button
          type="button"
          className="btn"
          disabled={!centreId || cancelMutation.isPending}
          onClick={() => cancelMutation.mutate()}
        >
          Cancel &amp; Reallocate Affected
        </button>
        {cancelMutation.data && (
          <p>
            Affected: {cancelMutation.data.affectedCount} | Reallocated:{' '}
            {cancelMutation.data.reallocatedCount}
          </p>
        )}
      </section>

      <section className="card">
        <h3>
          Candidates ({candidatesQuery.data?.total ?? 0} Total |{' '}
          {candidatesQuery.data?.allocated ?? 0} Allocated)
        </h3>
        <VirtualList
          height={200}
          items={candidatesQuery.data?.items ?? []}
          renderItem={(cand) => (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>
                <code>{cand.id}</code> ({cand.pref_district_1})
                {cand.needs_ground_floor ? ' [GF]' : ''}
                {cand.needs_scribe ? ' [Scribe]' : ''}
              </span>
              <StatusBadge
                status={
                  cand.allocation_status === 'ALLOCATED'
                    ? `ALLOCATED (Seat ${cand.seat_number})`
                    : 'UNALLOCATED'
                }
              />
            </div>
          )}
        />
      </section>

      <section className="card">
        <h3>Exam Centres (450 Virtualized)</h3>
        <FormField id="centre-search" label="Filter by Centre Code">
          <input
            id="centre-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="e.g. C001"
            style={{ padding: '0.4rem', width: '100%', boxSizing: 'border-box' }}
          />
        </FormField>
        <VirtualList
          items={demoCentres}
          renderItem={(c) => (
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>
                <strong>{c.code}</strong> ({c.district})
              </span>
              <StatusBadge status={c.status} />
            </div>
          )}
        />
      </section>
    </div>
  );
}
