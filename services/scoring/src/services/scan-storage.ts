import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

export interface ScanObjectStorage {
  putObject(bucket: string, key: string, body: Buffer, contentType: string): Promise<void>;
  getObject(bucket: string, key: string): Promise<Buffer>;
}

export class S3ScanObjectStorage implements ScanObjectStorage {
  private readonly client: S3Client;

  constructor(
    endpoint = process.env['MINIO_ENDPOINT'] ?? 'http://minio:9000',
    accessKeyId = process.env['MINIO_ACCESS_KEY'] ?? 'pariksha_minio',
    secretAccessKey = process.env['MINIO_SECRET_KEY'] ?? 'pariksha_minio_secret_dev',
  ) {
    this.client = new S3Client({
      endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  async putObject(bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }

  async getObject(bucket: string, key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) throw new Error(`Empty object body for ${bucket}/${key}`);
    return Buffer.from(bytes);
  }
}
