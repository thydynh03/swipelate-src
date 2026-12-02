import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contact, validate} from '../src/contact.js';

const body = {topic: 'bug', message: 'Popup closes unexpectedly', elapsed: 4000, lang: 'en'};
test('optional app context is validated and stays readable in the existing inbox', () => {
  assert.equal(validate(body).message.version, '');
  assert.equal(validate({...body, version: '0.1.43'}).message.version, '0.1.43');
  assert.equal(validate({...body, app_version: '0.1.44-beta.1+test'}).message.version, '0.1.44-beta.1+test');
  for (const os of ['windows', 'macos']) {
    assert.equal(validate({...body, app_version: '0.1.44-beta.1', os}).message.version, `0.1.44-beta.1 / ${os}`);
    assert.equal(validate({...body, os}).message.version, os);
  }
  for (const os of ['linux', 'Windows', '<script>', 1, {}, ['windows']]) {
    assert.equal(validate({...body, os}).status, 400);
  }
  for (const app_version of ['<script>', '0.1.44\n', '1'.repeat(25), 44, {}, '0.1']) {
    for (const lang of ['en', 'vi']) assert.equal(validate({...body, app_version, lang}).status, 400);
  }
});

test('contact submission persists validated version/OS without device or personal metadata', async () => {
  const saved = [];
  const DB = {
    prepare(sql) {
      return {bind(...args) {this.args = args; return this;},
        async first() {return sql.includes('salts') ? {salt: 'test-salt'} : {total: 0, mine: 0};},
        async run() {return {};}, sql};
    },
    async batch(statements) {
      saved.push(...statements);
      return statements.map(s => ({results: s.sql.startsWith('SELECT salt') ? [{salt: 'test-salt'}] : []}));
    },
  };
  const response = await contact(new Request('https://example.test/contact', {
    method: 'POST', headers: {'cf-connecting-ip': '192.0.2.123'},
    body: JSON.stringify({...body, app_version: '0.1.44', os: 'windows', device_id: 'must-not-store'}),
  }), {DB});
  assert.equal(response.status, 200);
  const insert = saved.find(s => s.sql.startsWith('INSERT INTO contact_messages'));
  assert.ok(insert);
  assert.equal(insert.args[4], body.message);
  assert.equal(insert.args[5], '0.1.44 / windows');
  assert.ok(!JSON.stringify(saved).includes('must-not-store'));
});
