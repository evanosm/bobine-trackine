// Le manifeste du plugin, relu depuis ses propres fichiers (la CSP de Bobine autorise un plugin à
// lire les siens) : sa plage `engines.bobine` dit quelle Bobine au moins le charge.

/** Plage `engines.bobine` du manifeste, relu à côté de `script` (`dist/…`), ou `null`. */
export async function bobineEngines(script: string): Promise<string | null> {
  try {
    const response = await fetch(new URL("../bobine.json", script));
    const manifest = (await response.json()) as { engines?: { bobine?: unknown } };
    const range = manifest.engines?.bobine;
    return typeof range === "string" ? range : null;
  } catch {
    return null;
  }
}

/** Adresse du script en cours (à lire au chargement : `currentScript` n'existe qu'alors). */
export function scriptUrl(): string {
  const current = typeof document !== "undefined" ? document.currentScript : null;
  return current instanceof HTMLScriptElement && current.src ? current.src : location.href;
}
