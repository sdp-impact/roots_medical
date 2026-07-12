import * as FileSystem from 'expo-file-system/legacy';
import { decode } from 'base64-arraybuffer';

export interface LocalFileContents {
  base64: string;
  arrayBuffer: ArrayBuffer;
  byteLength: number;
}

// Reads a local file:// URI (e.g. output from expo-image-picker /
// expo-image-manipulator) into memory as base64 + an ArrayBuffer.
//
// Deliberately NOT `fetch(uri).blob()` — React Native's fetch cannot
// reliably read local file:// URIs into a Blob on Android (a long-standing
// RN networking-layer limitation: file:// isn't routed through the same
// path as http(s)/data: URIs there). It works fine on iOS and web, which is
// exactly why this went undetected until real Android device testing —
// see docs/SECURITY_GUIDE.md / docs/ROADMAP.md's device-testing caveats.
// `expo-file-system`'s native module reads the file directly, sidestepping
// the networking layer entirely.
export async function readLocalFile(uri: string): Promise<LocalFileContents> {
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const arrayBuffer = decode(base64);
  return { base64, arrayBuffer, byteLength: arrayBuffer.byteLength };
}
