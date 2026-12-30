import assert from 'node:assert/strict';
import { test } from 'node:test';

import { packPngImagesIntoIco } from './ico-file.mjs';

test('an ico file lists each image with its size, length and offset', () => {
  const smallImage = { size: 16, bytes: Buffer.from('small') };
  const largeImage = { size: 32, bytes: Buffer.from('larger image') };

  const icoFile = packPngImagesIntoIco([smallImage, largeImage]);

  const firstImageOffset = 6 + 16 * 2;
  assert.equal(icoFile.readUInt16LE(2), 1);
  assert.equal(icoFile.readUInt16LE(4), 2);
  assert.equal(icoFile.readUInt8(6), 16);
  assert.equal(icoFile.readUInt32LE(14), smallImage.bytes.length);
  assert.equal(icoFile.readUInt32LE(18), firstImageOffset);
  assert.equal(icoFile.readUInt8(22), 32);
  assert.equal(
    icoFile.readUInt32LE(34),
    firstImageOffset + smallImage.bytes.length,
  );
  assert.equal(
    icoFile.subarray(firstImageOffset).toString(),
    'smalllarger image',
  );
});
