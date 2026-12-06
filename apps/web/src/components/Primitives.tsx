import type { ReactNode } from 'react';

export function StatusBadge({ status }: { status: string }) {
  const upper = status.toUpperCase();
  const colors: Record<string, { bg: string; fg: string }> = {
    SUCCESS: { bg: '#dcfce7', fg: '#166534' },
    GENERATED: { bg: '#dcfce7', fg: '#166534' },
    DELIVERED: { bg: '#dcfce7', fg: '#166534' },
    PENDING: { bg: '#fef9c3', fg: '#854d0e' },
    INITIATED: { bg: '#fef9c3', fg: '#854d0e' },
    FAILED: { bg: '#fee2e2', fg: '#991b1b' },
    INVALID: { bg: '#fee2e2', fg: '#991b1b' },
  };
  const style = colors[upper] ?? { bg: '#e5e7eb', fg: '#374151' };

  return (
    <span
      style={{
        display: 'inline-block',
        padding: '0.15rem 0.55rem',
        borderRadius: 999,
        fontSize: '0.8rem',
        fontWeight: 600,
        background: style.bg,
        color: style.fg,
      }}
    >
      {status}
    </span>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div style={{ textAlign: 'center', padding: '1.5rem', color: '#6b7280' }} role="status">
      <strong>{title}</strong>
      {description && <p style={{ margin: '0.25rem 0 0' }}>{description}</p>}
    </div>
  );
}

export function Skeleton({ height = 20 }: { height?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      style={{
        height,
        borderRadius: 4,
        background: '#e5e7eb',
        marginBottom: '0.5rem',
      }}
    />
  );
}

export function FormField({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div style={{ marginBottom: '0.75rem' }}>
      <label htmlFor={id} style={{ display: 'block', fontWeight: 500, marginBottom: '0.25rem' }}>
        {label}
      </label>
      {children}
      {error && (
        <div role="alert" style={{ color: '#b91c1c', fontSize: '0.85rem', marginTop: '0.2rem' }}>
          {error}
        </div>
      )}
    </div>
  );
}

export function Pagination({
  page,
  hasNext,
  onPrev,
  onNext,
}: {
  page: number;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <nav aria-label="Pagination" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
      <button type="button" className="btn btn-secondary" disabled={page <= 1} onClick={onPrev}>
        Previous
      </button>
      <span>Page {page}</span>
      <button type="button" className="btn btn-secondary" disabled={!hasNext} onClick={onNext}>
        Next
      </button>
    </nav>
  );
}
