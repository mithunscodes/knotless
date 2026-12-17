// Just enough CBOR (RFC 8949) to read a WebAuthn attestation object and a
// COSE key: integers, byte and text strings, arrays, maps and simple values.
// Definite lengths only, as WebAuthn requires canonical CBOR.

export type Cbor = number | Uint8Array | string | Cbor[] | Map<Cbor, Cbor> | boolean | null;

export function decodeCbor(bytes: Uint8Array): Cbor {
  let offset = 0;

  const fail = (why: string): never => {
    throw new Error(`Bad CBOR: ${why}`);
  };

  const length = (info: number): number => {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : fail("unsupported length");
    if (offset + size > bytes.length) fail("truncated");
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[offset++];
    return n;
  };

  const item = (): Cbor => {
    if (offset >= bytes.length) fail("truncated");
    const head = bytes[offset++];
    const major = head >> 5;
    const info = head & 0x1f;
    switch (major) {
      case 0:
        return length(info);
      case 1:
        return -1 - length(info);
      case 2: {
        const n = length(info);
        if (offset + n > bytes.length) fail("truncated");
        return bytes.slice(offset, (offset += n));
      }
      case 3: {
        const n = length(info);
        if (offset + n > bytes.length) fail("truncated");
        return new TextDecoder().decode(bytes.slice(offset, (offset += n)));
      }
      case 4:
        return Array.from({ length: length(info) }, item);
      case 5: {
        const map = new Map<Cbor, Cbor>();
        for (let n = length(info); n > 0; n--) map.set(item(), item());
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        return fail("unsupported simple value");
      default:
        return fail("unsupported type");
    }
  };

  return item();
}
