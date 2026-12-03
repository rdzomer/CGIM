// src/services/retificacoes.ts
// Registro das mudanças informadas no cabeçalho das pautas retificadas.
//
// Nas agendas retificadas, o SEI traz logo abaixo do título ("AGENDA RETIFICADA",
// "AGENDA RETIFICADA - 2ª Versão") uma lista de notas — uma por mudança — antes
// do item 1. Ex.: "Item 2.3 - Retirada de pauta dos seguintes pleitos: NCM ...".
// Cada versão lista apenas o que mudou em relação à versão anterior.

import { getFirestore, collection, getDocs, query, where } from "firebase/firestore";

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
  return lista.sort((a, b) => {
    const va = a.cabecalho?.versao ?? -1;
    const vb = b.cabecalho?.versao ?? -1;
    if (va !== vb && va >= 0 && vb >= 0) return va - vb;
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
