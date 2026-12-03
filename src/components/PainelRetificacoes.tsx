// src/components/PainelRetificacoes.tsx
// Mudanças informadas no cabeçalho de cada versão (original / retificadas) de uma reunião.
import React, { useMemo, useState } from "react";
import toast from "react-hot-toast";
import type { CabecalhoPauta, NotaRetificacao, VersaoReuniao, TipoNota, ItemUnificacao } from "../services/retificacoes";
import {
  rotuloVersao,
  planejarUnificacao,
  contarAtribuicoesDaPauta,
  executarUnificacao,
} from "../services/retificacoes";

const COR_TIPO: Record<TipoNota, string> = {
  retirada: "bg-red-50 text-red-700 border-red-200",
  inclusao: "bg-emerald-50 text-emerald-700 border-emerald-200",
  atualizacao: "bg-sky-50 text-sky-700 border-sky-200",
  outro: "bg-gray-50 text-gray-700 border-gray-200",
};
const ROTULO_TIPO: Record<TipoNota, string> = {
  retirada: "Retirada",
  inclusao: "Inclusão",
  atualizacao: "Atualização",
  outro: "Outro",
};

export const TipoBadge: React.FC<{ tipo: TipoNota }> = ({ tipo }) => (
  <span className={`inline-block shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-medium ${COR_TIPO[tipo]}`}>
    {ROTULO_TIPO[tipo]}
  </span>
);

export const ListaNotas: React.FC<{
  notas: NotaRetificacao[];
  onIrParaItem?: (item: string) => void;
}> = ({ notas, onIrParaItem }) => (
  <ul className="space-y-1.5">
    {notas.map((n, i) => (
      <li key={i} className="flex items-start gap-2 text-sm">
        <TipoBadge tipo={n.tipo} />
        <span className="text-gray-800">
          {n.texto}
          {onIrParaItem && n.itens.length > 0 && (
            <span className="ml-1 whitespace-nowrap">
              {n.itens.map((it) => (
                <button
                  key={it}
                  className="ml-1 rounded border px-1 text-[11px] text-blue-700 hover:bg-blue-50"
                  onClick={() => onIrParaItem(it)}
                  title={`Ir para o item ${it}`}
                >
                  ir para {it}
                </button>
              ))}
            </span>
          )}
        </span>
      </li>
    ))}
  </ul>
);

const PainelRetificacoes: React.FC<{
  versoes: VersaoReuniao[];
  atualId: string | null;
  /** cabeçalho da pauta aberta (pode ainda não estar gravado, ex.: arquivo repetido) */
  cabecalhoAtual: CabecalhoPauta | null;
  onIrParaItem?: (item: string) => void;
  onAbrirVersao?: (id: string) => void;
  /** chamado após unificar duplicatas (para recarregar e, se preciso, abrir a entrada mantida) */
  onUnificado?: (plano: ItemUnificacao[]) => void;
}> = ({ versoes, atualId, cabecalhoAtual, onIrParaItem, onAbrirVersao, onUnificado }) => {
  const [aberto, setAberto] = useState(true);
  const [unificando, setUnificando] = useState(false);
  const plano = useMemo(() => planejarUnificacao(versoes), [versoes]);

  const nomeVersao = (v: VersaoReuniao) =>
    `${v.cabecalho ? rotuloVersao(v.cabecalho) : "sem registro"} — ${v.tituloArquivo || v.id}`;

  const unificar = async () => {
    if (!plano.length) return;
    setUnificando(true);
    try {
      const contagens = await Promise.all(
        plano.map((p) => contarAtribuicoesDaPauta(p.duplicada.id).then(String).catch(() => "?"))
      );
      const linhas = plano.map(
        (p, i) =>
          `• Apagar: ${nomeVersao(p.duplicada)}\n   → manter: ${nomeVersao(p.manter)}\n   (${contagens[i]} atribuição(ões) serão transferidas)`
      );
      const ok = window.confirm(
        `Unificar ${plano.length} entrada(s) duplicada(s) desta reunião?\n\n${linhas.join("\n\n")}\n\n` +
          `As atribuições, análises e vínculos de comparação passam para a entrada mantida. ` +
          `As entradas duplicadas são apagadas em seguida (não há como desfazer).`
      );
      if (!ok) return;
      const r = await executarUnificacao(plano);
      toast.success(`${r.apagadas} entrada(s) unificada(s); ${r.atribuicoes} atribuição(ões) transferida(s).`, { duration: 6000 });
      if (r.avisos.length)
        toast(`Etapa pulada por falta de permissão: ${r.avisos.join("; ")} (não afeta atribuições nem análises).`, { icon: "ℹ️", duration: 8000 });
      onUnificado?.(plano);
    } catch (e: any) {
      console.error(e);
      toast.error(e?.message || "Falha ao unificar as entradas.", { duration: 12000 });
      onUnificado?.([]); // recarrega a lista: entradas já unificadas antes do erro somem
    } finally {
      setUnificando(false);
    }
  };

  const lista: VersaoReuniao[] = versoes.length
    ? versoes.map((v) => (v.id === atualId && cabecalhoAtual ? { ...v, cabecalho: cabecalhoAtual } : v))
    : atualId && cabecalhoAtual
    ? [{ id: atualId, tituloArquivo: "", createdAtMs: 0, cabecalho: cabecalhoAtual }]
    : [];

  const temAlgo = lista.some((v) => v.cabecalho?.retificada || (v.cabecalho?.notas?.length ?? 0) > 0);
  const semRegistro = lista.filter((v) => !v.cabecalho);
  if (!temAlgo && !semRegistro.length) return null;
  if (!temAlgo && lista.length <= 1) return null;

  const reuniao = lista.find((v) => v.cabecalho?.reuniao)?.cabecalho?.reuniao || "";

  return (
    <div className="mb-6 rounded border border-amber-200 bg-amber-50/50">
      <button className="w-full flex items-center justify-between px-4 py-3 text-left" onClick={() => setAberto((a) => !a)}>
        <span className="font-semibold text-amber-900">
          Mudanças nas retificações{reuniao ? ` — ${reuniao}` : ""}
        </span>
        <span className="text-xs text-amber-800">
          {lista.length} entrada(s) {aberto ? "▲" : "▼"}
        </span>
      </button>
      {plano.length > 0 && (
        <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-300 bg-white px-3 py-2 text-sm">
          <span className="text-amber-900">
            Há {plano.length} entrada(s) duplicada(s) de uma mesma versão desta reunião.
          </span>
          <button
            className="rounded bg-amber-600 px-3 py-1.5 text-white hover:bg-amber-700 disabled:opacity-60"
            onClick={unificar}
            disabled={unificando}
          >
            {unificando ? "Unificando…" : "Unificar duplicatas"}
          </button>
        </div>
      )}
      {aberto && (
        <div className="px-4 pb-4 space-y-4">
          {lista.map((v) => {
            const c = v.cabecalho;
            const atual = v.id === atualId;
            return (
              <div key={v.id} className={`rounded border bg-white p-3 ${atual ? "border-amber-400 ring-1 ring-amber-300" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="font-medium text-gray-900">
                    {c ? rotuloVersao(c) : "Versão sem registro de cabeçalho"}
                    {plano.some((p) => p.duplicada.id === v.id) && (
                      <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600">duplicada</span>
                    )}
                    {atual && <span className="ml-2 text-xs text-amber-700">(aberta)</span>}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-gray-500">
                    {v.tituloArquivo && <span className="truncate max-w-[22rem]">{v.tituloArquivo}</span>}
                    {!atual && onAbrirVersao && (
                      <button className="rounded border px-2 py-0.5 hover:bg-gray-50 text-gray-700" onClick={() => onAbrirVersao(v.id)}>
                        Abrir
                      </button>
                    )}
                  </div>
                </div>
                {!c ? (
                  <div className="text-sm text-gray-600">
                    Importada antes deste registro existir. Reimporte o HTML desta versão e clique em “Reprocessar e
                    sobrescrever” para gravar as mudanças do cabeçalho.
                  </div>
                ) : !c.retificada ? (
                  <div className="text-sm text-gray-600">Pauta original.</div>
                ) : c.notas.length === 0 ? (
                  <div className="text-sm text-gray-600">O cabeçalho desta retificação não detalha as mudanças.</div>
                ) : (
                  <ListaNotas notas={c.notas} onIrParaItem={atual ? onIrParaItem : undefined} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PainelRetificacoes;
