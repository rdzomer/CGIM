// src/pages/MinhasTarefasPage.tsx
import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  getFirestore,
  collection,
  getDocs,
  query,
  where,
  documentId,
  Query,
  DocumentData,
} from "firebase/firestore";
import { getAuth, onAuthStateChanged, User as FBUser } from "firebase/auth";
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as ReTooltip,
  Legend as ReLegend,
} from "recharts";
import { makeAtribuicaoId, gerarPleitoKey } from "../services/atribuicoesService";
import { flattenPautaRows, findRowForPleito, projectLinha as projectCampos, splitNotasTecnicas, pleitoKeyFromRow } from "../services/pleitoFields";
import { carregarVersoesDaReuniao, alertasDoPleito, type VersaoReuniao } from "../services/retificacoes";
import { TipoBadge } from "../components/PainelRetificacoes";

/* ==================== Tipos ==================== */
type MiniUser = { uid?: string; email?: string; nome?: string } | null;

type Atribuicao = {
  id: string;
  pautaId?: string;
  pleitoKey?: string;

  tituloSecao?: string;
  ncm?: string;
  produto?: string;
  pleiteante?: string;
  tipoPleito?: string;
  notaTecnica?: string;

  analistaUid?: string;
  analistaEmail?: string;
  analistaNome?: string;

  atribuido?: { uid?: string; email?: string; nome?: string } | string;
  atribuidoPara?: { uid?: string; email?: string; nome?: string } | string;
  assignedToUid?: string;
  assignedToEmail?: string;
  assignedToName?: string;

  responsavelUid?: string;
  responsavelEmail?: string;
  responsavelNome?: string;

  assigneeKeys?: string[];

  status?: string;
  analise?: {
    resumo?: string;
    comercio?: string;
    tecnica?: string;
    sugestao?: string;
  } | null;

  updatedAt?: any;

  __extraReaproveitar?: boolean;
  __retirado?: boolean;
};

type AnyRow = Record<string, any>;

type PautaDoc = {
  id: string;
  title?: string;
  slug?: string;
  arquivo?: string;
  meeting?: string;
  reuniao?: string;
  meetingDate?: any;
  updatedAt?: any;
  createdAt?: any;
  isRetificadora?: boolean;
  revIndex?: number;
  diffResumo?: { baseId?: string } | null;

  secoes?: any[];
  sections?: any[];
  tabelas?: any[];
  tables?: any[];
  pleitos?: any[];
};

/* ==================== Helpers ==================== */
const norm = (s?: string) => (s ?? "").toString().replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();
const normKey = (s?: string) => norm(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const onlyDigits = (s?: string) => (s ?? "").replace(/\D+/g, "");
const renderStr = (v: any, fallback = "—") =>
  typeof v === "string" ? (norm(v) || fallback) : typeof v === "number" ? String(v) : fallback;

const toMillis = (t: any): number => {
  if (!t) return 0;
  if (typeof t === "number") return t;
  if (t instanceof Date) return t.getTime();
  if (t?.toDate) return t.toDate().getTime?.() || 0;
  if (t?.seconds) return t.seconds * 1000 + (t.nanoseconds || 0) / 1e6;
  return 0;
};
const uploadTs = (p: Partial<PautaDoc>) =>
  toMillis(p.createdAt) || toMillis(p.updatedAt) || toMillis(p.meetingDate);

const normalizeStatus = (s?: string) => {
  const v = (s || "").toLowerCase();
  if (/conclu[ií]d/.test(v)) return "concluido";
  if (/em[\s_ ]?an[aá]lis/.test(v)) return "em_analise";
  return "nao_iniciado";
};

const fmtNCM = (s?: string) => {
  const n8 = onlyDigits(s).slice(0, 8);
  return n8.length === 8 ? `${n8.slice(0, 4)}.${n8.slice(4, 6)}.${n8.slice(6, 8)}` : renderStr(s);
};

function emailToLikelyNames(email?: string): string[] {
  if (!email) return [];
  const local = email.split("@")[0] || "";
  const parts = local.split(/[.\-_]/).filter(Boolean);
  const cap = (w: string) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : "");
  const title = parts.map(cap).join(" ").trim();
  return [title].filter(Boolean);
}

/** normalizador tolerante para comparar nomes/emails (ignora acentos, caixa e múltiplos espaços) */
function foldPerson(s?: string): string {
  return (s ?? "")
    .toString()
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ");
}

function pickKey(row: AnyRow, labels: string[]) {
  const keys = Object.keys(row || {});
  const nk = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hit =
    keys.find((k) => labels.some((l) => nk(k) === nk(l))) ??
    keys.find((k) => labels.some((l) => nk(k).includes(nk(l))));
  return hit || "";
}

function projectLinha(row: AnyRow) {
  const kNcm = pickKey(row, ["NCM", "Código NCM", "Codigo NCM", "Código", "Codigo", "NCM 8"]);
  const kProd = pickKey(row, [
    "Produto",
    "Descrição do Produto",
    "Descricao do Produto",
    "Produto/Descrição",
    "Descrição",
    "Descricao",
  ]);
  const kPlt = pickKey(row, ["Pleiteante", "Empresa", "Requerente", "Solicitante"]);
  const kTipo = pickKey(row, ["Tipo de Pleito", "Tipo", "Pleito", "Pedido"]);
  return {
    ncm: kNcm ? renderStr(row[kNcm], "") : "",
    produto: kProd ? renderStr(row[kProd], "") : "",
    pleiteante: kPlt ? renderStr(row[kPlt], "") : "",
    tipoPleito: kTipo ? renderStr(row[kTipo], "") : "",
  };
}

/** Mesma regra de chave da Pauta CAT. */
function tryMakeKeyFromRow(row: AnyRow): string {
  return pleitoKeyFromRow(row);
}

/* ==================== Pauta helpers + cache ==================== */
const pautaCache = new Map<string, PautaDoc>();

function flattenPleitosFromPauta(pauta: PautaDoc) {
  const out: (AnyRow & { __sec?: string })[] = [];
  const secoes = Array.isArray(pauta?.secoes) ? pauta.secoes : Array.isArray(pauta?.sections) ? pauta.sections : [];
  for (const sec of secoes) {
    const secTitle = renderStr(sec?.title ?? sec?.titulo ?? "", "");

    if (Array.isArray(sec?.rows)) sec.rows.forEach((r: any) => out.push({ ...r, __sec: secTitle }));

    if (Array.isArray(sec?.tabelas)) {
      sec.tabelas.forEach((tb: any) => {
        if (Array.isArray(tb?.rows)) tb.rows.forEach((r: any) => out.push({ ...r, __sec: secTitle }));
      });
    }

    if (Array.isArray(sec?.tables)) {
      sec.tables.forEach((tb: any) => {
        if (Array.isArray(tb?.rows)) tb.rows.forEach((r: any) => out.push({ ...r, __sec: secTitle }));
      });
    }

    if (Array.isArray(sec?.pleitos)) sec.pleitos.forEach((r: any) => out.push({ ...r, __sec: secTitle }));
  }

  if (Array.isArray((pauta as any)?.tabelas)) {
    (pauta as any).tabelas.forEach((tb: any) => {
      if (Array.isArray(tb?.rows)) tb.rows.forEach((r: any) => out.push({ ...r, __sec: "" }));
    });
  }
  if (Array.isArray((pauta as any)?.pleitos)) {
    (pauta as any).pleitos.forEach((r: any) => out.push({ ...r, __sec: "" }));
  }
  return out;
}

async function getPautasByIdsCached(db: any, ids: string[]): Promise<Record<string, PautaDoc>> {
  const out: Record<string, PautaDoc> = {};
  const toFetch: string[] = [];
  for (const id of ids) {
    if (pautaCache.has(id)) out[id] = pautaCache.get(id)!;
    else toFetch.push(id);
  }
  if (toFetch.length) {
    const CHUNK = 10;
    for (let i = 0; i < toFetch.length; i += CHUNK) {
      const slice = toFetch.slice(i, i + CHUNK);
      const snap = await getDocs(query(collection(db, "pautas"), where(documentId(), "in", slice)));
      snap.docs.forEach((d) => {
        const v = { id: d.id, ...(d.data() as any) };
        pautaCache.set(d.id, v);
        out[d.id] = v;
      });
    }
  }
  return out;
}

/** Retorna, para cada pauta base, o conjunto de pleitoKeys removidos por retificadoras. */
async function getRemovedKeysByBaseIds(db: any, baseIds: string[]): Promise<Record<string, Set<string>>> {
  const out: Record<string, Set<string>> = {};
  const uniq = Array.from(new Set(baseIds.filter(Boolean)));
  for (const baseId of uniq) {
    try {
      const snap = await getDocs(query(collection(db, "pautas"), where("diffResumo.baseId", "==", baseId)));
      const set = (out[baseId] = out[baseId] || new Set<string>());
      snap.forEach((d) => {
        const p = d.data() as any;
        const arr: any[] = Array.isArray((p as any)?.removidos) ? (p as any).removidos : [];
        for (const r of arr) {
          const key = String((r as any)?.pleitoKey || tryMakeKeyFromRow(r));
          if (key) set.add(key);
        }
      });
    } catch {}
  }
  return out;
}

/** Lista TODAS as pautas e ordena por linha do tempo (desc): createdAt > updatedAt > meetingDate. */
async function fetchAllPautasOrdered(db: any): Promise<PautaDoc[]> {
  try {
    const snap = await getDocs(collection(db, "pautas"));
    const arr: PautaDoc[] = [];
    snap.forEach((d) => arr.push({ id: d.id, ...(d.data() as any) })); 
    arr.sort((a, b) => uploadTs(b) - uploadTs(a));
    return arr;
  } catch {
    return [];
  }
}

/** Nome-base para agrupar versões */
function baseNameForGrouping(p: PautaDoc): string {
  const raw =
    renderStr(p.title, "") ||
    renderStr(p.reuniao, "") ||
    renderStr(p.meeting, "") ||
    renderStr(p.slug, "") ||
    "";
  return raw.replace(/\( *retificad[^\)]*\)/i, "").trim() || p.id;
}

/** Calcula vN robusto */
async function computeVersionNumbers(_db: any, list: PautaDoc[]): Promise<Map<string, number>> {
  const vmap = new Map<string, number>();

  for (const p of list) if (typeof p.revIndex === "number") vmap.set(p.id, p.revIndex + 1);

  const byBaseId: Record<string, PautaDoc[]> = {};
  for (const p of list) {
    const baseId = p?.diffResumo?.baseId ? String(p.diffResumo.baseId) : "";
    if (!baseId) continue;
    (byBaseId[baseId] = byBaseId[baseId] || []).push(p);
  }
  for (const [, arr] of Object.entries(byBaseId)) {
    const sorted = [...arr].sort((a, b) => uploadTs(a) - uploadTs(b));
    let v = 1;
    for (const p of sorted) {
      if (p.id === (p as any)?.diffResumo?.baseId) continue;
      if (!vmap.has(p.id)) vmap.set(p.id, v++);
    }
  }

  const byBaseName: Record<string, PautaDoc[]> = {};
 for (const p of list) {
  const key = baseNameForGrouping(p);
  byBaseName[key] = byBaseName[key] || [];
  byBaseName[key].push(p);
}
  for (const arr of Object.values(byBaseName)) {
    const sorted = [...arr].sort((a, b) => uploadTs(a) - uploadTs(b));
    let v = 1;
    for (let i = 1; i < sorted.length; i++) {
      const p = sorted[i];
      if (!vmap.has(p.id)) vmap.set(p.id, v++);
    }
  }
  return vmap;
}

/* ==================== Auth ==================== */
function useCurrentUser(): { loading: boolean; user: MiniUser } {
  const [state, setState] = useState<{ loading: boolean; user: MiniUser }>({ loading: true, user: null });
  useEffect(() => {
    const unsub = onAuthStateChanged(getAuth(), (fb: FBUser | null) => {
      if (!fb) setState({ loading: false, user: null });
      else setState({ loading: false, user: { uid: fb.uid, email: fb.email || undefined, nome: fb.displayName || undefined } });
    });
    return () => unsub();
  }, []);
  return state;
}

/* ==================== Firestore helpers ==================== */
async function runQueriesUnionParallel(qs: Query<DocumentData>[]): Promise<Atribuicao[]> {
  const snaps = await Promise.allSettled(qs.map((qx) => getDocs(qx)));
  const map: Record<string, Atribuicao> = {};
  for (const r of snaps) {
    if (r.status !== "fulfilled") continue;
    r.value.forEach((d) => (map[d.id] = { id: d.id, ...(d.data() as any) }));
  }
  return Object.values(map);
}

/** Consulta cobre UID, e-mail, nome e variantes; tenta antes assigneeKeys. */
async function fetchAtribuicoesDoUsuario(db: any, user: NonNullable<MiniUser>): Promise<Atribuicao[]> {
  const col = collection(db, "atribuicoes");
  const uid = user.uid || "";
  const email = (user.email || "").toLowerCase();
  const names = new Set<string>([user.nome || "", ...emailToLikelyNames(email)]);
  const keys = Array.from(new Set<string>([uid, email, ...Array.from(names)].filter(Boolean)));
  const qs: Query<DocumentData>[] = [];

  if (keys.length) {
    const CHUNK = 10;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const slice = keys.slice(i, i + CHUNK);
      qs.push(query(col, where("assigneeKeys", "array-contains-any", slice)));
    }
  }

  if (uid) {
    qs.push(query(col, where("analistaUid", "==", uid)));
    qs.push(query(col, where("responsavelUid", "==", uid)));
    qs.push(query(col, where("atribuido.uid", "==", uid)));
    qs.push(query(col, where("atribuidoPara.uid", "==", uid)));
    qs.push(query(col, where("assignedToUid", "==", uid)));
  }
  if (email) {
    qs.push(query(col, where("analistaEmail", "==", email)));
    qs.push(query(col, where("responsavelEmail", "==", email)));
    qs.push(query(col, where("atribuido.email", "==", email)));
    qs.push(query(col, where("atribuidoPara.email", "==", email)));
    qs.push(query(col, where("assignedToEmail", "==", email)));
    qs.push(query(col, where("atribuido", "==", email)));
  }
  for (const nome of Array.from(names).filter(Boolean)) {
    qs.push(query(col, where("analistaNome", "==", nome)));
    qs.push(query(col, where("responsavelNome", "==", nome)));
    qs.push(query(col, where("atribuido.nome", "==", nome)));
    qs.push(query(col, where("atribuidoPara.nome", "==", nome)));
    qs.push(query(col, where("assignedToName", "==", nome)));
    qs.push(query(col, where("atribuido", "==", nome)));
  }

  return runQueriesUnionParallel(qs);
}

/** Fallback: carrega TODAS as atribuições da pauta e filtra no cliente com comparação tolerante (acentos, caixa). */
async function fallbackAtribuicoesPorPautaParaUsuario(db: any, pautaId: string, user: NonNullable<MiniUser>): Promise<Atribuicao[]> {
  if (!pautaId) return [];
  const col = collection(db, "atribuicoes");
  const snap = await getDocs(query(col, where("pautaId", "==", pautaId)));
  const arr: Atribuicao[] = [];
  snap.forEach((d) => arr.push({ id: d.id, ...(d.data() as any) }));

  const uid = user.uid || "";
  const email = (user.email || "").toLowerCase();
  const namesRaw = [user.nome || "", ...emailToLikelyNames(email)];
  const namesFold = new Set(namesRaw.map(foldPerson).filter(Boolean));
  const emailFold = foldPerson(email);

  function getAsNome(v: any): string {
    if (!v) return "";
    if (typeof v === "string") return v;
    if (typeof v?.nome === "string") return v.nome;
    if (typeof v?.email === "string") return v.email;
    return "";
  }

  const matches = (a: Atribuicao) => {
    if (!a) return false;

    if (uid && (a.analistaUid === uid || a.responsavelUid === uid || a.assignedToUid === uid || (typeof (a as any)?.atribuido?.uid === "string" && (a as any).atribuido.uid === uid) || (typeof (a as any)?.atribuidoPara?.uid === "string" && (a as any).atribuidoPara.uid === uid)))
      return true;
    if (email && ((a.analistaEmail || "").toLowerCase() === email || (a.responsavelEmail || "").toLowerCase() === email || (a.assignedToEmail || "").toLowerCase() === email)) return true;
    if (typeof a.atribuido === "string" && a.atribuido.toLowerCase() === email) return true;

    const candidatos = [
      a.responsavelNome,
      a.analistaNome,
      a.assignedToName,
      getAsNome(a.atribuido),
      getAsNome(a.atribuidoPara),
      a.assignedToEmail,
    ]
      .map((x) => foldPerson(x))
      .filter(Boolean);

    if (emailFold && candidatos.includes(emailFold)) return true;
    for (const n of Array.from(namesFold)) if (candidatos.includes(n)) return true;

    const keysFold = (a.assigneeKeys || []).map(foldPerson);
    if (uid && keysFold.includes(foldPerson(uid))) return true;
    if (emailFold && keysFold.includes(emailFold)) return true;
    for (const n of Array.from(namesFold)) if (keysFold.includes(n)) return true;

    return false;
  };

  return arr.filter(matches);
}

/* ==================== Busca da melhor análise anterior ==================== */
const reaproveitoCache = new Map<string, string | null>(); // chave-composta -> atribuiçãoId (ou null)

/** NOVO: tenta por pleitoKey; se não achar, cai para NCM(8) + Produto normalizado */
async function findBestPriorAnalysisId(db: any, t: Atribuicao, excludePautaId?: string): Promise<string | null> {
  const k = (t.pleitoKey || "").trim();
  const n8 = onlyDigits(t.ncm).slice(0, 8);
  const prodNk = normKey(t.produto || "");
  const pltNk = normKey(t.pleiteante || "");

  const cacheKey = `${k || "no_key"}__${n8}__${prodNk}__${pltNk}__${excludePautaId || ""}`;
  if (reaproveitoCache.has(cacheKey)) return reaproveitoCache.get(cacheKey)!;

  const col = collection(db, "atribuicoes");
  const candMap: Record<string, Atribuicao> = {};

  // 1) Por pleitoKey (igualdade exata)
  if (k) {
    const snapK = await getDocs(query(col, where("pleitoKey", "==", k)));
    snapK.forEach((d) => {
      const a = { id: d.id, ...(d.data() as any) } as Atribuicao;
      if (excludePautaId && a.pautaId === excludePautaId) return;
      candMap[a.id] = a;
    });
  }

  // 2) Fallback por NCM (8 dígitos) + filtro local por Produto (normalizado) e, se existir, Pleiteante
  if (Object.keys(candMap).length === 0 && n8) {
    try {
      // tenta tanto ncm = "7013.49.00" quanto "70134900"
      const q1 = await getDocs(query(col, where("ncm", "==", n8)));
      q1.forEach((d) => {
        const a = { id: d.id, ...(d.data() as any) } as Atribuicao;
        candMap[a.id] = a;
      });
    } catch {}
    try {
      const q2 = await getDocs(query(col, where("ncm", "==", t.ncm || "")));
      q2.forEach((d) => {
        const a = { id: d.id, ...(d.data() as any) } as Atribuicao;
        candMap[a.id] = a;
      });
    } catch {}

    // filtro local por produto/pleiteante normalizados
    for (const id of Object.keys(candMap)) {
      const a = candMap[id];
      if (excludePautaId && a.pautaId === excludePautaId) {
        delete candMap[id];
        continue;
      }
      const prodA = normKey(a.produto || "");
      const pltA = normKey(a.pleiteante || "");
      const prodOk = !!prodNk && (prodA === prodNk || (prodNk && prodA.includes(prodNk)) || (prodA && prodNk.includes(prodA)));
      const pltOk = !pltNk || pltA === pltNk || prodOk; // se não tiver pleiteante, não bloqueia
      if (!prodOk || !pltOk) delete candMap[id];
    }
  }

  const cand = Object.values(candMap);
  if (!cand.length) {
    reaproveitoCache.set(cacheKey, null);
    return null;
  }

  const contentRank = (x: Atribuicao) => {
    const st = normalizeStatus(x.status);
    const temTexto =
      !!(x?.analise?.resumo?.trim() || x?.analise?.comercio?.trim() || x?.analise?.tecnica?.trim() || x?.analise?.sugestao?.trim());
    if (st === "concluido") return 2;
    if (temTexto) return 1;
    return 0; // vazio não serve para reaproveitar
  };

  const proximityRank = (x: Atribuicao) => {
    const prodA = normKey(x.produto || "");
    const pltA = normKey(x.pleiteante || "");
    let score = 0;
    if (prodA && prodNk) {
      if (prodA === prodNk) score += 2;
      else if (prodA.includes(prodNk) || prodNk.includes(prodA)) score += 1;
    }
    if (pltNk && pltA) {
      if (pltA === pltNk) score += 1;
    }
    return score;
  };

  cand.sort((a, b) => {
    const r1 = contentRank(b) - contentRank(a);
    if (r1 !== 0) return r1;
    const r2 = proximityRank(b) - proximityRank(a);
    if (r2 !== 0) return r2;
    return toMillis(b.updatedAt) - toMillis(a.updatedAt);
  });

  const best = cand[0];
  const bestRank = contentRank(best);
  const result = best && bestRank > 0 ? best.id : null;

  reaproveitoCache.set(cacheKey, result);
  return result;
}

/* ==================== Componente ==================== */
const PIE_COLORS = ["#9ca3af", "#60a5fa", "#34d399"]; // Novo, Em análise, Concluído

function makePautaLabel(p: PautaDoc, versionMap?: Map<string, number>): string {
  const baseTitle =
    renderStr(p.title, "") ||
    renderStr(p.reuniao, "") ||
    renderStr(p.meeting, "") ||
    renderStr(p.slug, "");

  const ts = toMillis(p.meetingDate) || toMillis(p.updatedAt) || toMillis(p.createdAt);
  const mesAno = ts ? new Date(ts).toLocaleDateString("pt-BR", { month: "long", year: "numeric" }) : "";

  const vN = versionMap?.get(p.id);
  const isRetByFlags = !!(p?.diffResumo?.baseId || p?.isRetificadora) || /retificad/i.test(String(p.arquivo || ""));
  const prefix = baseTitle || (mesAno ? `Reunião do CAT — ${mesAno}` : p.id);
  return `${prefix}${vN ? ` (RETIFICADA v${vN})` : isRetByFlags ? ` (RETIFICADA)` : ""}`;
}

const MinhasTarefasPage: React.FC = () => {
  const db = getFirestore();
  const nav = useNavigate();
  const { loading: authLoading, user } = useCurrentUser();

  const [loading, setLoading] = useState(true);
  const [tarefas, setTarefas] = useState<Atribuicao[]>([]);
  const [versoesReuniao, setVersoesReuniao] = useState<VersaoReuniao[]>([]);
  const [copyLoading] = useState<Record<string, boolean>>({});
  const [priorMap, setPriorMap] = useState<Record<string, string | null>>({});

  const [pautas, setPautas] = useState<PautaDoc[]>([]);
  const [pautaId, setPautaId] = useState<string>("");
  const [isLoadingPautas, setIsLoadingPautas] = useState<boolean>(true);
  const [versionMap, setVersionMap] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    if (authLoading) return;
    (async () => {
      setIsLoadingPautas(true);
      try {
        let list = await fetchAllPautasOrdered(db);

        if ((!list || list.length === 0) && user) {
          const mine = await fetchAtribuicoesDoUsuario(db, user);
          const ids = Array.from(new Set(mine.map((m) => m.pautaId).filter(Boolean))) as string[];
          if (ids.length) {
            const map = await getPautasByIdsCached(db, ids);
            list = ids.map((id) => map[id]).filter(Boolean) as PautaDoc[];
            list.sort((a, b) => uploadTs(b) - uploadTs(a));
          }
        }

        setPautas(list || []);
        if (!pautaId && list && list.length) setPautaId(list[0].id);

        const vmap = await computeVersionNumbers(db, list || []);
        setVersionMap(vmap);
      } catch {
        setPautas([]);
        setVersionMap(new Map());
      } finally {
        setIsLoadingPautas(false);
      }
    })();
  }, [db, authLoading, user]);

  useEffect(() => {
    if (authLoading || !pautaId) return;
    (async () => {
      setLoading(true);
      try {
        if (!user) {
          setTarefas([]);
          setPriorMap({});
          return;
        }

        // ===== 1) Busca padrão por UID/email/nome (multi-campos) =====
        let mine = await fetchAtribuicoesDoUsuario(db, user);

        // ===== 2) Fallback tolerante por pautaId (ignora acentos/caixa) =====
        try {
          const mineByPauta = await fallbackAtribuicoesPorPautaParaUsuario(db, pautaId, user);
          if (mineByPauta.length) {
            const dedup: Record<string, Atribuicao> = {};
            [...mine, ...mineByPauta].forEach((a) => (dedup[a.id] = a));
            mine = Object.values(dedup);
          }
        } catch {}

        const mineScoped = mine.filter((a) => (a.pautaId || "") === pautaId);

        // ===== DEDUP CORRIGIDO: prioriza status 'concluído' > 'em_analise' > 'nao_iniciado' e só depois updatedAt =====
        const statusRank = (s?: string) => {
          const n = normalizeStatus(s);
          if (n === "concluido") return 3;
          if (n === "em_analise") return 2;
          return 1; // nao_iniciado
        };

        const byScopedKey = new Map<string, Atribuicao>();
        for (const a of mineScoped) {
          const ncm8 = onlyDigits(a.ncm).slice(0, 8);
          const produtoNk = normKey(a.produto || "");
          const scopedKey = `${norm(a.pautaId)}|${norm(a.pleitoKey) || `${ncm8}|${produtoNk}`}`;
          const prev = byScopedKey.get(scopedKey);
          if (!prev) {
            byScopedKey.set(scopedKey, a);
            continue;
          }
          let pick = prev;
          const rA = statusRank(a.status);
          const rP = statusRank(prev.status);
          if (rA > rP) pick = a;
          else if (rA < rP) pick = prev;
          else if (toMillis(a.updatedAt) > toMillis(prev.updatedAt)) pick = a;
          else if (toMillis(a.updatedAt) < toMillis(prev.updatedAt)) pick = prev;
          else pick = a.produto ? a : prev;
          byScopedKey.set(scopedKey, pick);
        }
        const merged = Array.from(byScopedKey.values());

        let pauta: PautaDoc | undefined;

        const pautasMap = await getPautasByIdsCached(db, [pautaId]);
        pauta = pautasMap[pautaId];
        if (pauta) {
          const rows = flattenPleitosFromPauta(pauta);
          const linhas = flattenPautaRows(pauta);

          // Completa os dados de cada tarefa com a linha da pauta (inclui Nota Técnica)
          for (const t of merged) {
            const achado = findRowForPleito(linhas, { pleitoKey: t.pleitoKey, ncm: t.ncm, produto: t.produto });
            if (!achado) continue;
            const pr = projectCampos(achado.row);
            t.ncm = t.ncm || pr.ncm;
            t.produto = t.produto || pr.produto;
            t.pleiteante = t.pleiteante || pr.pleiteante;
            t.tipoPleito = t.tipoPleito || pr.tipoPleito;
            if (achado.secao) t.tituloSecao = achado.secao;
            if (pr.notaTecnica) t.notaTecnica = pr.notaTecnica;
          }

          const assignedKeys = new Set(merged.map((a) => String(a.pleitoKey || "")).filter(Boolean));
          const myHistoricKeys = new Set(mine.filter((a) => a.pleitoKey && a.pautaId !== pautaId).map((a) => String(a.pleitoKey)));

          for (const r of rows) {
            const k = String((r as any)?.key || (r as any)?.id || tryMakeKeyFromRow(r));
            if (!k) continue;
            if (assignedKeys.has(k)) continue;
            if (!myHistoricKeys.has(k)) continue;

            const pr = projectLinha(r);
            const extra: Atribuicao = {
              id: makeAtribuicaoId(`${k}`), // <<< mantém apenas pleitoKey
              pautaId,
              pleitoKey: k,
              ncm: pr.ncm,
              produto: pr.produto,
              pleiteante: pr.pleiteante,
              tipoPleito: pr.tipoPleito,
              notaTecnica: projectCampos(r).notaTecnica,
              tituloSecao: String((r as any)?.__sec || ""),
              status: "Não iniciado",
              analise: null,
              __extraReaproveitar: true,
            };
            merged.push(extra);
          }
        }

        // marca retirados respeitando base
        try {
          const sel = pauta ?? (await getPautasByIdsCached(db, [pautaId]))[pautaId];
          const baseIdForRetifs = sel?.diffResumo?.baseId || pautaId;
          const removedByBase = await getRemovedKeysByBaseIds(db, [String(baseIdForRetifs)]);
          const keyFor = (t: Atribuicao) => {
            const k = String(t.pleitoKey || "");
            if (k) return k;
            const n8 = onlyDigits(t.ncm).slice(0, 8);
            try {
              return String(gerarPleitoKey({ NCM: n8, Produto: t.produto || "", Pleiteante: t.pleiteante || "" }));
            } catch {}
            return `${n8}|${normKey(t.produto || "")}|${normKey(t.pleiteante || "")}`;
          };
          for (const t of merged) {
            const k = keyFor(t);
            if (baseIdForRetifs && k && removedByBase[String(baseIdForRetifs)]?.has(k)) t.__retirado = true;
          }
        } catch {}

        merged.sort((a, b) => {
          const rank = (s?: string) => {
            const n = normalizeStatus(s);
            if (n === "em_analise") return 0;
            if (n === "nao_iniciado") return 1;
            return 2;
          };
          const r = rank(a.status) - rank(b.status);
          if (r !== 0) return r;
          return toMillis(b.updatedAt) - toMillis(a.updatedAt);
        });

        setTarefas(merged);
        // versões da mesma reunião, para avisar pleitos citados em retificações
        try {
          const meeting = (pauta as any)?.meeting || null;
          setVersoesReuniao(meeting ? await carregarVersoesDaReuniao(meeting) : []);
        } catch {
          setVersoesReuniao([]);
        }

        const entries = await Promise.all(
          merged.map(async (t) => {
            const prior = await findBestPriorAnalysisId(db, t, pautaId);
            return [t.id, prior] as const;
          })
        );
        const map: Record<string, string | null> = {};
        entries.forEach(([id, prior]) => (map[id] = prior));
        setPriorMap(map);
      } finally {
        setLoading(false);
      }
    })();
  }, [authLoading, user, db, pautaId]);

  const resumo = useMemo(() => {
    const c = { em_analise: 0, nao_iniciado: 0, concluido: 0 };
    for (const t of tarefas) c[normalizeStatus(t.status) as keyof typeof c]++;
    return c;
  }, [tarefas]);

  const pieData = useMemo(
    () => [
      { name: "Novo", value: resumo.nao_iniciado },
      { name: "Em análise", value: resumo.em_analise },
      { name: "Concluído", value: resumo.concluido },
    ],
    [resumo]
  );

  /** URL para abrir a análise.
   * Importante: NÃO usar `blank=1` no fluxo normal; usar `blank=1` apenas no reaproveitamento. */
  function buildOpenUrl(t: Atribuicao, opts?: { copyFrom?: string | null }) {
    // <<< mantém ID (se existir) ou cai para pleitoKey codificada
    const atrId = t.id || makeAtribuicaoId(`${t.pleitoKey || ""}`);
    const qs = new URLSearchParams();
    const shouldBlank = !!opts?.copyFrom || !!t.__extraReaproveitar;
    if (shouldBlank) qs.set("blank", "1");

    qs.set("pautaId", t.pautaId || pautaId || "");
    if (t.pleitoKey) qs.set("pleitoKey", t.pleitoKey);
    if (t.ncm) qs.set("ncm", t.ncm);
    if (t.produto) qs.set("produto", t.produto);
    if (t.pleiteante) qs.set("pleiteante", t.pleiteante);
    if (t.tituloSecao) qs.set("tituloSecao", t.tituloSecao);
    if (t.tipoPleito) qs.set("tipoPleito", t.tipoPleito);
    if (opts?.copyFrom) qs.set("copyFrom", opts.copyFrom);
    return `/analise/${encodeURIComponent(atrId)}?${qs.toString()}`;
  }

  const openAnalyse = (t: Atribuicao) => {
    const url = buildOpenUrl(t);
    (document.activeElement as HTMLElement | null)?.blur?.();
    nav(url);
  };

  function onReaproveitar(t: Atribuicao) {
    const sourceId = priorMap[t.id] || null;
    if (!sourceId) return;
    const url = buildOpenUrl(t, { copyFrom: sourceId });
    (document.activeElement as HTMLElement | null)?.blur?.();
    nav(url);
  }

  const statusBadge = (s?: string) => {
    const n = normalizeStatus(s);
    const map: Record<string, string> = {
      em_analise: "bg-amber-50 border border-amber-200 text-amber-800",
      nao_iniciado: "bg-slate-50 border border-slate-200 text-slate-700",
      concluido: "bg-emerald-50 border border-emerald-200 text-emerald-800",
    };
    const label: Record<string, string> = { em_analise: "Em análise", nao_iniciado: "Novo", concluido: "Concluído" };
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${map[n] || ""}`}>
        {label[n] || "—"}
      </span>
    );
  };

  const CardSkeleton: React.FC = () => (
    <div className="rounded-xl border bg-white/70 p-4 animate-pulse">
      <div className="flex items-start justify-between gap-3">
        <div className="h-5 w-40 bg-gray-200 rounded" />
        <div className="h-5 w-20 bg-gray-200 rounded" />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="h-4 w-full bg-gray-200 rounded" />
        <div className="h-4 w-full bg-gray-200 rounded" />
        <div className="h-4 w-full bg-gray-200 rounded" />
        <div className="h-4 w-1/2 bg-gray-200 rounded" />
      </div>
      <div className="mt-4 h-9 w-28 bg-gray-200 rounded" />
    </div>
  );

  const pautaSelect = useMemo(() => {
    if (isLoadingPautas) return <span className="text-sm text-gray-400">carregando pautas…</span>;
    if (!pautas.length) return <span className="text-sm text-gray-400">nenhuma pauta encontrada ou sem permissão</span>;
    return (
      <select className="border rounded px-2 py-1" value={pautaId} onChange={(e) => setPautaId(e.target.value)} aria-label="Selecionar pauta">
        {pautas.map((p) => (
          <option key={p.id} value={p.id}>
            {makePautaLabel(p, versionMap)}
          </option>
        ))}
      </select>
    );
  }, [pautas, pautaId, isLoadingPautas, versionMap]);

  return (
    <div className="w-full space-y-6 p-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-semibold">Minhas Tarefas</h1>
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-600">Filtrar por pauta:</span>
          {pautaSelect}
        </div>
      </div>

      {/* Resumo + gráfico de status */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
        <div className="p-4 border rounded-xl bg-white/70">
          <div className="text-sm text-gray-500">Total</div>
          <div className="text-3xl font-semibold">{tarefas.length}</div>
        </div>
        <div className="p-4 border rounded-xl bg-white/70">
          <div className="text-sm text-gray-500">Novo</div>
          <div className="text-3xl font-semibold">{resumo.nao_iniciado}</div>
        </div>
        <div className="p-4 border rounded-xl bg-white/70">
          <div className="text-sm text-gray-500">Em Análise</div>
          <div className="text-3xl font-semibold">{resumo.em_analise}</div>
        </div>
        <div className="p-4 border rounded-xl bg-white/70">
          <div className="text-sm text-gray-500">Concluído</div>
          <div className="text-3xl font-semibold">{resumo.concluido}</div>
        </div>
      </div>

      <div className="border rounded-xl bg-white/70 p-4">
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={50} outerRadius={90} stroke="#fff" strokeWidth={1}>
                {pieData.map((_, i) => (
                  <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                ))}
              </Pie>
              <ReTooltip />
              <ReLegend />
            </PieChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* ====== Cards ====== */}
      <div className="w-full">
        {loading && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        )}

        {!loading && (
          <>
            {tarefas.length === 0 ? (
              <div className="rounded-xl border bg-white/70 p-8 text-center text-slate-600">
                {pautaId ? "Nenhuma tarefa atribuída a você nesta pauta." : "Selecione uma pauta para listar suas tarefas."}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {tarefas.map((t) => {
                  const canReuse = !!priorMap[t.id];
                  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openAnalyse(t);
                    }
                  };

                  return (
                    <div
                      key={t.id}
                      className="rounded-xl border bg-white/70 p-4 hover:shadow-sm transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500"
                      role="button"
                      tabIndex={0}
                      onClick={() => openAnalyse(t)}
                      onKeyDown={handleKeyDown}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-xs text-gray-500">{renderStr(t.tituloSecao)}</div>
                          <div className="mt-0.5 font-semibold truncate">{renderStr(t.produto)}</div>
                        </div>
                        {statusBadge(t.status)}
                        {t.__retirado ? (
                          <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-rose-100 text-rose-800 border border-rose-200">
                            Retirado (retificação)
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                        <div className="space-y-1">
                          <div className="text-xs text-gray-500">NCM</div>
                          <div className="font-medium">{fmtNCM(t.ncm)}</div>
                        </div>
                        <div className="space-y-1">
                          <div className="text-xs text-gray-500">Tipo de Pleito</div>
                          <div className="font-medium">{renderStr(t.tipoPleito)}</div>
                        </div>
                        <div className="space-y-1 col-span-2">
                          <div className="text-xs text-gray-500">Pleiteante</div>
                          <div className="font-medium truncate">{renderStr(t.pleiteante)}</div>
                        </div>
                        <div className="space-y-1 col-span-2">
                          <div className="text-xs text-gray-500">Nota Técnica (SE/CAMEX)</div>
                          {splitNotasTecnicas(t.notaTecnica).length ? (
                            splitNotasTecnicas(t.notaTecnica).map((nt, i) => (
                              <div key={i} className="font-medium text-indigo-800">{nt}</div>
                            ))
                          ) : (
                            <div className="text-gray-400">—</div>
                          )}
                        </div>
                        {alertasDoPleito(versoesReuniao, { ncm: t.ncm, produto: t.produto }).map((a, i) => (
                          <div key={`retif-${i}`} className="col-span-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 flex flex-wrap items-center gap-1.5">
                            <TipoBadge tipo={a.nota.tipo} />
                            <span className="font-medium">{a.rotulo}{a.nota.itens.length ? ` · item ${a.nota.itens.join(", ")}` : ""}:</span>
                            <span>{a.citacoes.map((c) => `NCM ${c.ncmFmt}${c.descricao ? ` (${c.descricao})` : ""}`).join("; ")}</span>
                          </div>
                        ))}
                      </div>

                      <div className="mt-4 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                        <button className="px-3 py-1.5 rounded border text-sm hover:bg-gray-100" onClick={() => openAnalyse(t)} aria-label="Abrir análise">
                          Abrir
                        </button>
                        {canReuse && (
                          <button
                            className="px-3 py-1.5 rounded border text-sm hover:bg-gray-100"
                            onClick={() => onReaproveitar(t)}
                            disabled={!!copyLoading[t.id]}
                          >
                            {copyLoading[t.id] ? "Abrindo…" : "Reaproveitar análise anterior"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default MinhasTarefasPage;
