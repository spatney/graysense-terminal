import { base64, fromBase64 } from './app/protocol';

export interface Pair {
  room: string;
  key: CryptoKey;
}

export function randomId(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Only the room name goes to Firebase. The fragment stays between the two devices.
export function newLink(base: string) {
  return `${base}#gs1=${randomId()}.${randomId(32)}`;
}

function parts(base: string, link: string) {
  const value = link.trim();
  return value.startsWith(base) && /^#gs1=([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value.slice(base.length));
}

export function isPrivateLink(base: string, link: string) {
  return !!parts(base, link);
}

export async function readLink(base: string, link: string): Promise<Pair> {
  const match = parts(base, link);
  if (!match) throw new Error('Paste a private link from a Graysense host using this Firebase project.');
  const bytes = Uint8Array.from(match[2].match(/../g)!, (s) => parseInt(s, 16));
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { room: match[1], key };
}

const encoder = new TextEncoder();

export async function seal(key: CryptoKey, lane: string, data: unknown, compress = false) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let plain = encoder.encode(JSON.stringify(data));
  if (compress && plain.length > 2048) {
    const stream = new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'));
    plain = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(lane) }, key, plain);
  // The IV is 12 bytes, so its base64 encoding has no trailing padding.
  return base64(iv) + base64(new Uint8Array(body));
}

export async function unseal(key: CryptoKey, lane: string, packet: string): Promise<unknown> {
  const bytes = fromBase64(packet);
  const body = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(lane) }, key, bytes.subarray(12));
  if (new Uint8Array(body)[0] === 0x1f) {
    const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).json();
  }
  return JSON.parse(new TextDecoder().decode(body));
}
