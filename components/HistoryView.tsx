import { formatLocalDate } from '../utils/dateUtils';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { SettlementRecord, Unit, ConsortiumSettings, Consortium } from '../types';
import { ChevronDown, ChevronRight, Calendar, Download, User, FolderArchive, FileText, Printer, X, Loader2, CheckCircle2 } from 'lucide-react';
import {
  generateSettlementPDF,
  generateIndividualCouponPDF,
  generateStandaloneDebtAnnexPDF,
  isCurrentPeriodDebt,
  CouponDebtPrintSelection
} from '../services/pdfService';
import CouponDebtSelector, {
  DebtorUnitPrintItem,
  UnitDebtSelectionMap,
  buildInitialDebtSelections
} from './CouponDebtSelector';

interface HistoryViewProps {
  history: SettlementRecord[];
  consortium: Consortium; 
  units: Unit[];
  settings: ConsortiumSettings; 
}

const HistoryView: React.FC<HistoryViewProps> = ({ history, consortium, units, settings }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  
  // Por defecto, dejamos abierto el año en el que estamos actualmente
  const [expandedYears, setExpandedYears] = useState<string[]>([new Date().getFullYear().toString()]);

  // Modal de impresión selectiva de paquete (elegir a quién imprimir Hoja 2 de deuda y qué períodos)
  const [packageRecord, setPackageRecord] = useState<SettlementRecord | null>(null);
  const [packageSelections, setPackageSelections] = useState<UnitDebtSelectionMap>({});
  const [includeGeneralPdf, setIncludeGeneralPdf] = useState<boolean>(true);
  const [packageProgress, setPackageProgress] = useState<{ active: boolean; completed: number; total: number; currentUnit?: string }>({
      active: false,
      completed: 0,
      total: 0
  });

  const isMountedRef = useRef(true);
  useEffect(() => {
      isMountedRef.current = true;
      return () => { isMountedRef.current = false; };
  }, []);

  // --- MOTOR DE ORDENAMIENTO Y AGRUPACIÓN POR AÑO ---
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

  const packageDebtorItems: DebtorUnitPrintItem[] = useMemo(() => {
      if (!packageRecord) return [];
      const items: DebtorUnitPrintItem[] = [];
      (packageRecord.unitDetails || []).forEach(detail => {
          const unit = units.find(u => u.id === detail.unitId);
          if (!unit) return;
          const priorDebts = (unit.debts || []).filter(d => !isCurrentPeriodDebt(d.period, packageRecord.month));
          const initialBal = Number(unit.initialBalance || 0) > 0 ? Number(Number(unit.initialBalance).toFixed(2)) : 0;
          const priorSum = priorDebts.reduce((acc, d) => Number((acc + (d.total || 0)).toFixed(2)), 0);
          const priorDebtTotal = Number((priorSum + initialBal).toFixed(2));
          if (priorDebtTotal > 0) {
              items.push({
                  unitId: unit.id,
                  unitNumber: unit.unitNumber,
                  owner: unit.ownerName,
                  monthQuota: detail.totalToPay,
                  priorDebts,
                  initialBalance: initialBal,
                  priorDebtTotal
              });
          }
      });
      return items.sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true }));
  }, [packageRecord, units]);

  const handleOpenPackageModal = (e: React.MouseEvent, record: SettlementRecord) => {
      e.stopPropagation();
      const items: DebtorUnitPrintItem[] = [];
      (record.unitDetails || []).forEach(detail => {
          const unit = units.find(u => u.id === detail.unitId);
          if (!unit) return;
          const priorDebts = (unit.debts || []).filter(d => !isCurrentPeriodDebt(d.period, record.month));
          const initialBal = Number(unit.initialBalance || 0) > 0 ? Number(Number(unit.initialBalance).toFixed(2)) : 0;
          const priorSum = priorDebts.reduce((acc, d) => Number((acc + (d.total || 0)).toFixed(2)), 0);
          const priorDebtTotal = Number((priorSum + initialBal).toFixed(2));
          if (priorDebtTotal > 0) {
              items.push({
                  unitId: unit.id,
                  unitNumber: unit.unitNumber,
                  owner: unit.ownerName,
                  monthQuota: detail.totalToPay,
                  priorDebts,
                  initialBalance: initialBal,
                  priorDebtTotal
              });
          }
      });
      setPackageRecord(record);
      setPackageSelections(buildInitialDebtSelections(items, true));
      setIncludeGeneralPdf(true);
      setPackageProgress({ active: false, completed: 0, total: 0 });
  };

  const handleConfirmPackageDownload = async () => {
      if (!packageRecord) return;
      const detailsToPrint = (packageRecord.unitDetails || []).filter(d => {
          const u = units.find(unit => unit.id === d.unitId);
          if (!u) return false;
          const sel = packageSelections[d.unitId];
          return d.totalToPay > 0 || Boolean(sel?.includeDebt);
      });

      const totalSteps = detailsToPrint.length + (includeGeneralPdf ? 1 : 0);
      if (isMountedRef.current) {
          setPackageProgress({ active: true, completed: 0, total: totalSteps, currentUnit: includeGeneralPdf ? 'Expensa Global' : '' });
      }

      let done = 0;
      if (includeGeneralPdf) {
          generateSettlementPDF(packageRecord, consortium, units);
          done++;
          if (isMountedRef.current) {
              setPackageProgress({ active: true, completed: done, total: totalSteps, currentUnit: 'Expensa Global' });
          }
          if (detailsToPrint.length > 0) {
              await new Promise(resolve => setTimeout(resolve, 450));
          }
      }

      for (let i = 0; i < detailsToPrint.length; i++) {
          const detail = detailsToPrint[i];
          const unit = units.find(u => u.id === detail.unitId);
          if (unit) {
              if (isMountedRef.current) {
                  setPackageProgress({ active: true, completed: done, total: totalSteps, currentUnit: `UF ${unit.unitNumber}` });
              }
              const debtOpt: CouponDebtPrintSelection = packageSelections[detail.unitId] || { includeDebt: false };
              generateIndividualCouponPDF(packageRecord, unit, consortium, settings, units, debtOpt);
              done++;
              if (isMountedRef.current) {
                  setPackageProgress({ active: true, completed: done, total: totalSteps, currentUnit: `UF ${unit.unitNumber}` });
              }
              if (i < detailsToPrint.length - 1) {
                  await new Promise(resolve => setTimeout(resolve, 450));
              }
          }
      }

      if (isMountedRef.current) {
          setPackageProgress(prev => ({ ...prev, active: false }));
      }
  };

  if (history.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[500px] text-slate-400 bg-white rounded-xl shadow-sm border border-slate-200">
          <FolderArchive className="w-16 h-16 mb-4 opacity-20" />
          <h3 className="text-lg font-bold text-slate-700">No hay historial</h3>
          <p>Aún no se han cerrado liquidaciones en este consorcio.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex justify-between items-end">
          <div>
            <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                <FolderArchive className="w-6 h-6 text-indigo-600"/> Archivo Histórico
            </h2>
            <p className="text-slate-500 text-sm">Liquidaciones cerradas y cupones ordenados por año.</p>
          </div>
      </div>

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
                                className={`p-4 flex items-center justify-between cursor-pointer transition-colors ${expandedId === record.id ? 'bg-indigo-50/30' : 'hover:bg-slate-50'}`}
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
                                <div className="flex items-center gap-6">
                                    <div className="text-right hidden sm:block">
                                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Monto Distribuido</p>
                                        <p className="font-black text-slate-700">${record.totalExpenses.toLocaleString('es-AR', {minimumFractionDigits: 2})}</p>
                                    </div>
                                    <button 
                                        onClick={(e) => handleOpenPackageModal(e, record)}
                                        className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-bold hover:bg-indigo-700 transition-colors shadow-sm"
                                        title="Configurar deudas y descargar paquete de cupones"
                                    >
                                        <Download className="w-4 h-4" /> Paquete
                                    </button>
                                    <button 
                                        onClick={(e) => handleDownloadGeneral(e, record)}
                                        className="flex items-center gap-2 px-4 py-2 bg-white text-indigo-600 border border-indigo-200 rounded-lg text-sm font-bold hover:bg-indigo-50 transition-colors shadow-sm"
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

      {/* MODAL DE IMPRESIÓN DE PAQUETE CON SELECCIÓN DE DEUDAS */}
      {packageRecord && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-2xl border border-slate-200 flex flex-col max-h-[92vh]">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="p-3 bg-indigo-100 text-indigo-700 rounded-xl">
                  <Printer className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-xl font-black text-slate-800">
                    Imprimir Paquete — {packageRecord.month.toUpperCase()}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cada liquidación se genera en 1 hoja. Elegí a quiénes adjuntar el Anexo de Deuda en Hoja 2 separada (y qué períodos incluir).
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={packageProgress.active}
                onClick={() => setPackageRecord(null)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="my-4 overflow-y-auto flex-1 pr-1 space-y-4">
              {packageProgress.total > 0 && (
                <div className={`p-3.5 rounded-xl border ${packageProgress.active ? 'bg-indigo-50 border-indigo-200' : 'bg-emerald-50 border-emerald-200'}`}>
                  <div className="flex items-center gap-2.5 text-xs font-bold">
                    {packageProgress.active ? (
                      <>
                        <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
                        <span className="text-indigo-900">
                          Descargando archivos ({packageProgress.completed} de {packageProgress.total}) — {packageProgress.currentUnit}
                        </span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span className="text-emerald-900">
                          ¡Descarga finalizada! ({packageProgress.completed} archivos PDF generados)
                        </span>
                      </>
                    )}
                  </div>
                  <div className="w-full h-2 bg-white/80 rounded-full overflow-hidden mt-2 border border-slate-200/70">
                    <div
                      className={`h-full transition-all duration-300 ${packageProgress.active ? 'bg-indigo-600' : 'bg-emerald-500'}`}
                      style={{ width: `${Math.round((packageProgress.completed / packageProgress.total) * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer text-xs">
                <input
                  type="checkbox"
                  checked={includeGeneralPdf}
                  onChange={e => setIncludeGeneralPdf(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="font-bold text-slate-700">
                  Incluir Liquidación General del Consorcio (PDF Global)
                </span>
              </label>

              <CouponDebtSelector
                debtorUnits={packageDebtorItems}
                totalUnitsCount={packageRecord.unitDetails?.length || units.length}
                selections={packageSelections}
                onChangeSelections={setPackageSelections}
                showUnitDownloadActions={true}
                onDownloadUnitCoupon={(unitId, sel) => {
                  const u = units.find(unit => unit.id === unitId);
                  if (u) {
                    generateIndividualCouponPDF(packageRecord, u, consortium, settings, units, sel);
                  }
                }}
                onDownloadUnitAnnexOnly={(unitId, sel) => {
                  const u = units.find(unit => unit.id === unitId);
                  if (u) {
                    generateStandaloneDebtAnnexPDF(packageRecord, u, consortium, settings, sel);
                  }
                }}
              />
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={packageProgress.active}
                onClick={() => setPackageRecord(null)}
                className="px-5 py-2.5 text-slate-600 font-bold hover:bg-slate-100 rounded-xl transition-colors text-xs disabled:opacity-50"
              >
                Cerrar
              </button>
              <button
                type="button"
                disabled={packageProgress.active}
                onClick={handleConfirmPackageDownload}
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center gap-2 text-xs disabled:opacity-50"
              >
                {packageProgress.active ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Descargando paquete...
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Descargar Paquete ({(packageRecord.unitDetails?.length || 0) + (includeGeneralPdf ? 1 : 0)} PDFs)
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default HistoryView;
