// src/services/retificacoes.ts
// Registro das mudanças informadas no cabeçalho das pautas retificadas.
//
// Nas agendas retificadas, o SEI traz logo abaixo do título ("AGENDA RETIFICADA",
// "AGENDA RETIFICADA - 2ª Versão") uma lista de notas — uma por mudança — antes
// do item 1. Ex.: "Item 2.3 - Retirada de pauta dos seguintes pleitos: NCM ...".
// Cada versão lista apenas o que mudou em relação à versão anterior.

import {
  getFirestore,
  collection,
  getDocs,
  getDoc,
  query,
  where,
  doc,
  writeBatch,
  deleteDoc,
} from "firebase/firestore";

export type CitacaoNcm = { ncm: string; ncmFmt: string; descricao: string };

export type TipoNota = "inclusao" | "retirada" | "atualizacao" | "outro";

export type NotaRetificacao = {
  texto: string;
  /** Itens da pauta citados no início da nota ("Itens 2.1.1 e 2.1.2" -> ["2.1.1","2.1.2"]). */
  itens: string[];
  /** NCMs citadas na nota, com a descrição entre parênteses quando houver. */
  ncms: CitacaoNcm[];
  tipo: TipoNota;
};

export type CabecalhoPauta = {
  /** "AGENDA", "AGENDA RETIFICADA", "AGENDA RETIFICADA - 2ª Versão" */
  titulo: string;
  retificada: boolean;
  /** 0 = original; 1 = 1ª retificação; 2 = "2ª Versão" etc. */
  versao: number;
  reuniao: string;
  dataLocal: string;
  notas: NotaRetificacao[];
};

const norm = (s?: any) => String(s ?? "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
const onlyDigits = (s?: any) => String(s ?? "").replace(/\D+/g, "");

function tipoDaNota(texto: string): TipoNota {
  if (/retirad/i.test(texto)) return "retirada";
  if (/inclus|inclu[ií]d/i.test(texto)) return "inclusao";
  if (/atualiza/i.test(texto)) return "atualizacao";
  return "outro";
}

function itensDaNota(texto: string): string[] {
  // "Item 2.3 - ...", "Itens 2.1.1 e 2.1.2 - ...", "Item 2.1.2.1 - ..."
  const m = texto.match(/^\s*Ite(?:m|ns)\s+(.+?)\s+[-–—]\s/i);
  if (!m) return [];
  return Array.from(new Set(m[1].match(/\d+(?:\.\d+)*/g) || []));
}

function ncmsDaNota(texto: string): CitacaoNcm[] {
  // "NCM 3808.62.90 (Inseticida ...)" — aceita espaço solto como em "8505. 11.00"
  const out: CitacaoNcm[] = [];
  const rx = /(\d{4})\.\s?(\d{2})\.\s?(\d{2})\s*(\(([^()]*(?:\([^()]*\)[^()]*)*)\))?/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(texto))) {
    const ncm = `${m[1]}${m[2]}${m[3]}`;
    out.push({ ncm, ncmFmt: `${m[1]}.${m[2]}.${m[3]}`, descricao: norm(m[5] || "") });
  }
  return out;
}

export function montarNota(texto: string): NotaRetificacao {
  const t = norm(texto);
  return { texto: t, itens: itensDaNota(t), ncms: ncmsDaNota(t), tipo: tipoDaNota(t) };
}

/** Lê título, versão e notas de retificação do HTML da pauta. */
export function extrairCabecalho(html: string): CabecalhoPauta {
  const dom = new DOMParser().parseFromString(html, "text/html");
  const paragrafos = Array.from(dom.body?.querySelectorAll("p") || []).filter((p) => !p.closest("table"));

  // fim do cabeçalho: primeiro título de item ("1. aprovação DA ATA ...")
  const fim = paragrafos.findIndex((p) => {
    const t = norm(p.textContent);
    return /Fundo_Cinza/i.test(p.className) || /^1\.\s+\S/.test(t);
  });
  const cab = fim >= 0 ? paragrafos.slice(0, fim) : paragrafos.slice(0, 40);

  const iTitulo = cab.findIndex((p) => /^AGENDA\b/i.test(norm(p.textContent)));
  const titulo = iTitulo >= 0 ? norm(cab[iTitulo].textContent) : "";
  const retificada = /RETIFICAD/i.test(titulo);
  const mv = titulo.match(/(\d+)\s*[ªa°º]?\s*Vers[ãa]o/i);
  const versao = retificada ? (mv ? parseInt(mv[1], 10) : 1) : 0;

  const reuniao = norm(cab.find((p) => /Reuni[ãa]o/i.test(norm(p.textContent)))?.textContent);
  const dataLocal = norm(cab.find((p) => /^\d{2}\/\d{2}\/\d{4}/.test(norm(p.textContent)))?.textContent);

  // Notas: parágrafos com estilo de nota do SEI; se o estilo mudar, usa os
  // parágrafos entre o título e o item 1 que não sejam o próprio título/data.
  let notasEls = cab.filter((p) => /Nota_Rodape/i.test(p.className));
  if (!notasEls.length && retificada) {
    notasEls = cab.slice(iTitulo + 1).filter((p) => {
      const t = norm(p.textContent);
      if (!t) return false;
      if (/Centralizado/i.test(p.className)) return false;
      if (t === reuniao || t === dataLocal) return false;
      return true;
    });
  }
  const notas = notasEls.map((p) => montarNota(p.textContent || "")).filter((n) => n.texto);

  return { titulo, retificada, versao, reuniao, dataLocal, notas };
}

export function rotuloVersao(c?: Partial<CabecalhoPauta> | null): string {
  if (!c || !c.retificada) return "Original";
  return c.versao && c.versao > 1 ? `Retificada (${c.versao}ª versão)` : "Retificada";
}

/** Número inicial do título da seção ("2.1.1 Pleitos em análise" -> "2.1.1"). */
export function numeroDaSecao(titulo?: string | null): string {
  const m = norm(titulo).match(/^(\d+(?:\.\d+)*)/);
  return m ? m[1] : "";
}

function itemCobreSecao(item: string, numSecao: string) {
  return !!numSecao && (numSecao === item || numSecao.startsWith(item + "."));
}

/** Notas que citam a seção (pelo número do item). */
export function notasDaSecao(notas: NotaRetificacao[] = [], tituloSecao?: string | null) {
  const num = numeroDaSecao(tituloSecao);
  if (!num) return [];
  return notas.filter((n) => n.itens.some((i) => itemCobreSecao(i, num)));
}

/** Notas que citam a NCM do pleito (com as descrições que acompanham essa NCM). */
export function notasDoPleito(notas: NotaRetificacao[] = [], ncm?: string | null) {
  const n8 = onlyDigits(ncm).slice(0, 8);
  if (n8.length !== 8) return [];
  return notas
    .map((n) => ({ nota: n, citacoes: n.ncms.filter((c) => c.ncm === n8) }))
    .filter((x) => x.citacoes.length > 0);
}

export type VersaoReuniao = {
  id: string;
  tituloArquivo: string;
  createdAtMs: number;
  cabecalho: CabecalhoPauta | null;
};

const toMillis = (t: any): number => {
  if (!t) return 0;
  if (typeof t === "number") return t;
  if (t instanceof Date) return t.getTime();
  if (t?.toDate) return t.toDate().getTime();
  if (t?.seconds) return t.seconds * 1000;
  return 0;
};

/** Todas as versões gravadas da mesma reunião (mesmo campo `meeting`), em ordem. */
export async function carregarVersoesDaReuniao(meeting?: string | null): Promise<VersaoReuniao[]> {
  const m = norm(meeting);
  if (!m) return [];
  const snap = await getDocs(query(collection(getFirestore(), "pautas"), where("meeting", "==", meeting)));
  const lista = snap.docs.map((d) => {
    const v = d.data() as any;
    return {
      id: d.id,
      tituloArquivo: String(v?.tituloArquivo || ""),
      createdAtMs: toMillis(v?.createdAt),
      cabecalho: (v?.cabecalho as CabecalhoPauta) || null,
    };
  });
  // com cabeçalho primeiro (original, retificada, 2ª versão...), depois as sem registro
  return lista.sort((a, b) => {
    const va = a.cabecalho ? a.cabecalho.versao : 1000;
    const vb = b.cabecalho ? b.cabecalho.versao : 1000;
    if (va !== vb) return va - vb;
    return a.createdAtMs - b.createdAtMs;
  });
}

const foldWords = (s?: string | null) =>
  norm(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 3);

/**
 * Quando a nota cita a mesma NCM várias vezes (ex.: 15 soluções na 3004.90.99),
 * fica com as citações cuja descrição mais se parece com o produto do pleito.
 */
export function citacoesDoProduto(citacoes: CitacaoNcm[], produto?: string | null): CitacaoNcm[] {
  if (citacoes.length <= 1) return citacoes;
  const prod = new Set(foldWords(produto));
  if (!prod.size) return citacoes;
  const scored = citacoes.map((c) => ({ c, s: foldWords(c.descricao).filter((w) => prod.has(w)).length }));
  const best = Math.max(...scored.map((x) => x.s));
  return best > 0 ? scored.filter((x) => x.s === best).map((x) => x.c) : citacoes;
}

export type AlertaRetificacao = {
  versaoId: string;
  rotulo: string;
  nota: NotaRetificacao;
  citacoes: CitacaoNcm[];
};

/** Notas de todas as versões da reunião que citam a NCM do pleito. */
export function alertasDoPleito(
  versoes: VersaoReuniao[],
  p: { ncm?: string | null; produto?: string | null }
): AlertaRetificacao[] {
  const out: AlertaRetificacao[] = [];
  for (const v of versoes) {
    if (!v.cabecalho?.retificada) continue;
    for (const { nota, citacoes } of notasDoPleito(v.cabecalho.notas, p.ncm)) {
      out.push({ versaoId: v.id, rotulo: rotuloVersao(v.cabecalho), nota, citacoes: citacoesDoProduto(citacoes, p.produto) });
    }
  }
  return out;
}

/* ===================== Duplicatas da mesma versão ===================== */

/** Nº do documento SEI no nome do arquivo ("… (SEI nº 65751561).html", "[1]-65751561_Agenda.html"). */
export function numeroSeiDoArquivo(nome?: string | null): string {
  const m = String(nome ?? "").match(/(\d{7,10})/);
  return m ? m[1] : "";
}

/** Versão de uma entrada sem cabeçalho gravado, deduzida do nome do arquivo. */
function versaoPeloNomeDoArquivo(nome: string): { retificada: boolean; versao: number } {
  const retificada = /retificad/i.test(nome);
  const mv = nome.match(/(\d+)\s*[ªa°º]?\s*Vers[ãa]o/i);
  return { retificada, versao: retificada ? (mv ? parseInt(mv[1], 10) : 1) : 0 };
}

export type ItemUnificacao = { duplicada: VersaoReuniao; manter: VersaoReuniao };

/**
 * Para cada versão da reunião, mantém uma entrada (a mais recente com cabeçalho)
 * e marca as demais como duplicadas. Entradas sem cabeçalho são associadas pelo
 * nº SEI do arquivo ou, na falta dele, pela versão indicada no nome do arquivo.
 */
export function planejarUnificacao(versoes: VersaoReuniao[]): ItemUnificacao[] {
  const comCab = versoes.filter((v) => v.cabecalho);
  const chave = (c: { retificada: boolean; versao: number }) => `${c.retificada ? 1 : 0}|${c.versao}`;

  const manterPorVersao = new Map<string, VersaoReuniao>();
  for (const v of [...comCab].sort((a, b) => b.createdAtMs - a.createdAtMs)) {
    const k = chave(v.cabecalho!);
    if (!manterPorVersao.has(k)) manterPorVersao.set(k, v);
  }
  const keepIds = new Set(Array.from(manterPorVersao.values()).map((v) => v.id));

  const plano: ItemUnificacao[] = [];
  for (const v of versoes) {
    if (keepIds.has(v.id)) continue;
    let manter: VersaoReuniao | undefined;
    if (v.cabecalho) {
      manter = manterPorVersao.get(chave(v.cabecalho));
    } else {
      const sei = numeroSeiDoArquivo(v.tituloArquivo);
      if (sei) manter = Array.from(manterPorVersao.values()).find((k) => numeroSeiDoArquivo(k.tituloArquivo) === sei);
      if (!manter) manter = manterPorVersao.get(chave(versaoPeloNomeDoArquivo(v.tituloArquivo)));
    }
    if (manter && manter.id !== v.id) plano.push({ duplicada: v, manter });
  }
  return plano;
}

/** Quantas atribuições apontam para a pauta. */
export async function contarAtribuicoesDaPauta(pautaId: string): Promise<number> {
  const snap = await getDocs(query(collection(getFirestore(), "atribuicoes"), where("pautaId", "==", pautaId)));
  return snap.size;
}

async function atualizarEmLotes(refs: any[], data: Record<string, any>) {
  const db = getFirestore();
  for (let i = 0; i < refs.length; i += 400) {
    const b = writeBatch(db);
    for (const r of refs.slice(i, i + 400)) b.update(r, data);
    await b.commit();
  }
}

/**
 * Transfere para a entrada mantida tudo o que aponta para a duplicada e depois
 * apaga a duplicada: atribuições (pautaId), retificadoras que a usam como base
 * (diffResumo.baseId), histórico de análises e a lista de removidos do diff.
 */
export async function executarUnificacao(plano: ItemUnificacao[]) {
  const db = getFirestore();
  let atribuicoes = 0;
  let apagadas = 0;
  const avisos: string[] = [];

  const ehPermissao = (e: any) =>
    String(e?.code || "").includes("permission-denied") || /permission/i.test(String(e?.message || ""));

  /** Executa uma etapa; se falhar, diz qual foi. Etapas opcionais sem permissão são puladas. */
  async function etapa<T>(nome: string, fn: () => Promise<T>, opcional = false): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e: any) {
      if (opcional && ehPermissao(e)) {
        if (!avisos.includes(nome)) avisos.push(nome);
        return undefined;
      }
      const motivo = ehPermissao(e) ? "sem permissão no Firestore" : e?.message || String(e);
      throw new Error(`Falha ao ${nome} (${motivo}). Nada foi apagado nesta entrada; pode tentar de novo.`);
    }
  }

  for (const { duplicada, manter } of plano) {
    const de = duplicada.id;
    const para = manter.id;

    await etapa("transferir as atribuições", async () => {
      const atr = await getDocs(query(collection(db, "atribuicoes"), where("pautaId", "==", de)));
      await atualizarEmLotes(atr.docs.map((d) => d.ref), { pautaId: para });
      atribuicoes += atr.size;
    });

    // coleção auxiliar (rascunhos de análises anteriores): opcional
    await etapa(
      "atualizar o histórico de análises",
      async () => {
        const hist = await getDocs(query(collection(db, "analisesHistoricas"), where("pautaId", "==", de)));
        await atualizarEmLotes(hist.docs.map((d) => d.ref), { pautaId: para });
      },
      true
    );

    await etapa("atualizar as pautas retificadoras que usam esta como base", async () => {
      const rets = await getDocs(query(collection(db, "pautas"), where("diffResumo.baseId", "==", de)));
      await atualizarEmLotes(
        rets.docs.filter((d) => d.id !== para).map((d) => d.ref),
        { "diffResumo.baseId": para }
      );
    });

    // preserva o resultado da comparação (removidos/alterados) se só a duplicada o tinha
    await etapa("copiar o resultado da comparação entre versões", async () => {
      const [dupSnap, keepSnap] = await Promise.all([getDoc(doc(db, "pautas", de)), getDoc(doc(db, "pautas", para))]);
      const dup = dupSnap.data() as any;
      const keep = keepSnap.data() as any;
      if (dup?.diffResumo && !keep?.diffResumo && dup.diffResumo.baseId !== para) {
        const b = writeBatch(db);
        b.update(doc(db, "pautas", para), {
          diffResumo: dup.diffResumo,
          ...(Array.isArray(dup.removidos) && !keep?.removidos ? { removidos: dup.removidos } : {}),
        });
        await b.commit();
      }
    });

    await etapa("apagar a entrada duplicada", async () => {
      await deleteDoc(doc(db, "pautas", de));
    });
    apagadas++;
  }
  return { atribuicoes, apagadas, avisos };
}

/** Pauta já gravada da mesma reunião e versão (pelo cabeçalho ou pelo nº SEI do arquivo). */
export async function acharMesmaVersao(
  meeting: string | null | undefined,
  cab: CabecalhoPauta,
  nomeArquivo: string
): Promise<string | null> {
  if (!norm(meeting)) return null;
  const versoes = await carregarVersoesDaReuniao(meeting);
  const sei = numeroSeiDoArquivo(nomeArquivo);
  const porCab = versoes
    .filter((v) => v.cabecalho && v.cabecalho.retificada === cab.retificada && v.cabecalho.versao === cab.versao)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
  if (porCab) return porCab.id;
  if (sei) {
    const porSei = versoes.find((v) => numeroSeiDoArquivo(v.tituloArquivo) === sei);
    if (porSei) return porSei.id;
  }
  return null;
}
