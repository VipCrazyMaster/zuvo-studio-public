import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { client } from '../src/client.js';
import { exportPptx } from '../src/export/pptx.js';
import JSZip from 'jszip';
import { newDeck, applyBatch, validateDeck } from '../src/runtime/deck.js';
import { competitionStudy } from '../studio/competition-pages.js';
import { directionOrder, directionPages } from '../studio/direction-pages.js';

const actor = { kind: 'human', id: 'studio' };
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zppt-library-'));
const server = await startServer({ home, port: 0, writeInfo: false });
test.after(async () => { await server.close(); fs.rmSync(home, { recursive: true, force: true }); });
const c = client(server.info);
const get = (pathname, headers = {}) => fetch(server.info.url + '/api/' + pathname, {
  headers: { 'x-zppt-token': server.info.token, ...headers },
});

test('every technique has a playable preview, a real cover and reachable media', async () => {
  const { recipes } = await (await get('motion-library')).json();
  const media = new Set();
  for (const r of recipes) {
    // Private reproductions stay in the ignored local pack. A clean checkout uses the shipped presenter.
    if (!r.studies.length) {
      assert.ok(r.preview, r.id);
      const poster = await get('showcase/' + r.tutorials[0].toLowerCase() + '-base.jpg');
      assert.equal(poster.status, 200, r.id);
      await poster.arrayBuffer();
    }
    for (const x of r.studies) {
      assert.ok(r.tutorials.includes(x.id.slice(0, 4).toUpperCase()));
      const jpg = await get('showcase/' + x.id + '.jpg');
      assert.equal(jpg.headers.get('content-type'), 'image/jpeg');
      assert.ok((await jpg.arrayBuffer()).byteLength > 1000);
      const deck = await (await get('showcase/' + x.id + '.json')).json();
      assert.equal(deck.slides.length, x.count);
      for (const s of deck.slides) {
        if (s.background?.image) media.add(s.background.image);
        for (const e of s.elements) {
          if (e.link) assert.ok(deck.slides.some(p => p.id === e.link.slide), x.id + ' ' + e.id);
          if (e.src) media.add(e.src);
          if (e.poster) media.add(e.poster);
        }
      }
      if (['t027', 't029', 't030', 't036', 't042', 't042-ocean'].includes(x.id)) {
        assert.ok(deck.slides.every(s => s.elements.some(e => e.type === 'video' && e.src.endsWith('.mp4') && e.muted)));
      }
    }
  }
  for (const file of media) {
    const r = await get('showcase/' + file, { range: 'bytes=0-31' });
    assert.equal(r.status, 206, file);
    assert.equal((await r.arrayBuffer()).byteLength, 32);
  }
  assert.equal((await fetch(server.info.url + '/api/showcase/t006.json')).status, 401);
  assert.equal((await get('showcase/index.json')).status, 404);
  assert.equal((await get('showcase/t007.json', { range: 'bytes=0-10' })).status, 206);
  assert.ok(!(await c.projects()).projects.some(p => p.id.startsWith('t0')));
});

test('each direction renders an editable cover and a content page with local artwork', async () => {
  const { directions } = await c.components();
  assert.deepEqual(Object.keys(directions).sort(), [...directionOrder].sort());
  for (const id of directionOrder) {
    const d = directions[id], pages = directionPages(d);
    assert.equal(pages.length, 2, id);
    for (const p of pages) {
      const ops = [{ op: 'set_deck', props: { theme: { ...d.theme, direction: id } } },
        { op: 'add_slide', slide_id: 's', background: p.background }];
      for (const el of p.elements) {
        const element = { ...el };
        if (el.type === 'image') {
          const r = await get('showcase/' + el.src);
          assert.equal(r.status, 200, id);
          assert.ok((await r.arrayBuffer()).byteLength);
          element.src = 'assets/' + el.src;
        }
        ops.push({ op: 'add_element', slide_id: 's', element });
      }
      const { deck } = applyBatch(newDeck({ id: 'test' }), { actor, ops });
      assert.ok(deck.slides[0].elements.some(e => e.type === 'text' && e.motion));
      const issues = validateDeck(deck).issues.filter(e => e.level === 'error' || ['TEXT_OVERFLOW', 'TEXT_OVERLAP'].includes(e.code));
      assert.deepEqual(issues, [], p.title);
    }
  }
});

test('pitch mode sends the topic-specific brief on a blank deck without changing art or motion', async () => {
  const id = 'pitch-option';
  await c.create(id, '选题');
  const theme = {direction:'ink-scroll', motion_recipe:'motion.proof-index', fontFace:'SimSun'};
  const set = props => c.apply(id, {actor, ops:[{op:'set_deck',props:{theme:props}}]});
  await set(theme);
  const before = (await c.snapshot(id)).deck.theme;
  const job = {instruction:'制作一份稻田巡检方案', first_draft:true, scope:{kind:'deck'}};
  const context = (change = {}) => server.store.get(id).buildContext({...job, ...change});
  assert.equal(context().creation.competition, undefined);
  await set({competition:true});
  assert.deepEqual((await c.snapshot(id)).deck.theme, {...before,competition:true});
  assert.match(context().resources.competition, /地块/);
  assert.match(context().creation.competition, /核验页/);
  assert.match(context({instruction:'整理博物馆项目'}).resources.competition, /器物/);
  assert.match(context({instruction:'只用纯文字'}).resources.competition, /无图/);
  assert.equal(context({instruction:'不要国赛风格'}).resources.competition,undefined);
  assert.equal(context({instruction:'Without competition mode'}).creation.competition,undefined);
  await c.undo(id,actor);
  assert.deepEqual((await c.snapshot(id)).deck.theme,before);
  await c.redo(id,actor);
  assert.equal((await c.snapshot(id)).deck.theme.competition,true);
  await set({competition:null});
  assert.deepEqual((await c.snapshot(id)).deck.theme,before);
  await assert.rejects(set({competition:'yes'}),/competition/);
});

test('both pitch examples are editable, use shipped media and fit on the canvas',async()=>{
  const {pages} = competitionStudy();
  assert.equal(pages.length,4);
  for (const page of pages) {
    const ops = [{op:'add_slide', slide_id:'s', background:page.background}];
    for (const e of page.elements) {
      const element = {...e};
      if (element.type === 'image') {
        assert.equal((await get('showcase/'+element.src)).status,200);
        element.src='assets/'+element.src;
      }
      ops.push({op:'add_element',slide_id:'s',element});
    }
    const {deck}=applyBatch(newDeck({id:'pitch'}),{actor,ops});
    assert.ok(deck.slides[0].elements.filter(e=>e.type==='text').length>=5);
    assert.ok(deck.slides[0].elements.some(e=>e.motion));
    assert.deepEqual(validateDeck(deck).issues.filter(e=>e.level==='error'||['TEXT_OVERLAP','TEXT_OVERFLOW'].includes(e.code)),[],page.title);
  }
});

test('portrait and landscape windows crop photos instead of stretching them in Office', async () => {
  const square = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const { deck } = applyBatch(newDeck({ id: 'pictures' }), { actor, ops: [
    { op: 'add_slide', slide_id: 's' },
    ...['cover', 'contain'].map((fit, i) => ({ op: 'add_element', slide_id: 's',
      element: { id: 'photo' + i, type: 'image', src: square, x: i * 350, y: 20, w: 300, h: 150, fit } })),
  ] });
  const zip = await JSZip.loadAsync(await exportPptx(deck));
  const xml = await zip.file('ppt/slides/slide1.xml').async('string');
  assert.match(xml, /<a:srcRect l="0" r="0" t="25000" b="25000"/);
  assert.match(xml, /<a:srcRect l="-50000" r="-50000" t="0" b="0"/);
});

test('direction survives redo, inherits into components, and keeps the chosen animation', async () => {
  const p = 'direction-check', recipe = 'motion.mask-hole-zoom-reveal';
  await c.create(p, 'direction');
  await c.apply(p, { actor, ops: [{ op: 'add_slide', slide_id: 's' },
    { op: 'set_deck', props: { theme: { motion_recipe: recipe } } }] });
  const { directions } = await c.components(), d = directions['ink-scroll'];
  await c.apply(p, { actor, ops: [{ op: 'set_deck', props: { theme: { ...d.theme, direction: d.id } } }] });
  await c.undo(p, actor);
  const undone = (await c.snapshot(p)).deck.theme;
  assert.ok(!('direction' in undone));
  assert.equal(undone.motion_recipe, recipe);
  await c.redo(p, actor);
  await c.addComponent(p, { actor, id: 'case', slide_id: 's', kind: 'hero-cover', sample: true });
  const { deck } = await c.snapshot(p);
  assert.equal(deck.theme.direction, d.id);
  assert.equal(deck.theme.motion_recipe, recipe);
  assert.ok(deck.slides[0].elements.some(e => e.fontFace === d.f.displayCJK));
});
