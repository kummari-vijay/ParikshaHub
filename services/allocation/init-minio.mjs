/* global process, fetch, setTimeout, console */
import { S3Client, CreateBucketCommand, HeadBucketCommand } from '@aws-sdk/client-s3';

const endpoint = process.env['MINIO_ENDPOINT'] ?? 'http://minio:9000';
const accessKeyId = process.env['MINIO_ACCESS_KEY'] ?? 'pariksha_minio';
const secretAccessKey = process.env['MINIO_SECRET_KEY'] ?? 'pariksha_minio_secret_dev';
const buckets = [
  process.env['MINIO_BUCKET_ADMIT_CARDS'] ?? 'admit-cards',
  process.env['MINIO_BUCKET_SCANS'] ?? 'answer-sheets',
  process.env['MINIO_BUCKET_PHOTOS'] ?? 'candidate-photos',
];

const client = new S3Client({
  endpoint,
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
});

async function waitForMinio() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${endpoint}/minio/health/live`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('MinIO did not become ready in time');
}

async function main() {
  await waitForMinio();
  for (const bucket of buckets) {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      console.log(`Created bucket: ${bucket}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
