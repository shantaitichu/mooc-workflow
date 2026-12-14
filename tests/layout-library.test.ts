import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceStore } from '../desktop/store';
import { compositionFor, defaultComposition, newCourse, newSlide, slideFingerprint } from '../shared/domain';
import { applyLayout, builtinLayouts, detachLayout, importLayouts, selectedLayout } from '../shared/layout';

test('legacy layouts migrate once, including edited built-ins and same-name variants', () => {
  const a = newCourse('课程 A');
  const b = newCourse('课程 B');
  const preset = { id: 'legacy', name: '讲师', settings: { ...defaultComposition, deckLeft: 8 } };
  const edited = structuredClone(builtinLayouts[0]);
  edited.settings.backgroundColor = '#102934';
  a.layoutPresets = [...builtinLayouts, preset];
  b.layoutPresets = [edited, { ...preset, settings: { ...preset.settings, deckLeft: 12 } }];
  const library = importLayouts([a, b]);
  assert.deepEqual(library.map(p => p.name), ['讲师', '左右分栏 · 课程 B', '讲师（2）']);
  assert.equal(new Set(library.map(p => p.id)).size, 3);
  assert.deepEqual(importLayouts([a, b], library), library);
});

test('cross-course changes keep existing pages and archives independent of the library', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'mooc-layout-'));
  let store = new WorkspaceStore(root);
  try {
    const preset = { id: crypto.randomUUID(), name: '讲师', settings: { ...defaultComposition, deckTop: 5.96, deckLeft: 2.03 } };
    const source = store.create('第五课');
    source.layoutPresets = [preset];
    source.slides = [newSlide()];
    store.save(source);
    store.db.prepare("DELETE FROM settings WHERE key='layout-library'").run();
    store.close();
    store = new WorkspaceStore(root);
    assert.deepEqual(store.layoutLibrary(), [preset]);
    const copy = store.create('第六课');
    copy.slides = [newSlide(), newSlide()];
    copy.composition.subtitleBottom = 30;
    applyLayout(copy, copy.slides[0], store.layoutLibrary()[0]);
    const saved = store.save(copy);
    assert.equal(compositionFor(saved, saved.slides[0]).subtitleBottom, 6.25);
    const original = slideFingerprint(saved, saved.slides[0]);
    const archive = path.join(root, 'six.mooc');
    store.exportArchive(saved.id, archive);
    const next = store.get(source.id);
    const revision = { ...preset, settings: { ...preset.settings, deckTop: 10 } };
    applyLayout(next, next.slides[0], revision);
    store.save(next, false, { action: 'save', id: preset.id });
    assert.equal(selectedLayout(saved, saved.slides[0], store.layoutLibrary()), undefined);
    applyLayout(saved, saved.slides[1], store.layoutLibrary()[0]);
    assert.equal(slideFingerprint(saved, saved.slides[0]), original);
    assert.equal(compositionFor(saved, saved.slides[1]).deckTop, 10);
    detachLayout(saved, preset.id);
    store.save(saved, false, { action: 'delete', id: preset.id });
    store.close();
    store = new WorkspaceStore(root);
    assert.deepEqual(store.layoutLibrary(), []);
    const existing = store.get(source.id);
    assert.equal(compositionFor(existing, existing.slides[0]).deckTop, 10);
    const restored = store.importArchive(archive);
    assert.equal(slideFingerprint(restored, restored.slides[0]), original);
    assert.equal(store.layoutLibrary()[0].settings.deckTop, 5.96);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
