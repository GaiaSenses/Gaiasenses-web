/**
 * Catálogo puro das obras que podem tocar, na ordem dos manifestos: as
 * habilitadas, menos as desabilitadas temporariamente (PR #253,
 * `app/[locale]/map3/disabled-compositions.ts`). Todo critério escolhe só
 * dentro dele — a classe base descarta qualquer candidata de fora.
 * Só dados: não carrega React nem os sketches (.tsx).
 */
import { DECLARED_COMPOSITION_MANIFESTS } from "@/components/compositions/compositions-manifests.generated";
import { OBRAS_HABILITADAS } from "@/components/compositions/obras-habilitadas";
import { isCompositionEnabled } from "@/app/[locale]/map3/disabled-compositions";
import type { ObraDoCatalogo } from "./tipos";

export function catalogoHabilitado(): readonly ObraDoCatalogo[] {
  return Object.values(DECLARED_COMPOSITION_MANIFESTS)
    .filter(
      (manifesto) =>
        OBRAS_HABILITADAS.has(manifesto.id) && isCompositionEnabled(manifesto.id),
    )
    .map(({ id, label, attributes }) => ({ id, label, attributes }));
}
