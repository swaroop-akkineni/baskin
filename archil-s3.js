import {
  S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectsCommand,
} from '@aws-sdk/client-s3';

const endpoints = {
  'aws-us-east-1': 'https://s3.green.us-east-1.aws.prod.archil.com',
  'aws-us-west-2': 'https://s3.green.us-west-2.aws.prod.archil.com',
  'aws-eu-west-1': 'https://s3.green.eu-west-1.aws.prod.archil.com',
  'gcp-us-central1': 'https://s3.blue.us-central1.gcp.prod.archil.com',
};

export function archilS3Storage({ diskId, region, accessKeyId, secretAccessKey }) {
  if (!/^dsk-[a-z0-9]+$/i.test(diskId ?? '') || !Object.hasOwn(endpoints, region) ||
      typeof accessKeyId !== 'string' || !accessKeyId || typeof secretAccessKey !== 'string' || !secretAccessKey) {
    throw new Error('An Archil company requires a disk ID, region, and disk S3 credentials');
  }
  const client = new S3Client({
    endpoint: endpoints[region], region: region.replace(/^(aws|gcp)-/, ''),
    forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
  });
  async function readBytes(Key) {
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: diskId, Key }));
      return Buffer.from(await result.Body.transformToByteArray());
    } catch (error) {
      if (error.name === 'NoSuchKey') return null;
      throw error;
    }
  }
  const writeBytes = (Key, Body) => client.send(new PutObjectCommand({ Bucket: diskId, Key, Body }));
  return {
    mode: 'archil', diskId, readBytes, writeBytes,
    async read(key) {
      const bytes = await readBytes(key);
      return bytes === null ? null : JSON.parse(bytes.toString('utf8'));
    },
    write: (key, value) => writeBytes(key, Buffer.from(JSON.stringify(value))),
    async removeMany(keys) {
      if (!keys.length) return;
      const result = await client.send(new DeleteObjectsCommand({
        Bucket: diskId, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
      }));
      if (result.Errors?.length) throw new Error('Some Archil objects could not be removed');
    },
  };
}
