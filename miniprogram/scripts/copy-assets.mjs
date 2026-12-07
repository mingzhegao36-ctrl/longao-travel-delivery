import { cp, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));
async function copyAssets(relative = '') {
  const directory = path.join(project, 'src', relative);
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const entry = path.join(relative, item.name);
    if (item.isDirectory()) await copyAssets(entry);
    else if (!item.name.endsWith('.ts')) {
      const target = path.join(project, 'dist', entry);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.join(project, 'src', entry), target);
    }
  }
}
await copyAssets();
console.log('小程序构建目录：apps/miniprogram/dist');
