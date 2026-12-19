// Links to a splat on a site, turned into the file they show. Each site here
// lets a page on another site read its files (CORS); those that don't are
// named, so the reason it can't open is clear. SuperSplat links are handled in
// main.ts (they need a search for the scene's files).

export interface Link {
  /** The file to load. */
  url: string;
  /** What to call the scene. */
  name: string;
  /** Which way is up, when the site says: y up (`'y'`) or y down (`'-y'`, as 3DGS training writes). */
  up?: 'y' | '-y';
}

/** A link's file name (the last part of its path, decoded, so encoded folders don't show). */
export function fileName(url: string) {
  const path = url.split(/[?#]/)[0];
  let last = path.split('/').filter(Boolean).pop() ?? url;
  try { last = decodeURIComponent(last); } catch { /* not encoded */ }
  return last.split('/').filter(Boolean).pop() ?? last;
}

/** Sites that keep their splats where other pages can't read them, with what to say. */
const CLOSED: [RegExp, string][] = [
  [/(^|\.)storysplat\.com$/i, "StorySplat doesn't let other sites look up its scenes."],
  [/(^|\.)splatmart\.(com|xyz|app)$/i, "SplatMart doesn't let other sites read its scenes."],
];

/**
 * The file behind a link to a scene on Polycam, Hugging Face or GitHub, or
 * null for any other link (opened as it is). Throws for a site that can't be
 * read from here.
 */
export async function resolveLink(src: string, signal: AbortSignal): Promise<Link | null> {
  let u: URL;
  try { u = new URL(src); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);

  for (const [re, why] of CLOSED) if (re.test(host)) throw new Error(why);

  // Polycam: poly.cam/capture/<id> or poly.cam/explore/capture/<id>/<name>. A
  // Gaussian splat capture's file is its raw.splat (a header, then antimatter
  // rows), y up.
  if (/(^|\.)poly\.cam$/i.test(host)) {
    const at = parts.indexOf('capture');
    const id = at >= 0 ? parts[at + 1] : undefined;
    if (!id || !/^[0-9a-f-]{8,}$/i.test(id)) return null;
    const slug = parts[at + 2];
    const name = slug ? decodeURIComponent(slug).replace(/[-_]+/g, ' ') : `Polycam ${id.slice(0, 8)}`;
    return { url: `https://poly.cam/api/capture/${id}/artifacts/raw.splat`, name, up: 'y' };
  }

  // Hugging Face: a file's page (…/blob/<rev>/<path>) to the file (…/resolve/…),
  // in a model, dataset or Space repo.
  if (/(^|\.)huggingface\.co$/i.test(host) || host === 'hf.co') {
    const i = parts.indexOf('blob');
    if (i < 0) return null;
    parts[i] = 'resolve';
    const url = `https://huggingface.co/${parts.join('/')}`;
    return { url, name: fileName(url) };
  }

  // GitHub: a file's page (github.com/<owner>/<repo>/blob|raw/<ref>/<path>) to
  // raw.githubusercontent.com, which other pages can read. A file kept in Git
  // LFS is only a pointer there; its bytes are on media.githubusercontent.com.
  if (host === 'github.com' || host === 'www.github.com') {
    const [owner, repo, kind, ...rest] = parts;
    if (!owner || !repo || (kind !== 'blob' && kind !== 'raw') || rest.length < 2) return null;
    const path = rest.join('/');
    const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${path}`;
    return { url: (await isLfsPointer(raw, signal)) ? `https://media.githubusercontent.com/media/${owner}/${repo}/${path}` : raw, name: fileName(path) };
  }
  if (host === 'raw.githubusercontent.com' && parts.length >= 4) {
    const [owner, repo, ...rest] = parts;
    const path = rest.join('/');
    return { url: (await isLfsPointer(src, signal)) ? `https://media.githubusercontent.com/media/${owner}/${repo}/${path}` : src, name: fileName(path) };
  }
  return null;
}

/** Whether a file on raw.githubusercontent.com is a Git LFS pointer (read from its first bytes). */
async function isLfsPointer(url: string, signal: AbortSignal) {
  try {
    const res = await fetch(url, { signal, headers: { Range: 'bytes=0-63' } });
    if (!res.ok) return false;
    const head = new TextDecoder().decode((await res.arrayBuffer()).slice(0, 64));
    return head.startsWith('version https://git-lfs');
  } catch {
    return false;
  }
}
