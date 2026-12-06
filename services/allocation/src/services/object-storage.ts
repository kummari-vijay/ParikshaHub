import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectStorage {
  putObject(bucket: string, key: string, body: Buffer, contentType: string): Promise<void>;
  getPresignedDownloadUrl(bucket: string, key: string, expiresInSeconds?: number): Promise<string>;
}

export class S3ObjectStorage implements ObjectStorage {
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
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds = 60,
  ): Promise<string> {
    const cmd = new GetObjectCommand({ Bucket: bucket, Key: key });
    return getSignedUrl(this.client, cmd, { expiresIn: expiresInSeconds });
  }
}
