import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';

function within(root, target) {
  const path = relative(root, target);
  if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
    throw new Error('Build resource escapes dist: ' + target);
  }
}

async function filesIn(directory) {
  const files = {};
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = resolve(folder, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Build input must not contain symlinks: ' + path);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const content = await readFile(path);
        files[relative(directory, path).split(sep).join('/')] = {
          bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'),
        };
      } else throw new Error('Build input must contain only regular files: ' + path);
    }
  }
  await visit(directory);
  return files;
}

function attributes(tag) {
  const values = {};
  for (const match of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    values[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4];
  }
  return values;
}

function resourcePath(value) {
  let decoded;
  try { decoded = decodeURIComponent(value.split(/[?#]/, 1)[0]); }
  catch { throw new Error('Malformed build resource URL: ' + value); }
  if (!decoded || decoded.startsWith('//') || decoded.includes('\\') || decoded.includes(':')
    || Array.from(decoded).some(char => char.charCodeAt(0) < 32)
    || decoded.split('/').includes('..')) {
    throw new Error('Unsafe or external build resource URL: ' + value);
  }
  return decoded.replace(/^\//, '').replace(/^\.\//, '');
}

export async function validateBuildInput(webRoot) {
  const root = await realpath(webRoot);
  const directory = resolve(root, 'dist');
  try {
    const actual = await realpath(directory);
    within(root, actual);
    if (actual !== directory || !(await stat(directory)).isDirectory()) {
      throw new Error('dist must be a regular directory');
    }
    const files = await filesIn(directory);
    if (!files['index.html']?.bytes) throw new Error('dist/index.html is missing or empty');
    const html = await readFile(resolve(directory, 'index.html'), 'utf8');
    if (!html.trim()) throw new Error('dist/index.html is empty');
    let modules = 0;
    const referenced = [];
    for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
      const attr = attributes(match[0]);
      if (attr.type?.toLowerCase() !== 'module') continue;
      if (!attr.src) throw new Error('Build entry must be a local module script with src');
      modules++;
      referenced.push(attr.src);
    }
    if (!modules) throw new Error('dist/index.html has no module script entry');
    for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
      const attr = attributes(match[0]);
      if (!['stylesheet', 'modulepreload'].includes(attr.rel?.toLowerCase()) || !attr.href) continue;
      // Existing Google Fonts stylesheets are remote; application modules must remain local.
      if (attr.rel.toLowerCase() === 'stylesheet' && /^https?:\/\//i.test(attr.href)) continue;
      referenced.push(attr.href);
    }
    for (const url of referenced) {
      const name = resourcePath(url);
      within(directory, resolve(directory, name));
      if (!files[name]?.bytes) throw new Error('Missing or empty build resource: ' + name);
    }
    return { directory, files };
  } catch (error) {
    throw new Error('Invalid dist build input. Run npm run build before packaging. ' + error.message, { cause: error });
  }
}

export async function verifyBuildCopy(build, destination) {
  const copied = await filesIn(destination);
  const names = Object.keys(build.files).sort();
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(copied).sort())
    || names.some(name => build.files[name].sha256 !== copied[name].sha256)) {
    throw new Error('Packaged public-web differs from the validated dist build');
  }
}
