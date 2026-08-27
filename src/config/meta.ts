/**
 * Versão Graph padrão da release.
 *
 * O binding META_GRAPH_VERSION continua sendo a autoridade operacional para
 * permitir rollback explícito, mas qualquer instalação sem override nasce
 * nesta versão. Mantenha este valor alinhado com os arquivos Wrangler; o gate
 * tests-node/meta-graph-version.node.test.ts impede divergência.
 */
export const DEFAULT_META_GRAPH_VERSION = "v26.0";

export function resolveMetaGraphVersion(value?: string): string {
  const candidate = value?.trim() || DEFAULT_META_GRAPH_VERSION;
  if (!/^v\d+\.\d+$/.test(candidate)) throw new Error("versão Graph inválida");
  return candidate;
}
