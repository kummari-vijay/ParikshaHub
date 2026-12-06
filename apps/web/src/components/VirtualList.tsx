import { useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { EmptyState } from './Primitives.js';

export function VirtualList<T>({
  items,
  estimateSize = 44,
  height = 320,
  renderItem,
}: {
  items: ReadonlyArray<T>;
  estimateSize?: number;
  height?: number;
  renderItem: (item: T, index: number) => ReactNode;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimateSize,
    overscan: 5,
  });

  if (items.length === 0) {
    return <EmptyState title="No items" />;
  }

  return (
    <div
      ref={parentRef}
      style={{ height, overflow: 'auto', border: '1px solid #e5e7eb', borderRadius: 6 }}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
        {virtualizer.getVirtualItems().map((vItem) => (
          <div
            key={vItem.key}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${vItem.start}px)`,
              padding: '0.5rem 0.75rem',
              borderBottom: '1px solid #f3f4f6',
              boxSizing: 'border-box',
            }}
          >
            {renderItem(items[vItem.index]!, vItem.index)}
          </div>
        ))}
      </div>
    </div>
  );
}

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
}: {
  rows: ReadonlyArray<T>;
  columns: ReadonlyArray<Column<T>>;
  rowKey: (row: T) => string;
}) {
  if (rows.length === 0) {
    return <EmptyState title="No records found" />;
  }

  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.key}
              style={{ textAlign: 'left', padding: '0.5rem', borderBottom: '2px solid #e5e7eb' }}
            >
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)}>
            {columns.map((c) => (
              <td
                key={c.key}
                style={{ padding: '0.5rem', borderBottom: '1px solid #f3f4f6' }}
              >
                {c.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
