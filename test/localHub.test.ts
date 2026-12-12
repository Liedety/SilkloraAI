import test from 'node:test';
import assert from 'node:assert/strict';

import {
  localHubHeaders,
  normalizeHubKey,
  parseHubConnectString,
  withHubKey,
} from '../src/services/ai/localHub.ts';

test('parseHubConnectString extracts URL and normalized key from QR URL', () => {
  const parsed = parseHubConnectString('http://192.168.0.5:8081/v1?key=abcd-efgh-jkmn');
  assert.deepEqual(parsed, {
    baseUrl: 'http://192.168.0.5:8081/v1',
    key: 'ABCD-EFGH-JKMN',
  });
});

test('parseHubConnectString normalizes bare host:port without key', () => {
  const parsed = parseHubConnectString('192.168.0.5:8080');
  assert.deepEqual(parsed, {
    baseUrl: 'http://192.168.0.5:8080/v1',
  });
});

test('normalizeHubKey formats 12-char alphanumeric code', () => {
  assert.equal(normalizeHubKey('abcdefghjkmn'), 'ABCD-EFGH-JKMN');
  assert.equal(normalizeHubKey('ab-cd-ef-gh-jk-mn'), 'ABCD-EFGH-JKMN');
  assert.equal(normalizeHubKey('  '), '');
});

test('localHubHeaders sets Authorization and X-Silklora-Key only when key provided', () => {
  const empty = localHubHeaders('');
  assert.equal(empty.Authorization, undefined);
  assert.equal(empty['X-Silklora-Key'], undefined);

  const authed = localHubHeaders('abcdefghjkmn');
  assert.equal(authed['X-Silklora-Key'], 'ABCD-EFGH-JKMN');
  assert.equal(authed.Authorization, 'Bearer ABCD-EFGH-JKMN');
});

test('withHubKey appends ?key= on URL paths and leaves data URIs untouched', () => {
  assert.equal(
    withHubKey('/v1/images/files/a.png', 'abcdefghjkmn'),
    '/v1/images/files/a.png?key=ABCD-EFGH-JKMN'
  );
  assert.equal(
    withHubKey('http://192.168.1.5:8080/v1/images/files/a.png', 'abcdefghjkmn'),
    'http://192.168.1.5:8080/v1/images/files/a.png?key=ABCD-EFGH-JKMN'
  );
  const dataUrl = 'data:image/png;base64,AAAA';
  assert.equal(withHubKey(dataUrl, 'abcdefghjkmn'), dataUrl);
});
