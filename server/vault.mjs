import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function openVault(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const keyPath = join(directory, 'key');
  const recordPath = join(directory, 'connection.enc');
  try {
    writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const key = readFileSync(keyPath);
  if (key.length !== 32) throw new Error('Invalid local vault key');

  function load() {
    let sealed;
    try {
      sealed = readFileSync(recordPath);
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]));
  }

  function save(record) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const payload = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()]);
    const pending = `${recordPath}.pending`;
    writeFileSync(pending, Buffer.concat([iv, cipher.getAuthTag(), payload]), { mode: 0o600 });
    renameSync(pending, recordPath);
  }

  return { load, save };
}
