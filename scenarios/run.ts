const args = process.argv.slice(2);
const scenarioIdx = args.indexOf('--scenario');
const seedIdx = args.indexOf('--seed');

const scenario = scenarioIdx !== -1 ? args[scenarioIdx + 1] : 'hello';
const seed = seedIdx !== -1 ? Number(args[seedIdx + 1]) : 123;

async function main(): Promise<void> {
  if (scenario === 'hello') {
    const scoringUrl = process.env['SCORING_SERVICE_URL'] ?? 'http://localhost:3003';
    const res = await fetch(`${scoringUrl}/api/v1/hello-chain`);
    if (!res.ok) {
      throw new Error(`Hello chain failed with status ${res.status}`);
    }
    const body = await res.json();
    console.log(JSON.stringify({ scenario, seed, status: 'PASS', body }, null, 2));
    return;
  }

  console.log(JSON.stringify({ scenario, seed, status: 'NOT_IMPLEMENTED_YET' }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
