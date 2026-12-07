const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const yauzl = require('yauzl');
const { pipeline } = require('node:stream/promises');

const MAX_FILES = 300;
const MAX_EXPANDED_BYTES = 100 * 1024 * 1024;

function cleanArchivePath(raw) {
  const name = String(raw || '').replace(/\\/g, '/');
  if (!name || name.includes('\0') || name.startsWith('/') || /^[a-z]:/i.test(name)) throw new Error('ZIP содержит небезопасный путь.');
  const parts = name.split('/').filter(part => part && part !== '.');
  if (!parts.length || parts.some(part => part === '..')) throw new Error('ZIP содержит путь за пределами папки игры.');
  return parts.join('/');
}

async function unpackZip(buffer, destination) {
  await fsp.mkdir(destination, { recursive: true });
  return new Promise((resolve, reject) => {
    let settled = false;
    let fileCount = 0;
    let totalBytes = 0;
    let hasIndex = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      try { zip?.close(); } catch {}
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    let zip;
    yauzl.fromBuffer(buffer, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (openError, opened) => {
      if (openError) return reject(new Error('Не удалось прочитать ZIP-архив.'));
      zip = opened;
      zip.on('error', fail);
      zip.on('end', () => {
        if (settled) return;
        settled = true;
        if (!hasIndex) return reject(new Error('В ZIP должен быть файл index.html в корне архива.'));
        resolve({ fileCount, totalBytes });
      });
      zip.on('entry', entry => {
        let relative;
        try { relative = cleanArchivePath(entry.fileName); }
        catch (error) { return fail(error); }
        const fileType = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (fileType === 0o120000) return fail(new Error('Символические ссылки в ZIP запрещены.'));
        const target = path.resolve(destination, ...relative.split('/'));
        if (!target.startsWith(`${path.resolve(destination)}${path.sep}`)) return fail(new Error('ZIP содержит небезопасный путь.'));
        if (entry.fileName.endsWith('/')) {
          fsp.mkdir(target, { recursive: true }).then(() => zip.readEntry()).catch(fail);
          return;
        }
        fileCount++;
        if (fileCount > MAX_FILES) return fail(new Error(`В ZIP слишком много файлов (максимум ${MAX_FILES}).`));
        if (entry.uncompressedSize > MAX_EXPANDED_BYTES || totalBytes + entry.uncompressedSize > MAX_EXPANDED_BYTES) return fail(new Error('Распакованный ZIP превышает лимит 100 МБ.'));
        totalBytes += entry.uncompressedSize;
        if (relative.toLowerCase() === 'index.html') hasIndex = true;
        fsp.mkdir(path.dirname(target), { recursive: true }).then(() => {
          zip.openReadStream(entry, async (streamError, stream) => {
            if (streamError) return fail(new Error('Не удалось распаковать файл игры.'));
            try {
              await pipeline(stream, fs.createWriteStream(target, { flags: 'wx' }));
              zip.readEntry();
            } catch (error) { fail(error); }
          });
        }).catch(fail);
      });
      zip.readEntry();
    });
  });
}

async function prepareGameUpload(file, destination) {
  await fsp.rm(destination, { recursive: true, force: true });
  await fsp.mkdir(destination, { recursive: true });
  const ext = path.extname(file.originalname || '').toLowerCase();
  try {
    if (ext === '.html' || ext === '.htm') {
      await fsp.writeFile(path.join(destination, 'index.html'), file.buffer, { flag: 'wx' });
      return { fileCount: 1, totalBytes: file.buffer.length };
    }
    if (ext === '.zip') return await unpackZip(file.buffer, destination);
    throw new Error('Поддерживаются только .html и .zip.');
  } catch (error) {
    await fsp.rm(destination, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { prepareGameUpload, unpackZip, MAX_FILES, MAX_EXPANDED_BYTES };
