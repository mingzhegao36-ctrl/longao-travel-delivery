const scenePattern = /^pa_[A-Za-z0-9_-]{22}$/;
let current = '';

export function enterPartner(options: { query?: Record<string, string>; scene?: number }) {
  const value = options.query?.scene;
  if (value === undefined && options.scene === undefined) return '';
  try {
    const decoded = decodeURIComponent(value || '');
    current = scenePattern.test(decoded) ? decoded : '';
  } catch {
    current = '';
  }
  return current;
}

export function partnerSource(previous?: { requestKey: string; partnerScene?: string } | null, key?: string) {
  // A retry belongs to its original request, including a natural entry without a scene.
  const scene = previous && previous.requestKey === key ? previous.partnerScene : current;
  return typeof scene === 'string' && scenePattern.test(scene) ? { partnerScene: scene } : {};
}
