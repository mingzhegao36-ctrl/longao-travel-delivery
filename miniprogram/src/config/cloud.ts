// Source stays local-only; cloud previews use a separate build copy.
// These identifiers are not passwords; do not put AppSecret or database credentials here.
export const cloudConfig = {
  localOnly: true,
  environment: 'longao-test-d7g54t8aa2fc07d2b',
  service: 'longao-api-test',
  useInDevtools: false,
};
