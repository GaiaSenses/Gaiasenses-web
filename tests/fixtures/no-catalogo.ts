/**
 * O estudo (2026-11-15) é anterior à PR #253 e sorteia entre todas as obras da
 * lista da categoria. Hoje só tocam as obras do catálogo (as desabilitadas
 * temporariamente saem). Para comparar um critério com o estudo, restringe-se a
 * distribuição do estudo ao catálogo e renormaliza-se — que é exatamente o que a
 * produção faz.
 */
import { catalogoHabilitado } from "../../lib/criterios/catalogo";

export function probsNoCatalogo(probs: Record<string, number>): Record<string, number> {
  const noCatalogo = new Set<string>(catalogoHabilitado().map((obra) => obra.id));
  const restantes = Object.entries(probs).filter(([obra]) => noCatalogo.has(obra));
  const soma = restantes.reduce((total, [, p]) => total + p, 0);
  return Object.fromEntries(restantes.map(([obra, p]) => [obra, p / soma]));
}
