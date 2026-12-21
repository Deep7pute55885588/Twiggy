import AdmZip from 'adm-zip';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const datasetUrl =
  'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip';
const datasetRoot = path.resolve(process.cwd(), 'data');
const archivePath = path.join(datasetRoot, 'twiggy_genie_v1.zip');
const maximumArchiveBytes = 10 * 1024 * 1024;
const expectedFiles = [
  'README.md',
  'restaurants.json',
  'restaurants.csv',
  'dishes.json',
  'dishes.csv',
  'intents.json',
] as const;

await mkdir(datasetRoot, { recursive: true });

const response = await fetch(datasetUrl, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) {
  throw new Error(`Dataset download failed with HTTP ${response.status}`);
}

const archive = Buffer.from(await response.arrayBuffer());
if (archive.length === 0 || archive.length > maximumArchiveBytes) {
  throw new Error(`Dataset archive size is invalid: ${archive.length} bytes`);
}

await writeFile(archivePath, archive);

const zip = new AdmZip(await readFile(archivePath));
const targetRoot = path.resolve(datasetRoot, 'twiggy_genie_v1');
const requiredEntries = new Set(expectedFiles);
const foundEntries = new Set<string>();

for (const entry of zip.getEntries()) {
  const archiveName = entry.entryName.replace(/\\/g, '/');
  const prefix = 'twiggy_genie_v1/';
  if (!archiveName.startsWith(prefix)) {
    throw new Error(`Unexpected dataset archive path: ${entry.entryName}`);
  }

  const relativePath = archiveName.slice(prefix.length);
  if (!relativePath || relativePath.split('/').some((part) => part === '..' || part === '.')) {
    throw new Error(`Unsafe dataset archive path: ${entry.entryName}`);
  }

  const targetPath = path.resolve(targetRoot, relativePath);
  if (!targetPath.startsWith(`${targetRoot}${path.sep}`)) {
    throw new Error(`Unsafe dataset archive path: ${entry.entryName}`);
  }

  if (entry.isDirectory) {
    await mkdir(targetPath, { recursive: true });
    continue;
  }

  await mkdir(path.dirname(targetPath), { recursive: true });
  await writeFile(targetPath, entry.getData());
  if (!relativePath.includes('/')) {
    foundEntries.add(relativePath);
  }
}

const missingFiles = expectedFiles.filter((file) => !foundEntries.has(file));
if (missingFiles.length > 0) {
  throw new Error(`Dataset archive is missing required files: ${missingFiles.join(', ')}`);
}

console.info(`Downloaded and extracted dataset to ${targetRoot}`);
