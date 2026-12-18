import * as XLSX from 'xlsx';
import { Unit, DebtItem, InterestLog } from '../types';

export type ExcelFormatType = 'MULTI_SHEET_DEUDA' | 'SIMPLE_TABLE';

export interface ParsedDebtRow {
  rowNumber: number;
  sheetName: string;
  unitNumber: string;
  period: string;
  baseAmount: number;
  accumulatedInterest: number;
  status: 'VALID' | 'UNIT_NOT_FOUND' | 'INVALID_DATA';
  errorMessage?: string;
  unitId?: string;
}

export interface ParsedUnitGroup {
  groupKey: string;
  sourceSheetName: string;
  sourceUnitLabel: string;
  matchedUnitId: string | null;
  unitNumber: string;
  ownerName: string;
  summaryOwnerHint?: string;
  newDebts: DebtItem[];
  existingDebtsCount: number;
  subtotalBase: number;
  subtotalInterest: number;
  subtotalDebt: number;
  summaryDiscrepancyNote?: string;
}

export interface ParsedDebtWorkbook {
  format: ExcelFormatType;
  detectedSheets: string[];
  groups: ParsedUnitGroup[];
  ignoredRows: ParsedDebtRow[];
  totalRowsRead: number;
}

const SPANISH_MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

const MONTH_NAME_MAP: Record<string, number> = {
  ene: 1, enero: 1, jan: 1, january: 1,
  feb: 2, febrero: 2, february: 2,
  mar: 3, marzo: 3, march: 3,
  abr: 4, abril: 4, apr: 4, april: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6, june: 6,
  jul: 7, julio: 7, july: 7,
  ago: 8, agosto: 8, aug: 8, august: 8,
  sep: 9, sept: 9, set: 9, septiembre: 9, setiembre: 9, september: 9,
  oct: 10, octubre: 10, october: 10,
  nov: 11, noviembre: 11, november: 11,
  dic: 12, diciembre: 12, dec: 12, december: 12,
};

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

const normalizeText = (s: string): string =>
  (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const cleanKey = (s: string): string =>
  normalizeText(s).replace(/[^a-z0-9]/g, '');

export const parseNumberCell = (val: unknown): number => {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0;
  }
  if (typeof val !== 'string') return 0;

  let s = val.replace(/[$€£\s]/g, '').replace(/ars/gi, '').trim();
  if (!s) return 0;

  const isPercent = s.endsWith('%');
  if (isPercent) s = s.slice(0, -1).trim();

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');

  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      // Formato argentino/europeo: 1.234.567,89
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // Formato inglés: 1,234,567.89
      s = s.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const afterComma = s.slice(lastComma + 1);
    if (afterComma.length <= 2) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  }

  s = s.replace(/[^0-9.-]/g, '');
  const parsed = parseFloat(s);
  if (!Number.isFinite(parsed)) return 0;
  return isPercent ? parsed / 100 : parsed;
};

interface ParsedPeriod {
  label: string;
  year?: number;
  month?: number;
}

export const parsePeriodCell = (rawVal: unknown, strictDateOrMonth = false): ParsedPeriod | null => {
  if (rawVal === null || rawVal === undefined || rawVal === '') return null;

  // 1. Número serial de fecha de Excel (evita desfases de zona horaria usando SSF.parse_date_code)
  if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
    if (rawVal > 20000 && rawVal < 90000) {
      const code = XLSX.SSF.parse_date_code(rawVal);
      if (code && code.y >= 1990 && code.y <= 2150 && code.m >= 1 && code.m <= 12) {
        return {
          label: `${SPANISH_MONTHS[code.m - 1]} de ${code.y}`,
          year: code.y,
          month: code.m,
        };
      }
    }
    return null;
  }

  // 2. Objeto Date
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    const y = rawVal.getUTCFullYear();
    const m = rawVal.getUTCMonth() + 1;
    if (y >= 1990 && y <= 2150 && m >= 1 && m <= 12) {
      return {
        label: `${SPANISH_MONTHS[m - 1]} de ${y}`,
        year: y,
        month: m,
      };
    }
    return null;
  }

  // 3. Texto
  const text = String(rawVal).trim();
  if (!text) return null;

  const norm = normalizeText(text);
  if (/^(total|subtotal|suma|mes adeudado|periodo|detalle|concepto|resumen)\b/.test(norm)) {
    return null;
  }

  // Formato ISO: YYYY-MM-DD o YYYY-MM
  const isoMatch = norm.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    if (m >= 1 && m <= 12) {
      return { label: `${SPANISH_MONTHS[m - 1]} de ${y}`, year: y, month: m };
    }
  }

  // Formato MM/YYYY o M/YYYY
  const mmYyyyMatch = norm.match(/^(\d{1,2})[-/](\d{4})$/);
  if (mmYyyyMatch) {
    const m = Number(mmYyyyMatch[1]);
    const y = Number(mmYyyyMatch[2]);
    if (m >= 1 && m <= 12) {
      return { label: `${SPANISH_MONTHS[m - 1]} de ${y}`, year: y, month: m };
    }
  }

  // Formato D/M/YYYY o M/D/YYYY (para fechas formateadas como texto)
  const dmyMatch = norm.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += 2000;
    // Si el segundo número > 12, el primero es mes (M/D/Y); si el primero > 12, es D/M/Y;
    // si es día 1 (ej. 4/1/2025 vs 1/4/2025), asumimos DD/MM/YYYY en textos españoles salvo que second === 1 && first > 1
    let m = second;
    if (second > 12 && first <= 12) {
      m = first;
    } else if (first <= 12 && second === 1 && first !== 1) {
      // Ej: "4/1/2025" exportado en formato inglés M/D/YYYY
      m = first;
    }
    if (m >= 1 && m <= 12 && y >= 1990 && y <= 2150) {
      return { label: `${SPANISH_MONTHS[m - 1]} de ${y}`, year: y, month: m };
    }
  }

  // Formato texto con nombre de mes: "Abril 2025", "abril de 2025", "Feb-25", "Ene/2026"
  const monthTextMatch = norm.match(/^([a-z]+)\s*(?:de\s+|del\s+|[-/]\s*)?(\d{2,4})$/);
  if (monthTextMatch) {
    const monthNum = MONTH_NAME_MAP[monthTextMatch[1]];
    let y = Number(monthTextMatch[2]);
    if (y < 100) y += 2000;
    if (monthNum && y >= 1990 && y <= 2150) {
      return { label: `${SPANISH_MONTHS[monthNum - 1]} de ${y}`, year: y, month: monthNum };
    }
  }

  // En modo simple (plantilla 4 columnas) aceptamos texto libre como período
  if (!strictDateOrMonth) {
    return { label: text };
  }

  return null;
};

interface UnitSignature {
  kind: 'depto' | 'local' | 'cochera' | 'oficina' | 'casa' | 'generic';
  core: string;
  normalized: string;
}

const extractUnitSignature = (raw: string): UnitSignature => {
  let cleaned = normalizeText(raw)
    .replace(/^deudas?\s*[-:_]?\s*/i, '')
    .replace(/^(unidad\s+funcional|unidad|u\.?\s*f\.?)\s*[-:#°º]?\s*/i, '')
    .trim();

  let kind: UnitSignature['kind'] = 'generic';

  const kindPatterns: { regex: RegExp; kind: UnitSignature['kind'] }[] = [
    { regex: /^(departamentos?|deptos?|dptos?|dtos?|dept\.?|dep\.?)\s*[-:#°º]?\s*/i, kind: 'depto' },
    { regex: /^(locales?|loc\.?)\s*[-:#°º]?\s*/i, kind: 'local' },
    { regex: /^(cocheras?|coch\.?|garages?|gar\.?)\s*[-:#°º]?\s*/i, kind: 'cochera' },
    { regex: /^(oficinas?|ofic\.?|of\.?)\s*[-:#°º]?\s*/i, kind: 'oficina' },
    { regex: /^(casas?|lotes?|ph|duplex)\s*[-:#°º]?\s*/i, kind: 'casa' },
  ];

  for (const p of kindPatterns) {
    if (p.regex.test(cleaned)) {
      kind = p.kind;
      cleaned = cleaned.replace(p.regex, '').trim();
      break;
    }
  }

  // Quitar ceros a la izquierda en códigos numéricos/alfanuméricos (ej. "04" -> "4", "04A" -> "4a")
  const core = cleaned
    .replace(/^n[°ºo.]?\s*/i, '')
    .replace(/\s+/g, '')
    .replace(/^0+(?=\d)/, '');

  return {
    kind,
    core,
    normalized: normalizeText(raw).replace(/^deudas?\s*[-:_]?\s*/i, '').trim(),
  };
};

export const findMatchingUnit = (
  candidates: string[],
  units: Unit[],
  ownerHint?: string
): Unit | undefined => {
  const validCandidates = candidates.map(c => (c || '').trim()).filter(Boolean);
  if (validCandidates.length === 0 || units.length === 0) return undefined;

  const unitSigs = units.map(u => ({
    unit: u,
    sig: extractUnitSignature(u.unitNumber),
    exactNorm: normalizeText(u.unitNumber),
  }));

  // 1. Coincidencia exacta normalizada
  for (const cand of validCandidates) {
    const candNorm = normalizeText(cand).replace(/^deudas?\s*[-:_]?\s*/i, '').trim();
    const exact = unitSigs.find(u => u.exactNorm === candNorm);
    if (exact) return exact.unit;
  }

  // 2. Coincidencia exacta de (tipo + código core), ej: "Depto 4" <-> "Departamento 4"
  for (const cand of validCandidates) {
    const cSig = extractUnitSignature(cand);
    if (!cSig.core) continue;
    const match = unitSigs.find(u => u.sig.core === cSig.core && u.sig.kind === cSig.kind);
    if (match) return match.unit;
  }

  // 3. Coincidencia por código core cuando uno de los lados es genérico (ej: "Depto 4" <-> "4" o "UF 4")
  for (const cand of validCandidates) {
    const cSig = extractUnitSignature(cand);
    if (!cSig.core) continue;
    const compatible = unitSigs.filter(
      u => u.sig.core === cSig.core && (u.sig.kind === 'generic' || cSig.kind === 'generic')
    );
    if (compatible.length === 1) return compatible[0].unit;
  }

  // 4. Coincidencia única por core dentro de todo el padrón (solo si no choca tipo explícito distinto)
  for (const cand of validCandidates) {
    const cSig = extractUnitSignature(cand);
    if (!cSig.core) continue;
    const sameCore = unitSigs.filter(u => u.sig.core === cSig.core);
    if (sameCore.length === 1) {
      const targetKind = sameCore[0].sig.kind;
      const incompatible =
        cSig.kind !== 'generic' &&
        targetKind !== 'generic' &&
        cSig.kind !== targetKind;
      if (!incompatible) return sameCore[0].unit;
    }
  }

  // 5. Fallback por propietario (si viene de Hoja1 y es único en el consorcio)
  if (ownerHint && ownerHint.trim().length >= 3) {
    const normHint = normalizeText(ownerHint).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    const hintTokens = normHint.split(' ').filter(t => t.length >= 3);
    if (hintTokens.length > 0) {
      const ownerMatches = units.filter(u => {
        const uOwner = normalizeText(u.ownerName).replace(/,/g, ' ');
        return hintTokens.every(tok => uOwner.includes(tok));
      });
      if (ownerMatches.length === 1) return ownerMatches[0];
    }
  }

  return undefined;
};

interface SummarySheetMeta {
  unitLabel?: string;
  ownerName?: string;
  summaryTotal?: number;
}

/**
 * Extrae metadatos opcionales de hojas resumen (como "Hoja1") cuyas fórmulas apunten a hojas "DEUDA ...".
 */
const extractSummarySheetLinks = (
  workbook: XLSX.WorkBook,
  debtSheetNames: string[]
): Map<string, SummarySheetMeta> => {
  const result = new Map<string, SummarySheetMeta>();
  const debtSheetSet = new Set(debtSheetNames);

  for (const sheetName of workbook.SheetNames) {
    if (debtSheetSet.has(sheetName)) continue;
    const ws = workbook.Sheets[sheetName];
    if (!ws || !ws['!ref']) continue;

    const range = XLSX.utils.decode_range(ws['!ref']);
    const maxRow = Math.min(range.e.r, 200);
    const maxCol = Math.min(range.e.c, 12);

    for (let r = range.s.r; r <= maxRow; r++) {
      let referencedSheet: string | null = null;
      let totalFromRow: number | undefined = undefined;

      for (let c = range.s.c; c <= maxCol; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (!cell) continue;
        const formula = typeof cell.f === 'string' ? cell.f : '';
        if (formula) {
          for (const ds of debtSheetNames) {
            if (formula.toLowerCase().includes(ds.toLowerCase())) {
              referencedSheet = ds;
              break;
            }
          }
        }
      }

      if (referencedSheet) {
        const colA = ws[XLSX.utils.encode_cell({ r, c: 0 })]?.v;
        const colB = ws[XLSX.utils.encode_cell({ r, c: 1 })]?.v;
        const colF = ws[XLSX.utils.encode_cell({ r, c: 5 })]?.v;

        if (typeof colF === 'number' && Number.isFinite(colF) && colF > 0) {
          totalFromRow = round2(colF);
        }

        const existing = result.get(referencedSheet) || {};
        result.set(referencedSheet, {
          unitLabel: existing.unitLabel || (colA ? String(colA).trim() : undefined),
          ownerName: existing.ownerName || (colB ? String(colB).trim() : undefined),
          summaryTotal: existing.summaryTotal ?? totalFromRow,
        });
      }
    }
  }

  return result;
};

const isPerUnitDebtSheet = (sheetName: string, ws: XLSX.WorkSheet): boolean => {
  // Debe tener "DEUDA" seguido de un identificador (ej: "DEUDA Depto 4", "DEUDA 1A"), no solo "Deudas"
  if (!/^deudas?\s+\S+/i.test(sheetName.trim())) return false;

  const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: true, defval: null });
  if (!matrix || matrix.length < 2) return false;

  // Verificar que en las primeras 5 filas (cols A-F) haya encabezados de período/base y NO una columna "Unidad"
  const topRows = matrix.slice(0, 5).map(row => (row || []).slice(0, 6).map(c => cleanKey(String(c || ''))));
  const hasUnitCol = topRows.some(row => row.some(k => k === 'unidad' || k === 'unidadfuncional'));
  if (hasUnitCol) return false;

  const hasPeriodOrBaseHeader = topRows.some(
    row =>
      row.some(k => k.includes('mes') || k.includes('periodo') || k.includes('fecha')) &&
      row.some(k => k.includes('base') || k.includes('deuda') || k.includes('capital') || k.includes('importe'))
  );

  return hasPeriodOrBaseHeader;
};

const parseMultiSheetDebtWorkbook = (
  workbook: XLSX.WorkBook,
  debtSheetNames: string[],
  units: Unit[]
): ParsedDebtWorkbook => {
  const summaryLinks = extractSummarySheetLinks(workbook, debtSheetNames);
  const groups: ParsedUnitGroup[] = [];
  const ignoredRows: ParsedDebtRow[] = [];
  let totalRowsRead = 0;
  const nowIso = new Date().toISOString();

  debtSheetNames.forEach((sheetName, sheetIdx) => {
    const ws = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, raw: true, defval: null });
    const summaryMeta = summaryLinks.get(sheetName);
    const sourceUnitLabel = sheetName.trim().replace(/^deudas?\s*[-:_]?\s*/i, '').trim();

    // Detectar fila de encabezados dentro de las primeras 5 filas (solo columnas A..F)
    let headerRowIdx = 0;
    let colPeriod = 0;
    let colBase = 1;
    let colMoraInicial = 2;
    let colTemRate = 3;
    let colMoraTem = 4;
    let colTotal = 5;

    for (let r = 0; r < Math.min(5, matrix.length); r++) {
      const cells = (matrix[r] || []).slice(0, 6).map(c => cleanKey(String(c || '')));
      const pIdx = cells.findIndex(k => k.includes('mes') || k.includes('periodo') || k.includes('fecha'));
      const bIdx = cells.findIndex(k => k.includes('base') || k.includes('capital') || k === 'deuda' || k.includes('deudabase'));
      if (pIdx !== -1 && bIdx !== -1) {
        headerRowIdx = r;
        colPeriod = pIdx;
        colBase = bIdx;

        const mInitIdx = cells.findIndex(k => k.includes('morainicial') || k.includes('inicial') || k.includes('punitorio'));
        const temRateIdx = cells.findIndex(k => k.includes('tasa') || k.includes('temacum') || k.includes('porcentaje'));
        const mTemIdx = cells.findIndex((k, idx) => idx !== temRateIdx && (k.includes('moratem') || k.includes('interestem') || k === 'interes' || k === 'intereses'));
        const totIdx = cells.findIndex(k => k.includes('total'));

        if (mInitIdx !== -1) colMoraInicial = mInitIdx;
        if (temRateIdx !== -1) colTemRate = temRateIdx;
        if (mTemIdx !== -1) colMoraTem = mTemIdx;
        if (totIdx !== -1) colTotal = totIdx;
        break;
      }
    }

    const matchedUnit = findMatchingUnit(
      [sourceUnitLabel, summaryMeta?.unitLabel || ''],
      units,
      summaryMeta?.ownerName
    );

    const newDebts: DebtItem[] = [];
    let runningBaseSum = 0;

    for (let r = headerRowIdx + 1; r < matrix.length; r++) {
      // Leer ESTRICTAMENTE columnas A-F (índices 0..5) para ignorar tablas auxiliares a la derecha (ej. cols J-O)
      const row = (matrix[r] || []).slice(0, 6);
      const isRowEmpty = row.every(c => c === null || c === undefined || String(c).trim() === '');
      if (isRowEmpty) continue;

      // Omitir filas de TOTAL / SUBTOTAL en columnas A-F
      const isTotalRow = row.some(
        c => typeof c === 'string' && /\b(total|subtotal|suma\s+total)\b/i.test(normalizeText(c))
      );
      if (isTotalRow) continue;

      const rawPeriod = row[colPeriod];
      const baseAmount = round2(Math.max(0, parseNumberCell(row[colBase])));
      const sheetTotal = round2(Math.max(0, parseNumberCell(row[colTotal])));

      const periodInfo = parsePeriodCell(rawPeriod, true);
      if (!periodInfo) {
        // Si es una fila de total sin etiqueta "TOTAL" (coincide con la suma acumulada), omitir silenciosamente
        const looksLikeUnlabeledTotal =
          newDebts.length > 0 &&
          rawPeriod === null &&
          baseAmount > 0 &&
          Math.abs(baseAmount - runningBaseSum) < 1;
        if (!looksLikeUnlabeledTotal && (rawPeriod !== null || baseAmount > 0)) {
          ignoredRows.push({
            rowNumber: r + 1,
            sheetName,
            unitNumber: matchedUnit?.unitNumber || sourceUnitLabel,
            period: String(rawPeriod || '-'),
            baseAmount,
            accumulatedInterest: 0,
            status: 'INVALID_DATA',
            errorMessage: `No se reconoció un período válido en la columna A de "${sheetName}".`,
          });
        }
        continue;
      }

      totalRowsRead++;

      if (baseAmount <= 0 && sheetTotal <= 0) {
        continue;
      }

      const moraInicial = round2(Math.max(0, parseNumberCell(row[colMoraInicial])));
      const temRateRaw = Math.max(0, parseNumberCell(row[colTemRate]));
      const moraTem = round2(Math.max(0, parseNumberCell(row[colMoraTem])));

      let interestAmount = 0;
      if (moraInicial > 0 || moraTem > 0) {
        interestAmount = round2(moraInicial + moraTem);
        // Si el Total de la hoja difiere en pocos centavos por redondeo intermedio de Excel, igualar al centavo exacto del Total
        if (sheetTotal > baseAmount && Math.abs(baseAmount + interestAmount - sheetTotal) <= 0.05) {
          interestAmount = round2(sheetTotal - baseAmount);
        }
      } else if (sheetTotal > baseAmount) {
        interestAmount = round2(sheetTotal - baseAmount);
      }

      const total = round2(baseAmount + interestAmount);
      const interestRate = baseAmount > 0 ? round2((interestAmount / baseAmount) * 100) : 0;

      // Construir Kárdex evolutivo de intereses (Mora Inicial + Mora TEM Acumulada)
      const interestLogs: InterestLog[] = [];
      let runningTotal = baseAmount;

      let periodIso = nowIso;
      let nextMonthIso = nowIso;
      if (periodInfo.year && periodInfo.month) {
        periodIso = new Date(Date.UTC(periodInfo.year, periodInfo.month - 1, 1, 12, 0, 0)).toISOString();
        const nextY = periodInfo.month === 12 ? periodInfo.year + 1 : periodInfo.year;
        const nextM = periodInfo.month === 12 ? 1 : periodInfo.month + 1;
        nextMonthIso = new Date(Date.UTC(nextY, nextM - 1, 1, 12, 0, 0)).toISOString();
      }

      if (moraInicial > 0) {
        runningTotal = round2(runningTotal + moraInicial);
        const initRate = baseAmount > 0 ? round2((moraInicial / baseAmount) * 100) : 10;
        interestLogs.push({
          dateApplied: nextMonthIso,
          rate: initRate,
          addedAmount: moraInicial,
          currentTotal: runningTotal,
        });
      }

      if (moraTem > 0) {
        const adjustedTemAmount = round2(total - runningTotal);
        const temRatePct =
          temRateRaw > 0
            ? round2(temRateRaw <= 5 ? temRateRaw * 100 : temRateRaw)
            : baseAmount > 0
              ? round2((adjustedTemAmount / baseAmount) * 100)
              : 0;
        interestLogs.push({
          dateApplied: nowIso,
          rate: temRatePct,
          addedAmount: adjustedTemAmount > 0 ? adjustedTemAmount : moraTem,
          currentTotal: total,
        });
      } else if (interestAmount > 0 && moraInicial === 0) {
        interestLogs.push({
          dateApplied: nowIso,
          rate: interestRate,
          addedAmount: interestAmount,
          currentTotal: total,
        });
      }

      const debtItem: DebtItem = {
        id: `debt_imp_${Date.now()}_${sheetIdx}_${newDebts.length}_${Math.random().toString(36).slice(2, 7)}`,
        period: periodInfo.label,
        baseAmount,
        interestRate,
        interestAmount,
        total,
        paidAmount: 0,
        createdAt: periodIso,
        interestLogs,
      };

      newDebts.push(debtItem);
      runningBaseSum = round2(runningBaseSum + baseAmount);
    }

    if (newDebts.length === 0) return;

    const subtotalBase = round2(newDebts.reduce((s, d) => s + d.baseAmount, 0));
    const subtotalInterest = round2(newDebts.reduce((s, d) => s + d.interestAmount, 0));
    const subtotalDebt = round2(newDebts.reduce((s, d) => s + d.total, 0));

    let summaryDiscrepancyNote: string | undefined;
    if (
      summaryMeta?.summaryTotal !== undefined &&
      Math.abs(summaryMeta.summaryTotal - subtotalDebt) > 1
    ) {
      const fmt = (v: number) =>
        new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 }).format(v);
      summaryDiscrepancyNote = `En la hoja resumen figuraba ${fmt(summaryMeta.summaryTotal)}, pero la hoja "${sheetName}" suma ${fmt(subtotalDebt)} (se importan todos los períodos reales de la hoja individual).`;
    }

    groups.push({
      groupKey: sheetName,
      sourceSheetName: sheetName,
      sourceUnitLabel,
      matchedUnitId: matchedUnit ? matchedUnit.id : null,
      unitNumber: matchedUnit ? matchedUnit.unitNumber : sourceUnitLabel,
      ownerName: matchedUnit ? matchedUnit.ownerName : summaryMeta?.ownerName || 'Sin unidad asignada',
      summaryOwnerHint: summaryMeta?.ownerName,
      newDebts,
      existingDebtsCount: matchedUnit ? (matchedUnit.debts || []).length : 0,
      subtotalBase,
      subtotalInterest,
      subtotalDebt,
      summaryDiscrepancyNote,
    });
  });

  return {
    format: 'MULTI_SHEET_DEUDA',
    detectedSheets: debtSheetNames,
    groups,
    ignoredRows,
    totalRowsRead,
  };
};

const parseSimpleTableDebtWorkbook = (
  workbook: XLSX.WorkBook,
  units: Unit[]
): ParsedDebtWorkbook => {
  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const rows: Record<string, unknown>[] = XLSX.utils.sheet_to_json(worksheet, { raw: true });

  const getRowValue = (row: Record<string, unknown>, ...aliases: string[]): unknown => {
    const rowKeys = Object.keys(row);
    for (const alias of aliases) {
      const cleanedAlias = cleanKey(alias);
      const foundKey = rowKeys.find(k => cleanKey(k) === cleanedAlias);
      if (foundKey && row[foundKey] !== undefined) {
        return row[foundKey];
      }
    }
    return undefined;
  };

  const groupsMap = new Map<string, ParsedUnitGroup>();
  const ignoredRows: ParsedDebtRow[] = [];
  let totalRowsRead = 0;
  const nowIso = new Date().toISOString();

  rows.forEach((row, idx) => {
    const unitVal = String(getRowValue(row, 'Unidad', 'Depto', 'UF', 'Unidad Funcional') || '').trim();
    const rawPeriod = getRowValue(row, 'Periodo', 'Período', 'Mes', 'Mes Adeudado');
    const baseAmountRaw = getRowValue(row, 'MontoBase', 'Monto Base', 'Capital', 'Base', 'Deuda Base', 'Importe');
    const interestRaw = getRowValue(row, 'InteresAcumulado', 'Interés Acumulado', 'Interes', 'Interés', 'Intereses', 'Mora');

    if (!unitVal && (rawPeriod === undefined || rawPeriod === '') && baseAmountRaw === undefined) {
      return;
    }

    totalRowsRead++;
    const baseAmount = round2(Math.max(0, parseNumberCell(baseAmountRaw)));
    const interestAmount = round2(Math.max(0, parseNumberCell(interestRaw)));
    const periodInfo = parsePeriodCell(rawPeriod, false);
    const periodLabel = periodInfo?.label || '';
    const rowNum = idx + 2;

    if (!unitVal) {
      ignoredRows.push({
        rowNumber: rowNum,
        sheetName,
        unitNumber: 'Desconocida',
        period: periodLabel || 'Sin período',
        baseAmount,
        accumulatedInterest: interestAmount,
        status: 'INVALID_DATA',
        errorMessage: 'Falta especificar la columna Unidad.',
      });
      return;
    }

    if (!periodLabel || baseAmount <= 0) {
      ignoredRows.push({
        rowNumber: rowNum,
        sheetName,
        unitNumber: unitVal,
        period: periodLabel || '-',
        baseAmount,
        accumulatedInterest: interestAmount,
        status: 'INVALID_DATA',
        errorMessage: 'Debe contener un período válido y un MontoBase mayor a 0.',
      });
      return;
    }

    const targetUnit = findMatchingUnit([unitVal], units);
    const groupKey = targetUnit ? `unit:${targetUnit.id}` : `unmatched:${normalizeText(unitVal)}`;

    if (!groupsMap.has(groupKey)) {
      groupsMap.set(groupKey, {
        groupKey,
        sourceSheetName: sheetName,
        sourceUnitLabel: unitVal,
        matchedUnitId: targetUnit ? targetUnit.id : null,
        unitNumber: targetUnit ? targetUnit.unitNumber : unitVal,
        ownerName: targetUnit ? targetUnit.ownerName : 'Sin unidad asignada',
        newDebts: [],
        existingDebtsCount: targetUnit ? (targetUnit.debts || []).length : 0,
        subtotalBase: 0,
        subtotalInterest: 0,
        subtotalDebt: 0,
      });
    }

    const group = groupsMap.get(groupKey)!;
    const interestRate = baseAmount > 0 ? round2((interestAmount / baseAmount) * 100) : 0;
    const total = round2(baseAmount + interestAmount);
    const interestLogs: InterestLog[] =
      interestAmount > 0
        ? [
            {
              dateApplied: nowIso,
              rate: interestRate,
              addedAmount: interestAmount,
              currentTotal: total,
            },
          ]
        : [];

    const newDebt: DebtItem = {
      id: `debt_imp_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      period: periodLabel,
      baseAmount,
      interestRate,
      interestAmount,
      total,
      paidAmount: 0,
      createdAt: nowIso,
      interestLogs,
    };

    group.newDebts.push(newDebt);
    group.subtotalBase = round2(group.subtotalBase + baseAmount);
    group.subtotalInterest = round2(group.subtotalInterest + interestAmount);
    group.subtotalDebt = round2(group.subtotalDebt + total);
  });

  return {
    format: 'SIMPLE_TABLE',
    detectedSheets: [sheetName],
    groups: Array.from(groupsMap.values()),
    ignoredRows,
    totalRowsRead,
  };
};

export const parseDebtWorkbook = (
  workbook: XLSX.WorkBook,
  units: Unit[]
): ParsedDebtWorkbook => {
  const perUnitDebtSheets = workbook.SheetNames.filter(name => {
    const ws = workbook.Sheets[name];
    return ws ? isPerUnitDebtSheet(name, ws) : false;
  });

  if (perUnitDebtSheets.length > 0) {
    return parseMultiSheetDebtWorkbook(workbook, perUnitDebtSheets, units);
  }

  return parseSimpleTableDebtWorkbook(workbook, units);
};
