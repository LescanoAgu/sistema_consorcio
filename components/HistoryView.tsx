import { formatLocalDate } from '../utils/dateUtils';
import React, { useState, useMemo, useRef } from 'react';
import { SettlementRecord, Unit, ConsortiumSettings, Consortium, DebtItem, Expense, ExpenseDistributionType } from '../types';
import {
  ChevronDown, ChevronRight, Calendar, Download, User, FolderArchive,
  FileText, Edit2, Upload, CheckSquare, Square, X, Loader2, AlertTriangle, CheckCircle2
} from 'lucide-react';
import { generateSettlementPDF, generateIndividualCouponPDF, normalizePeriod } from '../services/pdfService';
import { renameSettlementPeriod, restoreSettlementFromBackup } from '../services/firestoreService';

const MONTH_NAMES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount || 0);
};

interface BackupUnitItem {
  unitNumber: string;
  proratePercentage?: number;
  ordinaryAmount: number;
  extraordinaryAmount?: number;
  reserveAmount: number;
  totalToPay: number;
  creditApplied?: number;
  restoreDebtByDefault?: boolean;
  debtAmountToRestore?: number;
  note?: string;
}

interface BackupExpenseItem {
  description: string;
  amount: number;
  date: string;
  distributionType: ExpenseDistributionType;
  category: 'Ordinary' | 'Extraordinary';
  itemCategory: string;
  affectedUnitNumbers?: string[];
}

interface SettlementBackupPayload {
  month: string;
  dateClosed: string;
  firstExpirationDate?: string;
  secondExpirationDate?: string;
  couponMessage?: string;
  totalExpenses: number;
  totalCollected?: number;
  reserveBalanceStart?: number;
  reserveContribution?: number;
  reserveExpense?: number;
  reserveBalanceAtClose?: number;
  expenses: BackupExpenseItem[];
  units: BackupUnitItem[];
}

interface ParsedRestoreItem {
  unitNumber: string;
  matchedUnit?: Unit;
  proratePercentage: number;
  ordinaryAmount: number;
  extraordinaryAmount: number;
  reserveAmount: number;
  totalToPay: number;
  creditApplied: number;
  debtAmountToRestore: number;
  restoreDebt: boolean;
  note?: string;
}

interface HistoryViewProps {
  history: SettlementRecord[];
  consortium: Consortium; 
  units: Unit[];
  settings: ConsortiumSettings;
  onRefreshData?: () => Promise<void>;
}

const HistoryView: React.FC<HistoryViewProps> = ({ history, consortium, units, settings, onRefreshData }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedYears, setExpandedYears] = useState<string[]>([new Date().getFullYear().toString()]);

  // Estado para modal de Renombrar Período
  const [renamingRecord, setRenamingRecord] = useState<SettlementRecord | null>(null);
  const [renameMonthIdx, setRenameMonthIdx] = useState<number>(new Date().getMonth());
  const [renameYear, setRenameYear] = useState<number>(new Date().getFullYear());
  const [isRenaming, setIsRenaming] = useState(false);

  // Estado para modal de Restaurar Liquidación (JSON)
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [restorePayload, setRestorePayload] = useState<SettlementBackupPayload | null>(null);
  const [restoreItems, setRestoreItems] = useState<ParsedRestoreItem[]>([]);
  const [isRestoring, setIsRestoring] = useState(false);

  const { groupedByYear, years } = useMemo(() => {
      const sorted = [...history].sort((a, b) => new Date(b.dateClosed).getTime() - new Date(a.dateClosed).getTime());

      const grouped = sorted.reduce((acc, record) => {
          const year = new Date(record.dateClosed).getFullYear().toString();
          if (!acc[year]) acc[year] = [];
          acc[year].push(record);
          return acc;
      }, {} as Record<string, SettlementRecord[]>);

      const y = Object.keys(grouped).sort((a, b) => Number(b) - Number(a));
      return { groupedByYear: grouped, years: y };
  }, [history]);

  const toggleExpandRecord = (id: string) => {
    setExpandedId(expandedId === id ? null : id);
  };

  const toggleExpandYear = (year: string) => {
      if (expandedYears.includes(year)) {
          setExpandedYears(expandedYears.filter(y => y !== year));
      } else {
          setExpandedYears([...expandedYears, year]);
      }
  };

  const handleDownloadGeneral = (e: React.MouseEvent, record: SettlementRecord) => {
    e.stopPropagation();
    generateSettlementPDF(record, consortium, units);
  };

  const handleDownloadCoupon = (e: React.MouseEvent, record: SettlementRecord, unitId: string) => {
      e.stopPropagation();
      const unit = units.find(u => u.id === unitId);
      if (unit) {
          generateIndividualCouponPDF(record, unit, consortium, settings, units);
      }
  };

  const handleDownloadAllCoupons = (e: React.MouseEvent, record: SettlementRecord) => {
      e.stopPropagation();
      if (!confirm(`¿Descargar liquidación general y ${record.unitDetails?.length || 0} cupones individuales de ${record.month.toUpperCase()}?`)) return;
      
      generateSettlementPDF(record, consortium, units);
      
      if (record.unitDetails) {
          let delay = 500;
          record.unitDetails.forEach(detail => {
              if (detail.totalToPay > 0) {
                  setTimeout(() => {
                      const unit = units.find(u => u.id === detail.unitId);
                      if (unit) {
                          generateIndividualCouponPDF(record, unit, consortium, settings, units);
                      }
                  }, delay);
                  delay += 500;
              }
          });
      }
  };

  // --- RENOMBRAR PERÍODO ---
  const openRenameModal = (e: React.MouseEvent, record: SettlementRecord) => {
      e.stopPropagation();
      setRenamingRecord(record);
      const lower = (record.month || '').toLowerCase();
      const foundMonthIdx = MONTH_NAMES.findIndex(m => lower.includes(m));
      const yearMatch = lower.match(/\b(20\d{2})\b/);
      setRenameMonthIdx(foundMonthIdx >= 0 ? foundMonthIdx : new Date(record.dateClosed).getMonth());
      setRenameYear(yearMatch ? Number(yearMatch[1]) : new Date(record.dateClosed).getFullYear());
  };

  const handleConfirmRename = async () => {
      if (!renamingRecord) return;
      const newLabel = `${MONTH_NAMES[renameMonthIdx]} de ${renameYear}`;
      if (normalizePeriod(newLabel) === normalizePeriod(renamingRecord.month)) {
          alert('El período elegido es igual al actual.');
          return;
      }
      if (!confirm(`¿Renombrar la liquidación del ${formatLocalDate(renamingRecord.dateClosed)} de "${renamingRecord.month.toUpperCase()}" a "${newLabel.toUpperCase()}"?\n\nEsto actualizará automáticamente el Archivo Histórico y la etiqueta de deuda en todas las unidades.`)) {
          return;
      }

      setIsRenaming(true);
      try {
          await renameSettlementPeriod(consortium.id, renamingRecord.id, renamingRecord.month, newLabel, units);
          if (onRefreshData) await onRefreshData();
          setRenamingRecord(null);
          alert(`✅ Período renombrado a "${newLabel.toUpperCase()}" correctamente.`);
      } catch (err: any) {
          alert(err?.message || 'Error al renombrar el período.');
      } finally {
          setIsRenaming(false);
      }
  };

  // --- EXPORTAR BACKUP JSON DE UN PERÍODO ---
  const handleExportBackupJSON = (e: React.MouseEvent, record: SettlementRecord) => {
      e.stopPropagation();
      const unitById = new Map(units.map(u => [u.id, u]));
      const payload: SettlementBackupPayload = {
          month: record.month,
          dateClosed: record.dateClosed,
          firstExpirationDate: record.firstExpirationDate,
          secondExpirationDate: record.secondExpirationDate,
          couponMessage: record.couponMessage,
          totalExpenses: record.totalExpenses,
          totalCollected: record.totalCollected,
          reserveBalanceStart: record.reserveBalanceStart,
          reserveContribution: record.reserveContribution,
          reserveExpense: record.reserveExpense,
          reserveBalanceAtClose: record.reserveBalanceAtClose,
          expenses: (record.snapshotExpenses || []).map(exp => ({
              description: exp.description,
              amount: exp.amount,
              date: exp.date,
              distributionType: exp.distributionType,
              category: exp.category,
              itemCategory: exp.itemCategory,
              affectedUnitNumbers: exp.affectedUnitIds
                  ? exp.affectedUnitIds.map(id => unitById.get(id)?.unitNumber).filter(Boolean) as string[]
                  : undefined
          })),
          units: (record.unitDetails || []).map(d => {
              const u = unitById.get(d.unitId);
              return {
                  unitNumber: u?.unitNumber || d.unitId,
                  proratePercentage: d.proratePercentage ?? u?.proratePercentage ?? 0,
                  ordinaryAmount: d.ordinaryAmount ?? d.totalToPay,
                  extraordinaryAmount: d.extraordinaryAmount ?? 0,
                  reserveAmount: d.reserveAmount ?? 0,
                  totalToPay: d.totalToPay,
                  creditApplied: d.creditApplied ?? 0,
                  restoreDebtByDefault: false,
                  debtAmountToRestore: d.totalToPay
              };
          })
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `backup_liquidacion_${(record.month || 'periodo').replace(/\s+/g, '_')}.json`;
      a.click();
      URL.revokeObjectURL(url);
  };

  // --- IMPORTAR / RESTAURAR LIQUIDACIÓN DESDE JSON ---
  const handleSelectRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
          try {
              const parsed = JSON.parse(String(ev.target?.result || '')) as SettlementBackupPayload;
              if (!parsed.month || !Array.isArray(parsed.units) || !Array.isArray(parsed.expenses)) {
                  alert('El archivo JSON no tiene el formato válido de liquidación.');
                  return;
              }
              const items: ParsedRestoreItem[] = parsed.units.map(uItem => {
                  const matched = units.find(
                      u => u.unitNumber.trim().toLowerCase() === uItem.unitNumber.trim().toLowerCase()
                  );
                  const debtAmt = uItem.debtAmountToRestore !== undefined ? Number(uItem.debtAmountToRestore) : Number(uItem.totalToPay);
                  return {
                      unitNumber: uItem.unitNumber,
                      matchedUnit: matched,
                      proratePercentage: uItem.proratePercentage ?? Number(matched?.proratePercentage || 0),
                      ordinaryAmount: Number(uItem.ordinaryAmount || 0),
                      extraordinaryAmount: Number(uItem.extraordinaryAmount || 0),
                      reserveAmount: Number(uItem.reserveAmount || 0),
                      totalToPay: Number(uItem.totalToPay || 0),
                      creditApplied: Number(uItem.creditApplied || 0),
                      debtAmountToRestore: debtAmt,
                      restoreDebt: Boolean(matched) && (uItem.restoreDebtByDefault ?? debtAmt > 0) && debtAmt > 0,
                      note: uItem.note
                  };
              });
              setRestorePayload(parsed);
              setRestoreItems(items);
          } catch (err) {
              console.error(err);
              alert('No se pudo leer el archivo JSON. Verificá que sea un backup válido.');
          } finally {
              e.target.value = '';
          }
      };
      reader.readAsText(file);
  };

  const toggleRestoreUnitDebt = (idx: number) => {
      setRestoreItems(prev => prev.map((it, i) => i === idx ? { ...it, restoreDebt: !it.restoreDebt } : it));
  };

  const restorePeriodExists = useMemo(() => {
      if (!restorePayload) return false;
      const targetNorm = normalizePeriod(restorePayload.month);
      return history.some(h => normalizePeriod(h.month) === targetNorm);
  }, [restorePayload, history]);

  const handleConfirmRestore = async () => {
      if (!restorePayload) return;
      if (restorePeriodExists) {
          alert(`Ya existe una liquidación para "${restorePayload.month.toUpperCase()}". Renombrá primero la liquidación existente (por ejemplo, pasá la del 30/11 a Diciembre de 2026) antes de restaurar ${restorePayload.month}.`);
          return;
      }

      const unitByNumber = new Map(units.map(u => [u.unitNumber.trim().toLowerCase(), u]));
      const snapshotExpenses: Expense[] = restorePayload.expenses.map((exp, idx) => {
          const affectedIds = exp.affectedUnitNumbers && exp.affectedUnitNumbers.length > 0
              ? exp.affectedUnitNumbers
                  .map(num => unitByNumber.get(num.trim().toLowerCase())?.id)
                  .filter(Boolean) as string[]
              : undefined;
          const cleanExp: Expense = {
              id: `restored_exp_${idx}_${Date.now()}`,
              description: exp.description,
              amount: Number(exp.amount),
              date: exp.date,
              distributionType: exp.distributionType,
              category: exp.category,
              itemCategory: exp.itemCategory
          };
          if (affectedIds && affectedIds.length > 0) {
              cleanExp.affectedUnitIds = affectedIds;
          }
          return cleanExp;
      });

      const unitDetails = restoreItems
          .filter(it => it.matchedUnit)
          .map(it => ({
              unitId: it.matchedUnit!.id,
              totalToPay: it.totalToPay,
              proratePercentage: it.proratePercentage,
              ordinaryAmount: it.ordinaryAmount,
              extraordinaryAmount: it.extraordinaryAmount,
              reserveAmount: it.reserveAmount,
              creditApplied: it.creditApplied
          }));

      const recordToSave: Omit<SettlementRecord, 'id'> = {
          month: restorePayload.month.trim().toLowerCase(),
          dateClosed: restorePayload.dateClosed,
          totalExpenses: Number(restorePayload.totalExpenses),
          totalCollected: Number(restorePayload.totalCollected || 0),
          reserveBalanceStart: Number(restorePayload.reserveBalanceStart || 0),
          reserveContribution: Number(restorePayload.reserveContribution || 0),
          reserveExpense: Number(restorePayload.reserveExpense || 0),
          reserveBalanceAtClose: Number(restorePayload.reserveBalanceAtClose || 0),
          firstExpirationDate: restorePayload.firstExpirationDate || '',
          secondExpirationDate: restorePayload.secondExpirationDate || '',
          couponMessage: restorePayload.couponMessage || '',
          snapshotExpenses,
          unitDetails
      };

      const debtsToRestore: { unitId: string; debt: DebtItem }[] = restoreItems
          .filter(it => it.matchedUnit && it.restoreDebt && it.debtAmountToRestore > 0)
          .map((it, idx) => ({
              unitId: it.matchedUnit!.id,
              debt: {
                  id: `debt_${restorePayload.month.replace(/[^a-zA-Z0-9]/g, '_')}_rest_${idx}_${Date.now()}`,
                  period: restorePayload.month.trim().toLowerCase(),
                  baseAmount: Number(it.debtAmountToRestore.toFixed(2)),
                  ordinaryAmount: Number(it.ordinaryAmount.toFixed(2)),
                  extraordinaryAmount: Number(it.extraordinaryAmount.toFixed(2)),
                  reserveAmount: Number(it.reserveAmount.toFixed(2)),
                  interestRate: 0,
                  interestAmount: 0,
                  total: Number(it.debtAmountToRestore.toFixed(2)),
                  createdAt: restorePayload.dateClosed,
                  interestLogs: []
              }
          }));

      setIsRestoring(true);
      try {
          await restoreSettlementFromBackup(consortium.id, recordToSave, debtsToRestore, units);
          if (onRefreshData) await onRefreshData();
          setRestorePayload(null);
          setRestoreItems([]);
          alert(`✅ Liquidación "${restorePayload.month.toUpperCase()}" restaurada con éxito.\n\nSe guardó en el Archivo Histórico y se restauró la deuda impaga en ${debtsToRestore.length} unidad(es).`);
      } catch (err: any) {
          alert(err?.message || 'Error al restaurar la liquidación.');
      } finally {
          setIsRestoring(false);
      }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                <FolderArchive className="w-6 h-6 text-indigo-600"/> Archivo Histórico
            </h2>
            <p className="text-slate-500 text-sm">Liquidaciones cerradas, cupones, renombrado de períodos y restauración de backups.</p>
          </div>

          <div>
              <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleSelectRestoreFile}
                  className="hidden"
              />
              <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-2 px-4 py-2 bg-white border border-indigo-200 text-indigo-700 rounded-xl text-sm font-bold hover:bg-indigo-50 transition-colors shadow-sm"
              >
                  <Upload className="w-4 h-4" /> Restaurar Liquidación (JSON)
              </button>
          </div>
      </div>

      {history.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-[420px] text-slate-400 bg-white rounded-xl shadow-sm border border-slate-200">
            <FolderArchive className="w-16 h-16 mb-4 opacity-20" />
            <h3 className="text-lg font-bold text-slate-700">No hay historial</h3>
            <p>Aún no se han cerrado liquidaciones en este consorcio.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {years.map(year => (
            <div key={year} className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
              
              {/* CABECERA DEL AÑO */}
              <button 
                  onClick={() => toggleExpandYear(year)}
                  className="w-full flex justify-between items-center p-5 bg-slate-50 hover:bg-slate-100 transition-colors border-b border-slate-200"
              >
                  <div className="flex items-center gap-3">
                      {expandedYears.includes(year) ? <ChevronDown className="w-5 h-5 text-indigo-600" /> : <ChevronRight className="w-5 h-5 text-slate-400" />}
                      <h3 className="text-xl font-black text-slate-800">Año {year}</h3>
                      <span className="bg-indigo-100 text-indigo-700 text-xs font-bold px-2 py-1 rounded-lg border border-indigo-200">
                          {groupedByYear[year].length} liquidaciones
                      </span>
                  </div>
              </button>

              {/* LISTA DE LIQUIDACIONES DE ESE AÑO */}
              {expandedYears.includes(year) && (
                  <div className="divide-y divide-slate-100">
                      {groupedByYear[year].map(record => (
                          <div key={record.id} className="flex flex-col">
                              
                              {/* FILA DE LA LIQUIDACIÓN */}
                              <div 
                                  className={`p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 cursor-pointer transition-colors ${expandedId === record.id ? 'bg-indigo-50/30' : 'hover:bg-slate-50'}`}
                                  onClick={() => toggleExpandRecord(record.id)}
                              >
                                  <div className="flex items-center gap-4">
                                      <div className={`p-2 rounded-xl transition-colors ${expandedId === record.id ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-100 text-slate-400'}`}>
                                          <Calendar className="w-5 h-5" />
                                      </div>
                                      <div>
                                          <h4 className="font-bold text-slate-800 text-lg uppercase tracking-wide">{record.month}</h4>
                                          <p className="text-xs text-slate-500 font-medium">Cierre oficial: {formatLocalDate(record.dateClosed)}</p>
                                      </div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 sm:gap-3 justify-end">
                                      <div className="text-right mr-2">
                                          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Monto Distribuido</p>
                                          <p className="font-black text-slate-700">${record.totalExpenses.toLocaleString('es-AR', {minimumFractionDigits: 2})}</p>
                                      </div>
                                      <button
                                          onClick={(e) => openRenameModal(e, record)}
                                          className="flex items-center gap-1.5 px-3 py-2 bg-amber-50 text-amber-700 border border-amber-200 rounded-lg text-xs font-bold hover:bg-amber-100 transition-colors"
                                          title="Cambiar nombre del período en historial y deudas"
                                      >
                                          <Edit2 className="w-3.5 h-3.5" /> Renombrar
                                      </button>
                                      <button
                                          onClick={(e) => handleExportBackupJSON(e, record)}
                                          className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 text-slate-600 border border-slate-200 rounded-lg text-xs font-bold hover:bg-slate-200 transition-colors"
                                          title="Descargar copia de seguridad JSON"
                                      >
                                          JSON
                                      </button>
                                      <button 
                                          onClick={(e) => handleDownloadAllCoupons(e, record)}
                                          className="flex items-center gap-2 px-3.5 py-2 bg-indigo-600 text-white rounded-lg text-xs sm:text-sm font-bold hover:bg-indigo-700 transition-colors shadow-sm"
                                          title="Descargar Paquete Completo"
                                      >
                                          <Download className="w-4 h-4" /> Paquete
                                      </button>
                                      <button 
                                          onClick={(e) => handleDownloadGeneral(e, record)}
                                          className="flex items-center gap-2 px-3.5 py-2 bg-white text-indigo-600 border border-indigo-200 rounded-lg text-xs sm:text-sm font-bold hover:bg-indigo-50 transition-colors shadow-sm"
                                          title="Descargar Expensa General"
                                      >
                                          <FileText className="w-4 h-4" /> General
                                      </button>
                                  </div>
                              </div>

                              {/* DESPLEGABLE CON CUPONES INDIVIDUALES */}
                              {expandedId === record.id && (
                                  <div className="bg-slate-50 p-6 border-t border-slate-100">
                                      <h5 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-4 flex items-center gap-2">
                                          <User className="w-4 h-4 text-indigo-400"/> Cupones Individuales de {record.month}
                                      </h5>
                                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                                          {record.unitDetails?.map(detail => {
                                              const unit = units.find(u => u.id === detail.unitId);
                                              return (
                                                  <div key={detail.unitId} className="flex justify-between items-center p-3 bg-white border border-slate-200 rounded-xl shadow-sm hover:border-indigo-300 transition-all group">
                                                      <div className="truncate pr-2">
                                                          <p className="font-bold text-slate-800 text-sm truncate">{unit?.unitNumber} - {unit?.ownerName}</p>
                                                          <p className="text-xs text-slate-500 font-medium mt-0.5">
                                                              Total Cuota: <span className="font-bold text-emerald-600">${detail.totalToPay.toLocaleString('es-AR', {minimumFractionDigits: 2})}</span>
                                                          </p>
                                                      </div>
                                                      <button 
                                                          onClick={(e) => handleDownloadCoupon(e, record, detail.unitId)}
                                                          className="p-2.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors flex-shrink-0"
                                                          title="Descargar Cupón de Pago"
                                                      >
                                                          <Download className="w-5 h-5" />
                                                      </button>
                                                  </div>
                                              );
                                          })}
                                      </div>
                                  </div>
                              )}
                          </div>
                      ))}
                  </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* MODAL: RENOMBRAR PERÍODO */}
      {renamingRecord && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
                  <div className="p-5 bg-slate-50 border-b border-slate-200 flex justify-between items-center">
                      <div>
                          <h3 className="font-black text-lg text-slate-800">Renombrar Período</h3>
                          <p className="text-xs text-slate-500">
                              Actual: <strong className="uppercase">{renamingRecord.month}</strong> (Cierre {formatLocalDate(renamingRecord.dateClosed)})
                          </p>
                      </div>
                      <button onClick={() => setRenamingRecord(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg">
                          <X className="w-5 h-5" />
                      </button>
                  </div>

                  <div className="p-6 space-y-4">
                      <p className="text-sm text-slate-600">
                          Elegí el período correcto. El cambio se aplicará automáticamente tanto en el <strong>Archivo Histórico</strong> como en la deuda correspondiente de cada unidad.
                      </p>

                      <div className="grid grid-cols-2 gap-3">
                          <div>
                              <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Nuevo Mes</label>
                              <select
                                  value={renameMonthIdx}
                                  onChange={e => setRenameMonthIdx(Number(e.target.value))}
                                  className="w-full p-2.5 border border-slate-300 rounded-xl font-bold text-slate-800 bg-white outline-none focus:ring-2 focus:ring-indigo-500"
                              >
                                  {MONTH_NAMES.map((m, idx) => (
                                      <option key={m} value={idx}>{m.charAt(0).toUpperCase() + m.slice(1)}</option>
                                  ))}
                              </select>
                          </div>
                          <div>
                              <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Año</label>
                              <select
                                  value={renameYear}
                                  onChange={e => setRenameYear(Number(e.target.value))}
                                  className="w-full p-2.5 border border-slate-300 rounded-xl font-bold text-slate-800 bg-white outline-none focus:ring-2 focus:ring-indigo-500"
                              >
                                  {[2025, 2026, 2027, 2028].map(y => <option key={y} value={y}>{y}</option>)}
                              </select>
                          </div>
                      </div>

                      <div className="flex gap-3 pt-3 border-t border-slate-100">
                          <button
                              type="button"
                              onClick={() => setRenamingRecord(null)}
                              disabled={isRenaming}
                              className="flex-1 py-2.5 text-slate-600 font-bold hover:bg-slate-100 rounded-xl transition-colors"
                          >
                              Cancelar
                          </button>
                          <button
                              type="button"
                              onClick={handleConfirmRename}
                              disabled={isRenaming}
                              className="flex-1 py-2.5 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2"
                          >
                              {isRenaming ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Guardar Cambio'}
                          </button>
                      </div>
                  </div>
              </div>
          </div>
      )}

      {/* MODAL: RESTAURAR LIQUIDACIÓN DESDE JSON */}
      {restorePayload && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
              <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden my-6 flex flex-col max-h-[90vh]">
                  <div className="p-5 bg-slate-900 text-white flex justify-between items-center">
                      <div>
                          <h3 className="font-black text-lg uppercase">Restaurar Liquidación: {restorePayload.month}</h3>
                          <p className="text-xs text-slate-300">
                              Cierre original: {formatLocalDate(restorePayload.dateClosed)} • {restorePayload.expenses.length} gastos • Total: {formatCurrency(restorePayload.totalExpenses)}
                          </p>
                      </div>
                      <button onClick={() => { setRestorePayload(null); setRestoreItems([]); }} className="p-1.5 text-slate-400 hover:text-white rounded-lg">
                          <X className="w-5 h-5" />
                      </button>
                  </div>

                  <div className="p-6 overflow-y-auto space-y-4">
                      {restorePeriodExists && (
                          <div className="p-4 bg-red-50 border-2 border-red-300 rounded-xl flex items-start gap-3 text-sm text-red-800">
                              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                              <div>
                                  <p className="font-black text-red-900">Primero renombrá la liquidación existente de "{restorePayload.month.toUpperCase()}"</p>
                                  <p className="text-xs text-red-700 mt-0.5">
                                      Actualmente existe una liquidación llamada "{restorePayload.month.toUpperCase()}" en tu Archivo Histórico. Cerrá esta ventana, tocá <strong>Renombrar</strong> para pasar la del 30/11 a <strong>Diciembre de 2026</strong>, y luego volvé a subir este archivo.
                                  </p>
                              </div>
                          </div>
                      )}

                      <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 text-xs text-indigo-900">
                          <p className="font-bold mb-1">Revisá qué unidades deben quedar con deuda pendiente de {restorePayload.month.toUpperCase()}:</p>
                          <p className="text-indigo-700">
                              Marcá únicamente las unidades que <strong>todavía NO pagaron</strong> ese período (las desmarcadas igualmente quedan guardadas en el Archivo Histórico, pero sin cargarles deuda).
                          </p>
                      </div>

                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                          <table className="w-full text-xs sm:text-sm">
                              <thead className="bg-slate-100 text-slate-600 uppercase text-[11px]">
                                  <tr>
                                      <th className="px-3 py-2.5 text-center">Cargar Deuda</th>
                                      <th className="px-3 py-2.5 text-left">Unidad</th>
                                      <th className="px-3 py-2.5 text-right">Cuota Período</th>
                                      <th className="px-3 py-2.5 text-right">Deuda a Restaurar</th>
                                      <th className="px-3 py-2.5 text-left">Referencia</th>
                                  </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                  {restoreItems.map((it, idx) => (
                                      <tr
                                          key={it.unitNumber}
                                          onClick={() => it.matchedUnit && toggleRestoreUnitDebt(idx)}
                                          className={`transition-colors ${it.matchedUnit ? 'cursor-pointer hover:bg-slate-50' : 'bg-rose-50/50 opacity-70'}`}
                                      >
                                          <td className="px-3 py-2.5 text-center">
                                              {it.matchedUnit ? (
                                                  it.restoreDebt ? (
                                                      <CheckSquare className="w-4 h-4 text-indigo-600 mx-auto" />
                                                  ) : (
                                                      <Square className="w-4 h-4 text-slate-300 mx-auto" />
                                                  )
                                              ) : (
                                                  <span className="text-[10px] font-bold text-rose-600">No hallada</span>
                                              )}
                                          </td>
                                          <td className="px-3 py-2.5 font-bold text-slate-800">
                                              {it.unitNumber}
                                              {it.matchedUnit && <span className="text-[11px] font-normal text-slate-400 block">{it.matchedUnit.ownerName}</span>}
                                          </td>
                                          <td className="px-3 py-2.5 text-right text-slate-600 font-medium">{formatCurrency(it.totalToPay)}</td>
                                          <td className={`px-3 py-2.5 text-right font-bold ${it.restoreDebt ? 'text-red-600' : 'text-emerald-600'}`}>
                                              {it.restoreDebt ? formatCurrency(it.debtAmountToRestore) : '$ 0,00 (Saldada)'}
                                          </td>
                                          <td className="px-3 py-2.5 text-xs text-slate-500">{it.note || '-'}</td>
                                      </tr>
                                  ))}
                              </tbody>
                          </table>
                      </div>
                  </div>

                  <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center gap-3">
                      <div className="text-xs text-slate-600 flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span>
                              Se restaurará el historial y deuda en <strong>{restoreItems.filter(i => i.matchedUnit && i.restoreDebt).length}</strong> unidades.
                          </span>
                      </div>
                      <div className="flex gap-2">
                          <button
                              type="button"
                              onClick={() => { setRestorePayload(null); setRestoreItems([]); }}
                              disabled={isRestoring}
                              className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-200 rounded-xl text-sm transition-colors"
                          >
                              Cancelar
                          </button>
                          <button
                              type="button"
                              onClick={handleConfirmRestore}
                              disabled={isRestoring || restorePeriodExists}
                              className="px-5 py-2 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-sm flex items-center gap-2 shadow-sm"
                          >
                              {isRestoring ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Confirmar Restauración'}
                          </button>
                      </div>
                  </div>
              </div>
          </div>
      )}
    </div>
  );
};

export default HistoryView;
