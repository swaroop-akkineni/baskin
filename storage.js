import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function makeStorage({ local = false } = {}) {
  const diskId = local ? undefined : process.env.ARCHIL_DISK_ID;
  if (diskId) {
    if (!process.env.ARCHIL_API_KEY || !process.env.ARCHIL_REGION) {
      throw new Error('Set ARCHIL_API_KEY and ARCHIL_REGION for Archil storage.');
    }
    const { getDisk } = await import('disk');
    const disk = await getDisk(diskId);
    return {
      mode: 'archil',
      diskId: disk.id,
      async read(key) {
        const data = await this.readBytes(key);
        return data === null ? null : JSON.parse(new TextDecoder().decode(data));
      },
      async readBytes(key) {
        try {
          return await disk.getObject(key);
        } catch (error) {
          if ([error.status, error.statusCode, error.response?.status].includes(404) ||
              ['NoSuchKey', 'NotFound'].includes(error.code)) return null;
          throw error;
        }
      },
      async write(key, value) {
        await this.writeBytes(key, JSON.stringify(value));
      },
      async writeBytes(key, value) {
        await disk.putObject(key, value);
      },
      async removeMany(keys) {
        const result = await disk.deleteObjects(keys);
        if (result.errors.length) throw new Error('Some workspace objects could not be deleted.');
      },
    };
  }

  const root = process.env.DATA_DIR || '.data';
  return {
    mode: 'local',
    async read(key) {
      const data = await this.readBytes(key);
      return data === null ? null : JSON.parse(data.toString('utf8'));
    },
    async readBytes(key) {
      try {
        return await readFile(join(root, key));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(key, value) {
      await this.writeBytes(key, JSON.stringify(value));
    },
    async writeBytes(key, value) {
      const path = join(root, key);
      await mkdir(dirname(path), { recursive: true });
      const temp = path + '.' + randomUUID() + '.tmp';
      await writeFile(temp, value);
      await rename(temp, path);
    },
  };
}
