import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeBoxAddressRefusals, readBoxName } from './recording-rules.mjs';

describe('the box a demo records on', () => {
  for (const address of [
    'http://taldain:7000',
    'http://taldain.local:7000/',
    'http://TALDAIN:7000',
  ]) {
    it(`records on the dev box at ${address}`, () => {
      assert.deepEqual(describeBoxAddressRefusals(address), []);
    });
  }

  for (const host of ['elantris', 'patji', 'braize']) {
    it(`refuses ${host}, a production box`, () => {
      assert.match(
        describeBoxAddressRefusals(`http://${host}:7000`).join(' '),
        new RegExp(`names ${host}, a production box`),
      );
    });
  }

  it('refuses a box given by number, since it could be any of them', () => {
    assert.match(
      describeBoxAddressRefusals('http://192.168.2.50:7000').join(' '),
      /is not a dev box. Give one by name: http:\/\/taldain:7000/,
    );
  });

  it('refuses the local stack, which has walkthroughs of its own', () => {
    assert.match(
      describeBoxAddressRefusals('http://localhost:4230').join(' '),
      /is not a dev box/,
    );
  });

  for (const address of [
    'http://taldain.192.168.2.10.nip.io:7000',
    'http://taldain.example.lan:7000',
    'http://taldain.:7000',
  ]) {
    it(`refuses ${address}, which only starts with a dev box's name`, () => {
      assert.match(
        describeBoxAddressRefusals(address).join(' '),
        /is not a dev box/,
      );
    });
  }

  it('refuses a dev box name under a production box', () => {
    assert.match(
      describeBoxAddressRefusals('http://taldain.elantris.lan:7000').join(' '),
      /names elantris, a production box/,
    );
  });

  it('refuses an address with a password, and never repeats it', () => {
    const refusals = describeBoxAddressRefusals(
      'http://someone:hunter2@taldain:7000',
    ).join(' ');
    assert.match(refusals, /carries a username or password/);
    assert.doesNotMatch(refusals, /hunter2|someone/);
  });

  it('refuses an address that is not on the web', () => {
    assert.match(
      describeBoxAddressRefusals('file://taldain/etc').join(' '),
      /is not a web address/,
    );
  });

  it('refuses something that is not an address', () => {
    assert.match(describeBoxAddressRefusals('').join(' '), /is not an address/);
  });
});

describe('the name of the box a demo records on', () => {
  it('drops the local domain and the case', () => {
    assert.equal(readBoxName('http://TALDAIN.local:7000'), 'taldain');
  });
});
