import type { CompositionSettings, Course, Layout, LayoutChange, LayoutPreset, Slide } from './types';
import { presenterSize } from './presenter-frame';
import { canonical, compositionFor, defaultComposition } from './domain';
export const minDeckScale = 10;
export const maxDeckScale = 200;

export function canvasTitleColor(backgroundColor: string) {
  const linear = (offset: number) => {
    const value = parseInt(backgroundColor.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return luminance > 0.179 ? '#101820' : '#ffffff';
}
export const layoutNames: Record<Layout, string> = {
  split: '左右分栏',
  pip: '课件＋人物小窗',
  slides: '纯课件配音',
  presenter: '人物＋背景',
};
export const builtinLayouts: LayoutPreset[] = Object.entries(layoutNames).map(([id, name]) => ({
  id,
  name,
  settings: {
    ...defaultComposition,
    layout: id as Layout,
    presenterScale: id === 'split' ? 25 : id === 'pip' ? 18 : 33,
    presenterX: id === 'presenter' ? 50 : 97,
    presenterY: id === 'pip' ? 90 : 50,
    deckScale: id === 'split' ? 69 : 100,
    deckX: id === 'split' ? 8 : 50,
    deckY: 50,
  },
}));

// Older courses kept both selected factory layouts and user edits in the same array.
export function importLayouts(courses: Course[], existing: LayoutPreset[] = []) {
  const library = [...existing];
  for (const course of courses) {
    for (const preset of course.layoutPresets ?? []) {
      const builtin = builtinLayouts.find(p => p.id === preset.id);
      if (builtin && canonical(builtin) === canonical(preset)) continue;
      const base = builtin?.name === preset.name ? `${preset.name} · ${course.title}`.slice(0, 80) : preset.name;
      let name = base;
      let number = 2;
      let taken = library.find(p => p.name === name);
      while (taken && canonical(taken.settings) !== canonical(preset.settings)) {
        const suffix = `（${number++}）`;
        name = base.slice(0, 80 - suffix.length) + suffix;
        taken = library.find(p => p.name === name);
      }
      if (taken) continue;
      const id = builtin || library.some(p => p.id === preset.id) ? crypto.randomUUID() : preset.id;
      library.push({ ...structuredClone(preset), id, name });
    }
  }
  return library;
}

export function updateLayoutLibrary(library: LayoutPreset[], course: Course, change: LayoutChange) {
  if (Object.hasOwn(layoutNames, change.id)) throw new Error('请将内置版式另存为自定义版式。');
  const others = library.filter(p => p.id !== change.id);
  if (change.action === 'delete') return others;
  const preset = course.layoutPresets?.find(p => p.id === change.id);
  if (!preset) throw new Error('找不到要保存的版式。');
  if (others.some(p => p.name === preset.name)) throw new Error('已有同名共享版式，请换一个名称。');
  return [...others, structuredClone(preset)];
}

export function detachLayout(course: Course, id: string) {
  for (const page of course.slides) {
    if (page.layoutPresetId !== id) continue;
    page.compositionOverride = compositionFor(course, page);
    delete page.layoutPresetId;
  }
  course.layoutPresets = course.layoutPresets?.filter(p => p.id !== id);
}

function courseLayout(course: Course, preset: LayoutPreset) {
  const snapshot = structuredClone(preset);
  // A logo is a course asset, so a foreign asset ID must never reach the renderer.
  const logo = snapshot.settings.logoAssetId;
  if (logo && !course.assets.some(asset => asset.id === logo)) delete snapshot.settings.logoAssetId;
  // Older presets omit optional defaults. An unrelated course can override those defaults.
  const settings = snapshot.settings;
  const split = settings.layout === 'split';
  if (course.composition.deckScale !== undefined) settings.deckScale ??= split ? 69 : 100;
  if (course.composition.deckX !== undefined) settings.deckX ??= split ? 8 : 50;
  if (course.composition.deckY !== undefined) settings.deckY ??= 50;
  if (course.composition.subtitleBottom !== undefined) settings.subtitleBottom ??= 6.25;
  return snapshot;
}

export function selectedLayout(course: Course, page: Slide, library: LayoutPreset[]) {
  const saved = course.layoutPresets?.find(p => p.id === page.layoutPresetId);
  const shared = library.find(p => p.id === page.layoutPresetId);
  if (shared && saved && canonical(courseLayout(course, shared)) === canonical(courseLayout(course, saved))) return shared;
}

export function applyLayout(course: Course, page: Slide, preset: LayoutPreset) {
  const snapshot = courseLayout(course, preset);
  const previous = course.layoutPresets?.find(p => p.id === preset.id);
  if (!previous || canonical(previous) !== canonical(snapshot)) {
    if (previous) detachLayout(course, preset.id);
    (course.layoutPresets ??= []).push(snapshot);
  }
  page.layoutPresetId = snapshot.id;
  delete page.compositionOverride;
}
export function geometry(o: CompositionSettings) {
  const box = (w: number, h: number, x: number, y: number) => ({
    w,
    h,
    x: Math.round(((1920 - w) * x) / 100),
    y: Math.round(((1080 - h) * y) / 100),
  });
  const dw = (1920 * (o.deckScale ?? (o.layout === 'split' ? 69 : 100))) / 100;
  const deck = box(dw, (dw * 9) / 16, o.deckX ?? (o.layout === 'split' ? 8 : 50), o.deckY ?? 50);
  if (o.deckLeft !== undefined) deck.x = Math.round((1920 * o.deckLeft) / 100);
  if (o.deckTop !== undefined) deck.y = Math.round((1080 * o.deckTop) / 100);
  const { w, h, alignmentHeight } = presenterSize(o.presenterScale);
  const anchor = box(w, alignmentHeight, o.presenterX, o.presenterY);
  return {
    deck,
    person: { ...anchor, y: anchor.y - (h - alignmentHeight) / 2, h },
    presenterTravelY: 1080 - alignmentHeight,
    margin: Math.round((o.subtitleBottom ?? 6.25) * 10.8),
  };
}
