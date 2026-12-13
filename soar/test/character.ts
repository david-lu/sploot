import { Texture, TextureLoader } from 'three';
import { beforeAll, vi } from 'vitest';
import { Character } from '../src/character';

// Use the game's rig and clips. Only the browser's texture decoding needs a stand-in.
export function useCharacter() {
  const nessa = new Character();
  beforeAll(async () => {
    const fs = await import(/* @vite-ignore */ 'node:fs' as string);
    const fetch = globalThis.fetch;
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('ProgressEvent', Event);
    vi.stubGlobal('createImageBitmap', async () => ({}));
    vi.stubGlobal('fetch', async (input: string | Request) => {
      const url = typeof input === 'string' ? input : input.url;
      return url.startsWith('file:') ? new Response(fs.readFileSync(new URL(url))) : fetch(input);
    });
    const texture = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(new Texture());
    try {
      const monet = new URL('../../monet/public/', import.meta.url).href;
      const clips = new URL('../public/animations/', import.meta.url).href;
      await nessa.load(monet + 'characters/nessa-glider.glb', monet + 'animations/iglesias.glb',
        clips + 'leap.glb', clips + 'ual1.glb', clips + 'moves.glb');
    } finally {
      vi.unstubAllGlobals();
      texture.mockRestore();
    }
  });
  return nessa;
}
