// Resolve the URL override before either the style library or the graphics
// device loads. The original site can run Soar2 and vice versa.
export function requestedRenderer(query: URLSearchParams) {
  return query.get('renderer') ?? (String(import.meta.env.SOAR2) === 'true' ? 'soar2' : 'webgpu');
}
