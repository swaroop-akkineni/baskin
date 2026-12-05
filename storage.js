import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function makeStorage() {
  const diskId = process.env.ARCHIL_DISK_ID;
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
        try {
          return JSON.parse(new TextDecoder().decode(await disk.getObject(key)));
        } catch (error) {
          if ([error.status, error.statusCode, error.response?.status].includes(404) ||
              ['NoSuchKey', 'NotFound'].includes(error.code)) return null;
          throw error;
        }
      },
      async write(key, value) {
        await disk.putObject(key, JSON.stringify(value));
      },
      listPages: (prefix) => disk.listObjectsPages(prefix),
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
      try {
        return JSON.parse(await readFile(join(root, key), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(key, value) {
      const path = join(root, key);
      await mkdir(dirname(path), { recursive: true });
      const temp = path + '.' + randomUUID() + '.tmp';
      await writeFile(temp, JSON.stringify(value));
      await rename(temp, path);
    },
  };
}
