// CHANGELOG.md, read by the server so the app can show it (What's new). The Docker image copies it next to package.json,
// the same place the version number is read from.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CANDIDATES = [path.join(here, '..', 'CHANGELOG.md'), path.join(here, '..', '..', 'CHANGELOG.md')];
let cache = { file: null, mtime: 0, versions: [] };

/**
 * Parse Keep a Changelog markdown into
 * [{ version, date, sections: [{ title, items: [text] }] }], newest first. Wrapped list items are joined.
 */
export function parseChangelog(md) {
  const versions = [];
  let version = null;
  let section = null;
  let item = null;
  const endItem = () => { if (item !== null && section) section.items.push(item.trim()); item = null; };
  for (const raw of String(md).split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if ((m = /^## \[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?/.exec(line))) {
      endItem();
      version = { version: m[1], date: m[2] || null, sections: [] };
      versions.push(version);
      section = null;
    } else if (/^## /.test(line) || /^\[[^\]]+\]:\s/.test(line)) {
      endItem(); version = null; section = null;           // a heading that isn't a version, or the link list
    } else if (version && (m = /^### (.+)/.exec(line))) {
      endItem();
      section = { title: m[1].trim(), items: [] };
      version.sections.push(section);
    } else if (version && section && (m = /^[-*] (.*)/.exec(line))) {
      endItem(); item = m[1];
    } else if (item !== null && /^\s+\S/.test(line)) {
      item += ` ${line.trim()}`;
    } else if (line.trim() === '') {
      endItem();
    } else if (version && section) {
      endItem(); item = line.trim();                           // a plain paragraph counts as one item
    }
  }
  endItem();
  return versions.filter((v) => v.sections.some((s) => s.items.length));
}

/** The parsed changelog, re-read when the file changes. Empty if the file isn't there. */
export function changelog() {
  const file = CANDIDATES.find((f) => fs.existsSync(f));
  if (!file) return [];
  const { mtimeMs } = fs.statSync(file);
  if (cache.file !== file || cache.mtime !== mtimeMs) {
    cache = { file, mtime: mtimeMs, versions: parseChangelog(fs.readFileSync(file, 'utf8')) };
  }
  return cache.versions;
}
