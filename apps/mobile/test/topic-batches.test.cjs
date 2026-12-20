const assert = require('node:assert/strict');
const { test } = require('node:test');
const { openBatch, toggleTopic, interestSelection, sameTopic } = require('../src/topic-batches.ts');

test('previous and next reuse cached pages, retain choices and exclude all prior recommendations', async () => {
  const calls = [];
  const load = async exclude => {
    calls.push(exclude);
    return { recommended: [{ id: String(calls.length), name: 'Topic ' + calls.length }], hasMore: true, followLimit: 2 };
  };
  let catalog = await openBatch({ pages: [], index: 0, context: '' }, 'student', 0, load);
  let choices = toggleTopic([], catalog.pages[0].recommended[0], 2);
  for (const index of [1, 0, 1, 2]) catalog = await openBatch(catalog, 'student', index, load);
  assert.deepEqual(calls, [[], ['Topic 1'], ['Topic 1', 'Topic 2']]);
  assert.equal(catalog.index, 2);
  choices = toggleTopic(choices, { candidate: 'signed', name: 'Street Photography' }, 2);
  assert.deepEqual(choices.map(interestSelection), [{ topicId: '1' }, { candidate: 'signed' }]);
  assert.equal(toggleTopic(choices, catalog.pages[1].recommended[0], 2), choices);
  assert.ok(sameTopic(choices[1], { id: 'new', name: 'Street-Photography' }));
  assert.deepEqual(toggleTopic(choices, { id: '1', name: 'Alias' }, 2), [choices[1]]);
  const changed = await openBatch(catalog, 'working', 0, load);
  assert.equal(changed.pages.length, 1);
  assert.deepEqual(calls.at(-1), []);
  assert.equal(choices.length, 2);
});

test('an exhausted or failed next batch keeps the last useful page', async () => {
  const current = { context: 'role', pages: [{ recommended: [{ id: 'a', name: 'Science' }], hasMore: true }], index: 0 };
  await assert.rejects(openBatch(current, 'role', 1, async () => { throw Error('offline'); }));
  const exhausted = await openBatch(current, 'role', 1, async () => ({ recommended: [] }));
  assert.equal(exhausted.index, 0);
  assert.equal(exhausted.pages[0].hasMore, false);
  assert.deepEqual(exhausted.pages[0].recommended, current.pages[0].recommended);
});
