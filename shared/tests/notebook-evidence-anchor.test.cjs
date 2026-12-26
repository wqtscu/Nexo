'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validate} = require('../../app/notebook/notebook-evidence.cjs');

test('anchored occurrences of a short PDF selection keep distinct identities through revalidation', async () => {
  const pageText = 'LAF-LCO and LAF-LCO';
  const handlers = {literatureSource: async () => ({document: {id: 'paper', title: 'Study', sha256: 'pdf-revision'},
    indexRevision: 'index', pageLabel: '6', pageText})};
  const link = {kind: 'literature', projectId: 'collection', documentId: 'paper', page: 6, excerpt: 'LAF-LCO'};
  const anchor = {offset: 0, length: link.excerpt.length, pageHash: '1'.repeat(64)};
  const first = await validate(handlers, {...link, pdfAnchor: anchor});
  const second = await validate(handlers, {...link, pdfAnchor: {...anchor, offset: pageText.lastIndexOf(link.excerpt)}}, [first]);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(await validate(handlers, second, [first, second]), second);
  await assert.rejects(validate(handlers, {...link, pdfAnchor: {...anchor, length: -1}}));
  await assert.rejects(validate(handlers, {...link, pdfAnchor: anchor, excerpt: 'Not on this page'}));
  await assert.rejects(validate(handlers, link));
  const page = await validate(handlers, {...link, excerpt: ''});
  assert.equal(page.verification, 'document-reference');
  assert.equal(page.pdfAnchor, undefined);
});
