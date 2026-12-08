"""Reproduce Kenney-character-a.glb from the official Blocky Characters 2.0 ZIP."""

import argparse
import json
import struct
from pathlib import Path
from zipfile import ZipFile


def pad(data, byte):
    return data + byte * (-len(data) % 4)


def chunk(kind, data):
    return struct.pack('<I4s', len(data), kind) + data


def embed(archive):
    with ZipFile(archive) as files:
        folder = 'Models/GLB format/'
        glb = files.read(folder + 'character-a.glb')
        texture = files.read(folder + 'Textures/texture-a.png')

    magic, version, file_length = struct.unpack_from('<4sII', glb)
    json_length, json_kind = struct.unpack_from('<I4s', glb, 12)
    bin_header = 20 + json_length
    bin_length, bin_kind = struct.unpack_from('<I4s', glb, bin_header)
    if (magic, version, file_length, json_kind, bin_kind) != (b'glTF', 2, len(glb), b'JSON', b'BIN\0'):
        raise ValueError('Expected the original Kenney GLB with JSON and BIN chunks')
    binary = glb[bin_header + 8:]
    doc = json.loads(glb[20:bin_header])
    image, = doc['images']
    buffer, = doc['buffers']
    if len(binary) != bin_length or buffer['byteLength'] != bin_length or image['uri'] != 'Textures/texture-a.png':
        raise ValueError('Unexpected texture or buffer in character-a.glb')

    offset = len(binary)
    views = doc['bufferViews']
    del image['uri']
    image.update(bufferView=len(views), mimeType='image/png')
    views.append(dict(buffer=0, byteOffset=offset, byteLength=len(texture)))
    binary = pad(binary + texture, b'\0')
    buffer['byteLength'] = len(binary)
    payload = chunk(b'JSON', pad(json.dumps(doc, separators=(',', ':')).encode(), b' ')) + chunk(b'BIN\0', binary)
    return struct.pack('<4sII', b'glTF', 2, 12 + len(payload)) + payload


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.write_bytes(embed(args.archive))
