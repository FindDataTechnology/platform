// CI unit lane: the ?domain= handoff contract (domain-demo-core-flow 7.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDomainEntry } from '../web/src/lib/domainEntry.ts';

test('parses a full domain handoff', () => {
  const e = parseDomainEntry('?domain=erp&prompt=%E4%BD%A0%E5%A5%BD&autosend=1');
  assert.deepEqual(e, { domain: 'erp', prompt: '你好', autosend: true, context: null });
});

test('missing/blank domain is null, not an empty string', () => {
  assert.equal(parseDomainEntry('?domain=').domain, null);
  assert.equal(parseDomainEntry('').domain, null);
});

test('autosend only literal 1', () => {
  assert.equal(parseDomainEntry('autosend=true').autosend, false);
  assert.equal(parseDomainEntry('autosend=1').autosend, true);
});

test('blank prompt is dropped', () => {
  assert.equal(parseDomainEntry('?prompt=%20').prompt, null);
});
