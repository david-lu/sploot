import { Texture } from 'three';
import { SkyWhale } from '../src/whale';

const fs = await import(/* @vite-ignore */ 'node:fs' as string);
const file: Uint8Array = fs.readFileSync(new URL('../public/characters/whale.bin', import.meta.url));

/** The whale from its baked skin. Node has no decoder for the colour map. */
export function skyWhale() {
  return new SkyWhale(file.slice().buffer, new Texture());
}
