const assetResolvers = new Map<string, (asset: string) => string | undefined>();

export function registerAssetResolver(
  resolve: (asset: string) => string | undefined,
) {
  const baseUrl = `photosynth-local:${crypto.randomUUID()}/`;
  assetResolvers.set(baseUrl, resolve);
  return { baseUrl, unregister: () => assetResolvers.delete(baseUrl) };
}

export function assetUrl(baseUrl: string, asset: string) {
  if (baseUrl.startsWith("photosynth-local:")) {
    return assetResolvers.get(baseUrl)?.(asset) ?? "about:blank";
  }
  return new URL(
    asset,
    new URL(baseUrl, globalThis.location?.href ?? "http://localhost/"),
  ).href;
}
