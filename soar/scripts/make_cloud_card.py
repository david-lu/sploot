"""Packs the baked card (bake_cloud_card.py) into public/clouds/card.png: rgb the normal, a the alpha, the normals padded past the edge."""
import numpy as np, cv2, sys
R = int(sys.argv[1]); out = sys.argv[2]
fin = np.load(f'bake_final{"" if R == 1024 else "_" + str(R)}.npy'); nor = np.load(f'bake_normal{"" if R == 1024 else "_" + str(R)}.npy')
a = np.clip(fin[..., 3], 0, 1)
n = np.clip(nor[..., :3], 0, 1)
# Blender's pixels are bottom-up: the top row of the picture is the card's top.
a = a[::-1]; n = n[::-1]
# Pad the normals outward from the cloud, so filtering at its edge doesn't pull in nothing.
known = (a > 0.02).astype(np.uint8)
n8 = (n * 255 + 0.5).astype(np.uint8)
pad = cv2.inpaint(cv2.cvtColor(n8, cv2.COLOR_RGB2BGR), (1 - known) * 255, 5, cv2.INPAINT_TELEA)
pad = cv2.cvtColor(pad, cv2.COLOR_BGR2RGB)
n8 = np.where(known[..., None] > 0, n8, pad)
rgba = np.dstack([n8, (a * 255 + 0.5).astype(np.uint8)])
cv2.imwrite(out, cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA))
print('wrote', out, rgba.shape, 'alpha mean', a.mean().round(3))
