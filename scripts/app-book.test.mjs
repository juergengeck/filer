import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {validateAppBookCatalog} from '../../one/packages/source.core/dist/app-book.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Resolve exact repository refs without scanning a workspace or importing its runtime. */
function resolveRef(ref) {
  const match = /^repo:\/\/([^/]+)\/(.+)$/.exec(ref);
  assert.ok(match, `Expected repository source ref: ${ref}`);
  return path.resolve(root, '..', match[1], match[2]);
}

test('workspace metadata and package export discover the platform AppBookCatalog', async () => {
  assert.equal(manifest.appBook.name, 'filer');
  assert.equal(manifest.exports['./app-book'], manifest.appBook.module);
  const discovered = await import(pathToFileURL(path.resolve(root, manifest.appBook.module)).href);
  const exported = await import('filer-workspace/app-book');
  const catalog = discovered.FILER_APP_BOOK_CATALOG;
  assert.equal(exported.default, catalog);
  assert.equal(catalog.book.name, manifest.appBook.name);
  assert.doesNotThrow(() => validateAppBookCatalog(catalog));
  assert.deepEqual(new Set(catalog.book.entryIds), new Set([
    ...catalog.documents.map(document => document.name),
    ...catalog.journeys.map(journey => journey.id),
  ]));
});

function sections(markdown, heading) {
  return markdown.split(heading).slice(1).map(section => {
    const newline = section.indexOf('\n');
    return [section.slice(0, newline), section.slice(newline + 1)];
  });
}

function diagrams(section, title) {
  const blocks = [...section.matchAll(/^```mermaid\r?\n([\s\S]*?)^```$/gm)];
  assert.ok(blocks.length, `Missing Mermaid diagram for ${title}`);
  return blocks.map(block => block[1]).join('\n');
}

test('the guide diagrams cover each platform and every catalog journey step', async () => {
  const {default: catalog} = await import('../app-book.mjs');
  const chapters = new Map(sections(catalog.documents[0].body, /^## /m));
  const platforms = sections(chapters.get('Platform entry points'), /^### /m);
  assert.deepEqual(platforms.map(([name]) => name).sort(), ['Browser', 'Expo', 'Linux', 'Windows', 'macOS']);
  for (const [name, body] of platforms) diagrams(body, name);

  const matrix = chapters.get('Platform matrix and missing pieces');
  assert.ok(matrix, 'Missing Platform matrix and missing pieces chapter');
  diagrams(matrix, 'Platform matrix and missing pieces');

  for (const journey of catalog.journeys) {
    const section = chapters.get(journey.title);
    assert.ok(section, `Missing guide chapter for ${journey.id}`);
    const graph = diagrams(section, journey.title);
    for (const step of journey.steps) {
      // The node identifier in the guide is also the executable journey step id.
      assert.match(graph, new RegExp(`\\b${step.id}\\s*[\\[{]`), `Missing graph node ${journey.id}/${step.id}`);
    }
  }
  assert.deepEqual(new Set(chapters.keys()), new Set([
    'Platform entry points', 'Platform matrix and missing pieces', 'Evidence and executable discovery',
    ...catalog.journeys.map(journey => journey.title),
  ]));
});

test('the package exposes the guide and the evidence commands address their declared sources', async () => {
  const {default: catalog} = await import('../app-book.mjs');
  const guidePath = path.join(root, 'docs/FILER-APP-BOOK.md');
  const guide = readFileSync(guidePath, 'utf8');
  assert.equal(catalog.documents[0].body, guide.trimEnd());
  const refs = [
    ...catalog.book.sourceRefs,
    ...catalog.documents.flatMap(document => document.sourceRefs),
    ...catalog.journeys.flatMap(journey => journey.sourceRefs),
    ...catalog.flowBindings.flatMap(binding => binding.evidence.flatMap(item => item.sourceRefs)),
  ];
  for (const ref of new Set(refs)) assert.ok(existsSync(resolveRef(ref)), `Missing source: ${ref}`);
  for (const binding of catalog.flowBindings) {
    for (const evidence of binding.evidence) {
      const cwd = path.resolve(root, evidence.cwd);
      assert.ok(statSync(cwd).isDirectory(), `Missing working directory for ${evidence.id}`);
      const sources = evidence.sourceRefs.map(resolveRef);
      const args = evidence.command.split(/\s+/);
      if (args[0] === 'swift' && args[1] === 'test') {
        const pkgIndex = args.indexOf('--package-path');
        const pkgDir = pkgIndex >= 0 && args[pkgIndex + 1] ? path.resolve(cwd, args[pkgIndex + 1]) : cwd;
        assert.ok(statSync(path.join(pkgDir, 'Package.swift')).isFile(), `Missing Swift package for ${evidence.id}`);
        const filterIndex = args.indexOf('--filter');
        assert.ok(filterIndex >= 0 && args[filterIndex + 1], `Missing Swift --filter target for ${evidence.id}`);
        const filter = args[filterIndex + 1];
        assert.ok(
          sources.some(source => path.basename(source, '.swift') === filter && statSync(source).isFile()),
          `${evidence.id} runs Swift filter ${filter} outside its declared sources`
        );
        continue;
      }
      const targets = args.filter(arg => /\.(?:mjs|cjs|js|ts)$/.test(arg));
      assert.ok(targets.length, `Missing executable evidence target for ${evidence.id}`);
      for (const target of targets) {
        const absolute = path.resolve(cwd, target);
        assert.ok(sources.includes(absolute), `${evidence.id} runs ${target} outside its declared sources from ${cwd}`);
        assert.ok(statSync(absolute).isFile(), `Missing evidence target: ${absolute}`);
      }
    }
  }
  for (const match of guide.matchAll(/\]\(([^)]+)\)/g)) {
    assert.ok(existsSync(path.resolve(path.dirname(guidePath), decodeURIComponent(match[1]))), `Missing guide link: ${match[1]}`);
  }
});
