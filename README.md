# sploot

sploot turns 3D Gaussian splats into a painting you can move through in your browser. Each splat sets the position, size, angle and colour of a brush stroke.

**[Open the demo](https://www.gsploot.com/)** or pick a scene below.

<a href="https://www.gsploot.com/?scene=utrecht"><img src="public/thumbs/utrecht.webp" width="32%" alt="Utrecht canal by eggman"></a>
<a href="https://www.gsploot.com/?scene=ginkgo"><img src="public/thumbs/ginkgo.webp" width="32%" alt="Ginkgo grove by Hyungbok Lee"></a>
<a href="https://www.gsploot.com/?scene=beach"><img src="public/thumbs/beach.webp" width="32%" alt="Ko Yao Yai beach by truefields"></a>

- **Explore.** Drag to look around, move with WASD or the arrow keys, and press F to toggle fullscreen.
- **Paint.** Pick a [preset](docs/demo.md#built-in-styles) and switch between **Gaussian splat** and **Gaussian sploot** to compare it with the original.
- **Open your own scene.** Drop a `.ply`, `.splat` or `.spz` file onto the viewer. For SOG, paste the `meta.json` or `lod-meta.json` URL in the scene picker.
- **Save or share.** Use the camera button to save a PNG or the link button to share the view. Links leave out local files.

See the [demo guide](docs/demo.md) for camera controls, custom brushes and effects.

## Run locally

Run these commands in the repository root, then open the URL Vite prints.

```sh
npm install
npm run dev
```

`npm run typecheck` checks the TypeScript code. `npm run build:demo` builds the static site. [All scripts and tests](docs/reference.md#scripts)

## Mesh painting

Run `npm run dev:mesh` or open `/mesh/` on the dev server. Drop a GLB, glTF or OBJ, or pick one of seven examples. The [mesh viewer](mesh/README.md) uses Sploot's brushes, clips strokes to the visible part of the model and can draw outlines on their own or over the paint.

## Soar

[Play Soar2](https://gsploot.com/soar2) or [play the original Soar](https://gsploot.com/soar). Both run the same wingsuit game. [Soar2](soar2/README.md) uses a WebGL2 forward renderer. Start it locally with `npm run dev:soar2` after installing [Soar’s dependencies](soar/README.md).

## Use sploot in your app

The `sploot` package on npm is a different project. Install this one from a local checkout.

1. In this repository, run `npm install` and `npm run build`.
2. In your app, run `npm install ../sploot`, adjusting the path to this repository.

Give the viewer a container such as `<div id="app" style="height: 100vh"></div>`. This TypeScript example generates a landscape locally.

```ts
import { SplootViewer, createDemoScene } from 'sploot';

const viewer = new SplootViewer({
  container: document.getElementById('app')!,
  brush: 'impressionist',
});

await viewer.setSplats(createDemoScene());
```

For a Y-down capture, replace the last line with `await viewer.load('/scene.ply', { up: [0, -1, 0] })`. The [library reference](docs/reference.md) covers supported formats, brush rules, effects, layers and [simplification](docs/reference.md#simplify-merge-similar-splats).

### WebGPU

The demo tries WebGPU first and falls back to WebGL2. The library defaults to WebGL2. See [WebGPU setup, benchmarks and shader builds](docs/reference.md#webgpu) to enable WebGPU on localhost or HTTPS.

## Credits

[Brush strokes](https://opengameart.org/content/100-grunge-brushstrokes-and-splatters-set) by Dino0040, [charcoal](https://www.metmuseum.org/art/collection/search/364390) from Léon-Augustin Lhermitte’s *The Cider Jug* at The Met, [blue noise](https://momentsingraphics.de/BlueNoise.html) by Christoph Peters and [skies](https://polyhaven.com/hdris) by Poly Haven are CC0. [Pencil marks](https://www.magnific.com/free-vector/hand-drawn-grunge-pencil-strikethrough-lines-charcoal-underlines-scribble-strokes_197876285.htm) by redgreystock on Magnific are used under the free licence with attribution.
