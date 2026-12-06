import { useEffect, useState } from 'react';

interface HelloItem {
  service: string;
  message: string;
  traceId: string;
}

interface HelloChainResponse {
  traceId: string;
  chain: HelloItem[];
}

export function App() {
  const [data, setData] = useState<HelloChainResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/v1/hello-chain')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as HelloChainResponse;
      })
      .then(setData)
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to reach backend');
      });
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 720, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>ParikshaHub</h1>
      <p>Saptagiri State Recruitment Board — Stage 1 Skeleton</p>

      <section style={{ marginTop: '1.5rem', padding: '1rem', border: '1px solid #ddd', borderRadius: 8 }}>
        <h2 style={{ marginTop: 0 }}>Backend Connectivity (/api/v1/hello-chain)</h2>
        {error && <p style={{ color: '#b91c1c' }}>Error: {error}</p>}
        {!data && !error && <p>Checking services...</p>}
        {data && (
          <div>
            <p>
              <strong>Trace ID:</strong> <code>{data.traceId}</code>
            </p>
            <ul>
              {data.chain.map((item) => (
                <li key={item.service}>
                  <strong>{item.service}</strong>: {item.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </main>
  );
}
