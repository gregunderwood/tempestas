import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeBoxAddressRefusals } from './recording-rules.mjs';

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
        new RegExp(`is ${host}, a production box`),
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

  it('refuses something that is not an address', () => {
    assert.match(describeBoxAddressRefusals('').join(' '), /is not an address/);
  });
});
