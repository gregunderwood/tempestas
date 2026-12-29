const HEADER_BYTES = 6;
const DIRECTORY_ENTRY_BYTES = 16;
const ICON_RESOURCE_TYPE = 1;
const COLOUR_PLANES = 1;
const BITS_PER_PIXEL = 32;

export function packPngImagesIntoIco(pngImages) {
  const directoryBytes =
    HEADER_BYTES + DIRECTORY_ENTRY_BYTES * pngImages.length;
  const directory = Buffer.alloc(directoryBytes);
  directory.writeUInt16LE(0, 0);
  directory.writeUInt16LE(ICON_RESOURCE_TYPE, 2);
  directory.writeUInt16LE(pngImages.length, 4);

  let imageOffset = directoryBytes;
  pngImages.forEach((pngImage, imageIndex) => {
    const entryOffset = HEADER_BYTES + DIRECTORY_ENTRY_BYTES * imageIndex;
    directory.writeUInt8(pngImage.size, entryOffset);
    directory.writeUInt8(pngImage.size, entryOffset + 1);
    directory.writeUInt8(0, entryOffset + 2);
    directory.writeUInt8(0, entryOffset + 3);
    directory.writeUInt16LE(COLOUR_PLANES, entryOffset + 4);
    directory.writeUInt16LE(BITS_PER_PIXEL, entryOffset + 6);
    directory.writeUInt32LE(pngImage.bytes.length, entryOffset + 8);
    directory.writeUInt32LE(imageOffset, entryOffset + 12);
    imageOffset += pngImage.bytes.length;
  });

  return Buffer.concat([
    directory,
    ...pngImages.map((pngImage) => pngImage.bytes),
  ]);
}
