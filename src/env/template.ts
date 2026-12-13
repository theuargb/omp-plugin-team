// Config templating for environment commands: only these placeholders are ours; every other `${…}` is left for bash.

export interface TemplateVars {
  slot: number;
  checkout: string;
  name: string;
  env: string;
}

/** `${slot}`, `${checkout}`, `${name}`, `${env}`, `${port:N}` (= N + slot). */
export function expand(text: string, v: TemplateVars): string {
  return text.replace(/\$\{(slot|checkout|name|env|port:(\d+))\}/g, (_m, key: string, port?: string) => {
    if (port !== undefined) return String(Number(port) + v.slot);
    return String(v[key as keyof TemplateVars]);
  });
}
