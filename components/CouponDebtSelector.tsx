import React, { useState } from 'react';
import { DebtItem } from '../types';
import { CouponDebtPrintSelection, getDebtSelectionKey } from '../services/pdfService';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  RefreshCw,
  Users,
} from 'lucide-react';

const formatCurrency = (amount: number) =>
  new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount || 0);

export interface DebtorUnitPrintItem {
  unitId: string;
  unitNumber: string;
  owner: string;
  monthQuota: number;
  priorDebts: DebtItem[];
  initialBalance: number;
  priorDebtTotal: number;
}

export type UnitDebtSelectionMap = Record<string, CouponDebtPrintSelection>;

export const buildInitialDebtSelections = (
  debtorUnits: DebtorUnitPrintItem[],
  defaultIncludeAll = true
): UnitDebtSelectionMap => {
  const map: UnitDebtSelectionMap = {};
  debtorUnits.forEach(u => {
    map[u.unitId] = {
      includeDebt: defaultIncludeAll,
      selectedDebtKeys: u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx)),
      includeInitialBalance: u.initialBalance > 0,
      recipientLabel: '',
    };
  });
  return map;
};

export const computeUnitSelectedDebt = (
  unitItem: DebtorUnitPrintItem,
  selection?: CouponDebtPrintSelection
): { selectedTotal: number; selectedCount: number; totalCount: number; isAttached: boolean } => {
  const totalCount = unitItem.priorDebts.length + (unitItem.initialBalance > 0 ? 1 : 0);
  if (!selection || !selection.includeDebt) {
    return { selectedTotal: 0, selectedCount: 0, totalCount, isAttached: false };
  }

  const keySet = new Set(
    selection.selectedDebtKeys ?? unitItem.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx))
  );
  const includeInit = selection.includeInitialBalance !== false && unitItem.initialBalance > 0;

  let selectedTotal = includeInit ? Number(unitItem.initialBalance.toFixed(2)) : 0;
  let selectedCount = includeInit ? 1 : 0;

  unitItem.priorDebts.forEach((d, idx) => {
    if (keySet.has(getDebtSelectionKey(d, idx))) {
      selectedTotal = Number((selectedTotal + (d.total || 0)).toFixed(2));
      selectedCount++;
    }
  });

  return {
    selectedTotal,
    selectedCount,
    totalCount,
    isAttached: selectedTotal > 0,
  };
};

interface CouponDebtSelectorProps {
  debtorUnits: DebtorUnitPrintItem[];
  totalUnitsCount: number;
  selections: UnitDebtSelectionMap;
  onChangeSelections: React.Dispatch<React.SetStateAction<UnitDebtSelectionMap>>;
  showUnitDownloadActions?: boolean;
  onDownloadUnitCoupon?: (unitId: string, selection: CouponDebtPrintSelection) => void;
  onDownloadUnitAnnexOnly?: (unitId: string, selection: CouponDebtPrintSelection) => void;
}

const RECIPIENT_PRESETS = [
  { value: '', label: 'General' },
  { value: 'Inquilino', label: 'Inquilino' },
  { value: 'Propietario', label: 'Propietario' },
];

const CouponDebtSelector: React.FC<CouponDebtSelectorProps> = ({
  debtorUnits,
  totalUnitsCount,
  selections,
  onChangeSelections,
  showUnitDownloadActions = false,
  onDownloadUnitCoupon,
  onDownloadUnitAnnexOnly,
}) => {
  const [expandedUnitIds, setExpandedUnitIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (unitId: string) => {
    setExpandedUnitIds(prev => ({ ...prev, [unitId]: !prev[unitId] }));
  };

  const getSelectionFor = (u: DebtorUnitPrintItem): CouponDebtPrintSelection => {
    return (
      selections[u.unitId] || {
        includeDebt: true,
        selectedDebtKeys: u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx)),
        includeInitialBalance: u.initialBalance > 0,
        recipientLabel: '',
      }
    );
  };

  const handleSetAllUnits = (include: boolean) => {
    onChangeSelections(prev => {
      const next: UnitDebtSelectionMap = { ...prev };
      debtorUnits.forEach(u => {
        const cur = prev[u.unitId] || getSelectionFor(u);
        const allKeys = u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx));
        const hasAnyKey = (cur.selectedDebtKeys || []).length > 0 || Boolean(cur.includeInitialBalance && u.initialBalance > 0);
        next[u.unitId] = {
          ...cur,
          includeDebt: include,
          selectedDebtKeys: include && !hasAnyKey ? allKeys : (cur.selectedDebtKeys ?? allKeys),
          includeInitialBalance: include && !hasAnyKey ? u.initialBalance > 0 : cur.includeInitialBalance,
        };
      });
      return next;
    });
  };

  const handleToggleUnit = (u: DebtorUnitPrintItem) => {
    onChangeSelections(prev => {
      const cur = prev[u.unitId] || getSelectionFor(u);
      const nextInclude = !cur.includeDebt;
      const allKeys = u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx));
      const hasAnySelected =
        (cur.selectedDebtKeys || []).length > 0 || Boolean(cur.includeInitialBalance && u.initialBalance > 0);
      return {
        ...prev,
        [u.unitId]: {
          ...cur,
          includeDebt: nextInclude,
          selectedDebtKeys: nextInclude && !hasAnySelected ? allKeys : (cur.selectedDebtKeys ?? allKeys),
          includeInitialBalance: nextInclude && !hasAnySelected ? u.initialBalance > 0 : cur.includeInitialBalance,
        },
      };
    });
  };

  const handleTogglePeriod = (u: DebtorUnitPrintItem, key: string) => {
    onChangeSelections(prev => {
      const cur = prev[u.unitId] || getSelectionFor(u);
      const curKeys = new Set(cur.selectedDebtKeys ?? u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx)));
      if (curKeys.has(key)) {
        curKeys.delete(key);
      } else {
        curKeys.add(key);
      }
      const nextKeys = Array.from(curKeys);
      const hasAnything = nextKeys.length > 0 || Boolean(cur.includeInitialBalance && u.initialBalance > 0);
      return {
        ...prev,
        [u.unitId]: {
          ...cur,
          includeDebt: hasAnything,
          selectedDebtKeys: nextKeys,
        },
      };
    });
  };

  const handleToggleInitialBalance = (u: DebtorUnitPrintItem) => {
    onChangeSelections(prev => {
      const cur = prev[u.unitId] || getSelectionFor(u);
      const nextInit = !(cur.includeInitialBalance !== false);
      const curKeys = cur.selectedDebtKeys ?? u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx));
      const hasAnything = curKeys.length > 0 || (nextInit && u.initialBalance > 0);
      return {
        ...prev,
        [u.unitId]: {
          ...cur,
          includeDebt: hasAnything,
          includeInitialBalance: nextInit,
        },
      };
    });
  };

  const handleUnitBulkPeriods = (u: DebtorUnitPrintItem, action: 'ALL' | 'NONE' | 'INVERT') => {
    onChangeSelections(prev => {
      const cur = prev[u.unitId] || getSelectionFor(u);
      const allKeys = u.priorDebts.map((d, idx) => getDebtSelectionKey(d, idx));

      let nextKeys: string[] = [];
      let nextInit = false;

      if (action === 'ALL') {
        nextKeys = allKeys;
        nextInit = u.initialBalance > 0;
      } else if (action === 'NONE') {
        nextKeys = [];
        nextInit = false;
      } else {
        const currentSet = new Set(cur.selectedDebtKeys ?? allKeys);
        nextKeys = allKeys.filter(k => !currentSet.has(k));
        nextInit = u.initialBalance > 0 ? !(cur.includeInitialBalance !== false) : false;
      }

      const hasAnything = nextKeys.length > 0 || nextInit;
      return {
        ...prev,
        [u.unitId]: {
          ...cur,
          includeDebt: hasAnything,
          selectedDebtKeys: nextKeys,
          includeInitialBalance: nextInit,
        },
      };
    });
  };

  const handleSetRecipientLabel = (u: DebtorUnitPrintItem, label: string) => {
    onChangeSelections(prev => {
      const cur = prev[u.unitId] || getSelectionFor(u);
      return {
        ...prev,
        [u.unitId]: {
          ...cur,
          recipientLabel: label,
        },
      };
    });
  };

  const upToDateCount = Math.max(0, totalUnitsCount - debtorUnits.length);

  let attachedUnitsCount = 0;
  let totalSelectedDebtAll = 0;
  debtorUnits.forEach(u => {
    const stats = computeUnitSelectedDebt(u, getSelectionFor(u));
    if (stats.isAttached) {
      attachedUnitsCount++;
      totalSelectedDebtAll = Number((totalSelectedDebtAll + stats.selectedTotal).toFixed(2));
    }
  });

  if (debtorUnits.length === 0) {
    return (
      <div className="p-5 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
        <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto mb-1.5" />
        <p className="text-sm font-bold text-emerald-900">¡Todas las unidades están al día!</p>
        <p className="text-xs text-emerald-700 mt-0.5">
          Todos los cupones se imprimirán en <strong>1 sola hoja</strong> (sin anexo de deuda).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Encabezado y controles globales */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-black text-slate-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            Unidades con Deuda Acumulada ({debtorUnits.length})
          </h4>
          <p className="text-[11px] text-slate-500 mt-0.5">
            La liquidación del mes siempre va en <strong>Hoja 1</strong>. Elegí a qué unidades adjuntar deuda en{' '}
            <strong>Hoja 2 separada</strong> o desplegá una unidad para tildar períodos puntuales (ej. inquilino vs propietario).
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 self-start sm:self-center">
          <button
            type="button"
            onClick={() => handleSetAllUnits(true)}
            className="px-2.5 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-[11px] font-bold transition-colors"
          >
            Adjuntar a todos
          </button>
          <button
            type="button"
            onClick={() => handleSetAllUnits(false)}
            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-bold transition-colors"
          >
            Ninguno (Solo Hoja 1)
          </button>
        </div>
      </div>

      {/* Lista de unidades con deuda */}
      <div className="border border-slate-200 rounded-xl overflow-hidden shadow-sm divide-y divide-slate-200 max-h-80 overflow-y-auto bg-white">
        {debtorUnits.map(u => {
          const sel = getSelectionFor(u);
          const stats = computeUnitSelectedDebt(u, sel);
          const isExpanded = Boolean(expandedUnitIds[u.unitId]);
          const isPartial = stats.isAttached && stats.selectedCount < stats.totalCount;

          return (
            <div key={u.unitId} className={stats.isAttached ? 'bg-white' : 'bg-slate-50/70'}>
              {/* Fila resumen de la unidad */}
              <div className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50 transition-colors">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={stats.isAttached}
                    onChange={() => handleToggleUnit(u)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0"
                    title={stats.isAttached ? 'Quitar Hoja 2 de deuda para esta unidad' : 'Adjuntar Hoja 2 de deuda para esta unidad'}
                  />

                  <button
                    type="button"
                    onClick={() => toggleExpand(u.unitId)}
                    className="mt-0.5 p-0.5 text-slate-400 hover:text-indigo-600 rounded transition-colors shrink-0"
                    title="Desplegar períodos para elegir deudas específicas"
                  >
                    {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-slate-800 text-xs">{u.unitNumber}</span>
                      <span className="text-xs text-slate-600 font-medium truncate">{u.owner}</span>

                      {!stats.isAttached ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600">
                          Solo Hoja 1 (Sin deuda)
                        </span>
                      ) : isPartial ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                          Hoja 2: {stats.selectedCount} de {stats.totalCount} períodos
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                          Hoja 2: Deuda completa ({stats.totalCount})
                        </span>
                      )}

                      {stats.isAttached && sel.recipientLabel && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                          Para: {sel.recipientLabel}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleExpand(u.unitId)}
                      className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 mt-0.5 inline-flex items-center gap-1"
                    >
                      {isExpanded ? 'Ocultar períodos' : `Elegir períodos / Inquilino o Propietario (${stats.selectedCount}/${stats.totalCount})`}
                    </button>
                  </div>
                </div>

                {/* Montos + acciones individuales opcionales */}
                <div className="flex items-center justify-between sm:justify-end gap-3 pl-8 sm:pl-0 shrink-0">
                  <div className="text-right">
                    <p className={`text-xs font-black ${stats.isAttached ? 'text-red-600' : 'text-slate-400 line-through'}`}>
                      {stats.isAttached ? formatCurrency(stats.selectedTotal) : formatCurrency(u.priorDebtTotal)}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      Cuota mes: <strong className="text-slate-700">{formatCurrency(u.monthQuota)}</strong>
                    </p>
                  </div>

                  {showUnitDownloadActions && (
                    <div className="flex items-center gap-1.5">
                      {onDownloadUnitCoupon && (
                        <button
                          type="button"
                          onClick={() => onDownloadUnitCoupon(u.unitId, sel)}
                          className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors"
                          title={stats.isAttached ? 'Descargar Hoja 1 (Mes) + Hoja 2 (Deuda elegida)' : 'Descargar solo Hoja 1 (Mes)'}
                        >
                          <Download className="w-3.5 h-3.5" />
                          {stats.isAttached ? 'Cupón + Deuda' : 'Solo Cupón'}
                        </button>
                      )}
                      {onDownloadUnitAnnexOnly && (
                        <button
                          type="button"
                          disabled={!stats.isAttached}
                          onClick={() => onDownloadUnitAnnexOnly(u.unitId, sel)}
                          className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          title="Descargar únicamente la Hoja de Anexo de Deuda (con los períodos seleccionados)"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Solo Anexo
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Desglose expandido: etiqueta Propietario/Inquilino + checkboxes por período */}
              {isExpanded && (
                <div className="px-4 pb-3.5 pt-2.5 bg-slate-50 border-t border-slate-200/80 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200/80">
                    {/* Etiqueta en Hoja 2 */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold text-slate-600">Anexo dirigido a:</span>
                      {RECIPIENT_PRESETS.map(preset => {
                        const active = (sel.recipientLabel || '') === preset.value;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => handleSetRecipientLabel(u, preset.value)}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold border transition-colors ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Acciones rápidas sobre períodos */}
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => handleUnitBulkPeriods(u, 'ALL')}
                        className="font-bold text-indigo-600 hover:underline"
                      >
                        Todos
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => handleUnitBulkPeriods(u, 'NONE')}
                        className="font-bold text-slate-500 hover:underline"
                      >
                        Ninguno
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => handleUnitBulkPeriods(u, 'INVERT')}
                        className="font-bold text-amber-700 hover:underline inline-flex items-center gap-1"
                        title="Invierte los períodos tildados (ideal para separar meses del Inquilino y luego imprimir los del Propietario)"
                      >
                        <RefreshCw className="w-3 h-3" /> Invertir selección
                      </button>
                    </div>
                  </div>

                  {/* Listado de períodos con checkbox individual */}
                  <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                    {u.initialBalance > 0 && (
                      <label className="flex items-center justify-between gap-2 p-2 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 cursor-pointer text-xs">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={sel.includeDebt && sel.includeInitialBalance !== false}
                            onChange={() => handleToggleInitialBalance(u)}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span className="font-bold text-slate-700">Saldo Inicial / Deuda Previa</span>
                        </div>
                        <span className="font-black text-slate-900">{formatCurrency(u.initialBalance)}</span>
                      </label>
                    )}

                    {u.priorDebts.map((debt, idx) => {
                      const key = getDebtSelectionKey(debt, idx);
                      const checked =
                        sel.includeDebt &&
                        (sel.selectedDebtKeys ?? u.priorDebts.map((d, i) => getDebtSelectionKey(d, i))).includes(key);
                      return (
                        <label
                          key={key}
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg border cursor-pointer text-xs transition-colors ${
                            checked
                              ? 'bg-white border-red-200 hover:border-red-300'
                              : 'bg-slate-100/70 border-slate-200 text-slate-400 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleTogglePeriod(u, key)}
                              className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                            />
                            <span className={`font-bold capitalize truncate ${checked ? 'text-slate-800' : 'text-slate-500'}`}>
                              {debt.period || 'Período sin nombre'}
                            </span>
                            <span className="text-[10px] text-slate-400 hidden sm:inline">
                              Base: {formatCurrency(debt.baseAmount)}
                              {debt.interestAmount > 0 ? ` + Int: ${formatCurrency(debt.interestAmount)}` : ''}
                            </span>
                          </div>
                          <span className={`font-black whitespace-nowrap ${checked ? 'text-red-700' : 'text-slate-400 line-through'}`}>
                            {formatCurrency(debt.total)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pie resumen */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-900 text-white rounded-xl text-xs">
        <div className="flex items-center gap-2 flex-wrap">
          <Users className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            <strong>{attachedUnitsCount}</strong> UF con Hoja 2 de deuda •{' '}
            <strong>{totalUnitsCount - attachedUnitsCount}</strong> UF en 1 sola hoja ({upToDateCount} al día)
          </span>
        </div>
        <div className="font-bold">
          Deuda a imprimir en anexos:{' '}
          <span className="text-red-300 font-black">{formatCurrency(totalSelectedDebtAll)}</span>
        </div>
      </div>
    </div>
  );
};

export default CouponDebtSelector;
