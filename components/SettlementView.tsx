import React, { useMemo, useState, useRef, useEffect } from 'react';
import { Unit, Expense, ExpenseDistributionType, SettlementRecord, ConsortiumSettings, ViewState, Consortium, Payment, DebtItem } from '../types';
import { Archive, FileText, Calculator, Calendar, User, Download, CheckSquare, AlertTriangle, CheckCircle2, X, Loader2, Printer, Users } from 'lucide-react';
import { generateSettlementPDF, generateIndividualCouponPDF, normalizePeriod, isCurrentPeriodDebt } from '../services/pdfService';

const MONTH_NAMES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount || 0);
};

const convertImgToBase64 = async (url: string): Promise<string | null> => {
  if (!url) return null;
  try {
    const data = await fetch(url);
    const blob = await data.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.readAsDataURL(blob);
      reader.onloadend = () => {
        const base64data = reader.result;
        resolve(base64data as string);
      };
    });
  } catch (e) {
    return null;
  }
};

interface SettlementViewProps {
  units: Unit[];
  expenses: Expense[];
  settings: ConsortiumSettings;
  setExpenses: React.Dispatch<React.SetStateAction<Expense[]>>;
  consortiumId: string;
  consortiumName: string;
  payments: Payment[];
  history: SettlementRecord[];
  onUpdateBankSettings: (settings: Partial<ConsortiumSettings>) => void;
  onCloseMonth: (record: SettlementRecord) => Promise<void>;
  onChangeView: (view: ViewState) => void;
}

const SettlementView: React.FC<SettlementViewProps> = ({ 
  units, expenses, settings, setExpenses, consortiumId, consortiumName, 
  payments, history, onUpdateBankSettings, onCloseMonth, onChangeView 
}) => {
  const [couponMessage, setCouponMessage] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [testUnitId, setTestUnitId] = useState<string>(''); // Para elegir la UF de prueba
  const [showOnlyDebtors, setShowOnlyDebtors] = useState(false);

  // Modal de confirmación de cierre y resumen post-liquidación (con deudores y progreso de cupones)
  const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
  const [closeStage, setCloseStage] = useState<'CONFIRM' | 'CLOSING' | 'DONE'>('CONFIRM');
  const [downloadProgress, setDownloadProgress] = useState<{ completed: number; total: number; currentUnit?: string }>({ completed: 0, total: 0 });
  const [closedSnapshot, setClosedSnapshot] = useState<{
    periodLabel: string;
    totalMonthToEmit: number;
    totalPriorDebt: number;
    totalUnitsCount: number;
    debtorUnits: Array<{
      unitId: string;
      unitNumber: string;
      owner: string;
      total: number;
      priorDebtTotal: number;
      priorDebtCount: number;
      priorDebts: DebtItem[];
      initialBalance: number;
      totalWithDebt: number;
    }>;
    unitsToPrint: Array<{
      unitId: string;
      unitNumber: string;
      owner: string;
    }>;
    rawUnits: Unit[];
    record: SettlementRecord;
    consortiumData: Consortium;
  } | null>(null);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  
  const today = new Date();
  const initialPeriod = useMemo(() => {
      let m = today.getMonth();
      let y = today.getFullYear();
      const currentLabel = `${MONTH_NAMES[m]} de ${y}`;
      const alreadyClosedCurrent = history.some(h => normalizePeriod(h.month) === normalizePeriod(currentLabel));
      // Si el mes actual ya está cerrado en el historial, sugerir automáticamente el mes siguiente
      if (alreadyClosedCurrent) {
          m += 1;
          if (m > 11) { m = 0; y += 1; }
      }
      return { monthIndex: m, year: y };
  }, []);

  const [selectedMonthIndex, setSelectedMonthIndex] = useState<number>(initialPeriod.monthIndex);
  const [selectedYear, setSelectedYear] = useState<number>(initialPeriod.year);

  const selectedPeriodLabel = `${MONTH_NAMES[selectedMonthIndex]} de ${selectedYear}`;
  const existingSettlementForPeriod = useMemo(() => {
      const targetNorm = normalizePeriod(selectedPeriodLabel);
      return history.find(h => normalizePeriod(h.month) === targetNorm) || null;
  }, [history, selectedPeriodLabel]);

  const nextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 10);
  const nextMonthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 20);
  const [firstDate, setFirstDate] = useState(nextMonth.toISOString().split('T')[0]);
  const [secondDate, setSecondDate] = useState(nextMonthEnd.toISOString().split('T')[0]);

  // CÁLCULO INTELIGENTE UNIDAD POR UNIDAD (INCLUYENDO DEUDA ACUMULADA PREVIA)
  const { totalOrdinary, totalExtraordinary, totalReserveSpent, reserveContribution, totalCreditApplied, occupiedCount, freeCount, reserveBalanceStart, newReserveBalance, unitDebts, debtorUnits, totalPriorDebt } = useMemo(() => {
      let tOrd = 0;
      let tExt = 0;
      let tRes = 0;

      // Filtramos unidades unicas por las dudas
      const uniqueUnitsMap = new Map();
      units.forEach(u => uniqueUnitsMap.set(u.id, u));
      const uniqueUnits = Array.from(uniqueUnitsMap.values()) as Unit[];

      // Inicializamos mapas de deudas separadas (ordinarias y extraordinarias)
      const ordDebtsMap = new Map<string, number>();
      const extDebtsMap = new Map<string, number>();
      uniqueUnits.forEach(u => {
          ordDebtsMap.set(u.id, 0);
          extDebtsMap.set(u.id, 0);
      });

      // Calculamos gasto por gasto
      expenses.forEach(exp => {
          if (exp.distributionType === ExpenseDistributionType.FROM_RESERVE) {
              tRes += exp.amount;
              return; // Lo paga la reserva, no se divide entre UF
          }

          if (exp.category === 'Ordinary') tOrd += exp.amount;
          else if (exp.category === 'Extraordinary') tExt += exp.amount;

          // ¿A quién afecta este gasto?
          let affectedUnits = uniqueUnits;
          if (exp.affectedUnitIds && exp.affectedUnitIds.length > 0) {
              affectedUnits = uniqueUnits.filter(u => exp.affectedUnitIds!.includes(u.id));
          }

          if (affectedUnits.length === 0) return;

          const targetMap = exp.category === 'Ordinary' ? ordDebtsMap : extDebtsMap;

          // Distribuimos el monto
          if (exp.distributionType === ExpenseDistributionType.EQUAL_PARTS) {
              const share = Number((exp.amount / affectedUnits.length).toFixed(2));
              affectedUnits.forEach(u => targetMap.set(u.id, Number(((targetMap.get(u.id) || 0) + share).toFixed(2))));
          } else {
              // PRORATEO: Sumamos los coeficientes de los afectados para hacer la regla de 3
              const totalProrate = affectedUnits.reduce((sum, u) => sum + (Number(u.proratePercentage) || 0), 0) || 100;
              affectedUnits.forEach(u => {
                  const share = Number((exp.amount * ((Number(u.proratePercentage) || 0) / totalProrate)).toFixed(2));
                  targetMap.set(u.id, Number(((targetMap.get(u.id) || 0) + share).toFixed(2)));
              });
          }
      });

      // Cálculo de Reserva: ÚNICAMENTE los locales/unidades ocupados aportan el % sobre sus expensas ordinarias.
      // Cuando un local está libre/desocupado, no aporta al Fondo de Reserva ($0).
      let totalActualReserveContribution = 0;
      let totalCreditsUsed = 0;
      let occCount = 0;
      let frCount = 0;

      const detailedUnits = uniqueUnits.map(u => {
           const unitOrd = Number((ordDebtsMap.get(u.id) || 0).toFixed(2));
           const unitExt = Number((extDebtsMap.get(u.id) || 0).toFixed(2));

           const participates = u.contributesToReserve !== false && u.isOccupied !== false;
           if (participates) occCount++;
           else frCount++;

           let reserveShare = 0;
           if (participates && (settings.monthlyReserveContributionPercentage || 0) > 0 && unitOrd > 0) {
               reserveShare = Number(((unitOrd * settings.monthlyReserveContributionPercentage) / 100).toFixed(2));
               totalActualReserveContribution = Number((totalActualReserveContribution + reserveShare).toFixed(2));
           }

           const grossTotal = Number((unitOrd + unitExt + reserveShare).toFixed(2));
           const availableCredit = Number(u.creditBalance || 0);
           const creditApplied = availableCredit > 0 ? Number(Math.min(grossTotal, availableCredit).toFixed(2)) : 0;
           const netTotal = Number(Math.max(0, grossTotal - creditApplied).toFixed(2));

           if (creditApplied > 0) {
               totalCreditsUsed = Number((totalCreditsUsed + creditApplied).toFixed(2));
           }

           // Deuda acumulada de períodos anteriores (misma lógica exacta que imprime el cupón PDF)
           const priorDebts = (u.debts || []).filter(d => !isCurrentPeriodDebt(d.period, selectedPeriodLabel));
           const initialBal = Number(u.initialBalance || 0) > 0 ? Number(Number(u.initialBalance).toFixed(2)) : 0;
           const priorPeriodsSum = priorDebts.reduce((acc, d) => Number((acc + (d.total || 0)).toFixed(2)), 0);
           const priorDebtTotal = Number((priorPeriodsSum + initialBal).toFixed(2));
           const priorDebtCount = priorDebts.length + (initialBal > 0 ? 1 : 0);
           const totalWithDebt = Number((netTotal + priorDebtTotal).toFixed(2));

           return {
               unitId: u.id,
               unitNumber: u.unitNumber,
               owner: u.ownerName,
               proratePercentage: Number(u.proratePercentage || 0),
               isOccupied: participates,
               ordinaryAmount: unitOrd,
               extraordinaryAmount: unitExt,
               reserveAmount: reserveShare,
               grossTotal,
               creditApplied,
               total: netTotal,
               priorDebts,
               initialBalance: initialBal,
               priorDebtTotal,
               priorDebtCount,
               totalWithDebt
           };
      }).sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true }));

      const debtorsList = detailedUnits.filter(u => u.priorDebtTotal > 0);
      const sumPriorDebt = Number(debtorsList.reduce((acc, u) => acc + u.priorDebtTotal, 0).toFixed(2));

      const resContribution = totalActualReserveContribution;

      // settings.reserveFundBalance is the true ledger balance (computed in App.tsx) 
      // which ALREADY has tRes deducted from it. 
      const resBalanceStart = settings.reserveFundBalance + tRes;
      const resBalanceAtClose = settings.reserveFundBalance + resContribution;

      return {
          totalOrdinary: tOrd,
          totalExtraordinary: tExt,
          totalReserveSpent: tRes,
          reserveContribution: resContribution,
          totalCreditApplied: totalCreditsUsed,
          occupiedCount: occCount,
          freeCount: frCount,
          reserveBalanceStart: resBalanceStart,
          newReserveBalance: resBalanceAtClose,
          unitDebts: detailedUnits,
          debtorUnits: debtorsList,
          totalPriorDebt: sumPriorDebt
      };
  }, [units, expenses, settings, selectedPeriodLabel]);

  const displayedUnits = useMemo(() => {
      return showOnlyDebtors ? unitDebts.filter(u => u.priorDebtTotal > 0) : unitDebts;
  }, [unitDebts, showOnlyDebtors]);

  const unitsEligibleForCoupons = useMemo(() => {
      return unitDebts.filter(u => u.grossTotal > 0 || u.total > 0 || u.priorDebtTotal > 0);
  }, [unitDebts]);

  const summarizePriorPeriods = (priorDebts: DebtItem[], initialBal: number): string => {
      const parts: string[] = [];
      if (initialBal > 0) parts.push('Saldo inicial');
      if (priorDebts.length === 1) {
          parts.push(priorDebts[0].period);
      } else if (priorDebts.length === 2) {
          parts.push(`${priorDebts[0].period} y ${priorDebts[1].period}`);
      } else if (priorDebts.length > 2) {
          parts.push(`${priorDebts.length} períodos (${priorDebts[0].period} a ${priorDebts[priorDebts.length - 1].period})`);
      }
      return parts.join(' + ') || '-';
  };

  const preparePDFData = async () => {
      let logoBase64 = null;
      if (settings.logoUrl) logoBase64 = await convertImgToBase64(settings.logoUrl);

      const consortiumData: any = {
          id: consortiumId, name: consortiumName, address: settings.address || '', cuit: settings.cuit,
          image: logoBase64, bankName: settings.bankName, bankCBU: settings.bankCBU, bankAlias: settings.bankAlias, bankHolder: settings.bankHolder, adminIds: []
      };

      const lastSettlement = history && history.length > 0 ? history[0] : null;
      const settlementDate = lastSettlement ? new Date(lastSettlement.dateClosed).getTime() : 0;
      const recentPayments = payments.filter(p => p.status === 'APPROVED' && new Date(p.date).getTime() >= settlementDate);
      const totalCollected = recentPayments.reduce((sum, p) => sum + p.amount, 0);

      const dummyRecord: SettlementRecord = {
          id: 'preview', month: selectedPeriodLabel, dateClosed: new Date().toISOString(),
          totalExpenses: totalOrdinary + totalExtraordinary, totalCollected, reserveBalanceStart: reserveBalanceStart,
          reserveContribution, reserveExpense: totalReserveSpent, reserveBalanceAtClose: newReserveBalance,
          firstExpirationDate: firstDate, secondExpirationDate: secondDate, snapshotExpenses: expenses, snapshotPayments: recentPayments, couponMessage,
          unitDetails: unitDebts.map(u => ({
              unitId: u.unitId,
              totalToPay: u.total,
              proratePercentage: u.proratePercentage,
              ordinaryAmount: u.ordinaryAmount,
              extraordinaryAmount: u.extraordinaryAmount,
              reserveAmount: u.reserveAmount,
              creditApplied: u.creditApplied
          }))
      };

      return { consortiumData, dummyRecord };
  };

  const handlePreviewPDF = async () => {
      setIsProcessing(true);
      const { consortiumData, dummyRecord } = await preparePDFData();
      generateSettlementPDF(dummyRecord, consortiumData, units);
      setIsProcessing(false);
  };

  const handleTestCoupon = async () => {
      if (!testUnitId) return alert("Selecciona una unidad para probar.");
      setIsProcessing(true);
      const { consortiumData, dummyRecord } = await preparePDFData();
      
      const debtItem = unitDebts.find(u => u.unitId === testUnitId);
      const rawUnit = units.find(u => u.id === testUnitId);
      
      if (!debtItem || !rawUnit) {
          alert("Error encontrando la unidad.");
          setIsProcessing(false);
          return;
      }

      const safeUnit: Unit = {
          id: rawUnit.id, 
          unitNumber: rawUnit.unitNumber || '?', 
          ownerName: rawUnit.ownerName || '?',
          block: rawUnit.block || '',
          proratePercentage: Number(rawUnit.proratePercentage || 0), 
          initialBalance: rawUnit.initialBalance || 0, 
          creditBalance: rawUnit.creditBalance || 0,
          authorizedEmails: rawUnit.authorizedEmails || [], 
          debts: rawUnit.debts || [],
          isOccupied: rawUnit.isOccupied,
          contributesToReserve: rawUnit.contributesToReserve
      };
      
      generateIndividualCouponPDF(dummyRecord, safeUnit, consortiumData, settings, units);
      setIsProcessing(false);
  };

  const buildSafeUnit = (rawUnit: Unit | undefined, fallbackId: string, fallbackNum: string, fallbackOwner: string): Unit => ({
      id: fallbackId,
      unitNumber: rawUnit?.unitNumber || fallbackNum || '?',
      ownerName: rawUnit?.ownerName || fallbackOwner || '?',
      block: rawUnit?.block || '',
      proratePercentage: Number(rawUnit?.proratePercentage || 0),
      initialBalance: rawUnit?.initialBalance || 0,
      creditBalance: rawUnit?.creditBalance || 0,
      authorizedEmails: rawUnit?.authorizedEmails || [],
      debts: rawUnit?.debts || [],
      isOccupied: rawUnit?.isOccupied,
      contributesToReserve: rawUnit?.contributesToReserve
  });

  const downloadCouponsSequentially = async (
      unitsList: Array<{ unitId: string; unitNumber: string; owner: string }>,
      rawUnitsSnap: Unit[],
      recordSnap: SettlementRecord,
      consortiumSnap: Consortium
  ) => {
      if (isMountedRef.current) {
          setDownloadProgress({ completed: 0, total: unitsList.length, currentUnit: unitsList[0]?.unitNumber });
      }
      for (let i = 0; i < unitsList.length; i++) {
          const item = unitsList[i];
          if (isMountedRef.current) {
              setDownloadProgress({ completed: i, total: unitsList.length, currentUnit: item.unitNumber });
          }
          const rawUnit = rawUnitsSnap.find(u => u.id === item.unitId);
          const safeUnit = buildSafeUnit(rawUnit, item.unitId, item.unitNumber, item.owner);
          generateIndividualCouponPDF(recordSnap, safeUnit, consortiumSnap, settings, rawUnitsSnap);
          if (isMountedRef.current) {
              setDownloadProgress({ completed: i + 1, total: unitsList.length, currentUnit: item.unitNumber });
          }
          if (i < unitsList.length - 1) {
              await new Promise(resolve => setTimeout(resolve, 450));
          }
      }
  };

  const handleOpenCloseModal = () => {
      if (existingSettlementForPeriod) {
          alert(`⚠️ BLOQUEADO: Ya existe una liquidación cerrada para "${selectedPeriodLabel.toUpperCase()}".\n\nCambiá el Período a Liquidar para no sobrescribir el historial ni las deudas de ese mes.`);
          return;
      }
      setCloseStage('CONFIRM');
      setClosedSnapshot(null);
      setDownloadProgress({ completed: 0, total: unitsEligibleForCoupons.length });
      setIsCloseModalOpen(true);
  };

  const handleConfirmCloseAndPrint = async () => {
      if (existingSettlementForPeriod) {
          alert(`⚠️ BLOQUEADO: Ya existe una liquidación cerrada para "${selectedPeriodLabel.toUpperCase()}".`);
          setIsCloseModalOpen(false);
          return;
      }

      setIsProcessing(true);
      setCloseStage('CLOSING');

      // Capturar snapshot exacto previo al cierre (antes de que onCloseMonth actualice units y vacíe expenses)
      const rawUnitsSnapshot = units.map(u => ({
          ...u,
          debts: (u.debts || []).map(d => ({ ...d }))
      }));
      const unitsToPrintSnapshot = unitsEligibleForCoupons.map(u => ({
          unitId: u.unitId,
          unitNumber: u.unitNumber,
          owner: u.owner
      }));
      const debtorUnitsSnapshot = debtorUnits.map(u => ({
          unitId: u.unitId,
          unitNumber: u.unitNumber,
          owner: u.owner,
          total: u.total,
          priorDebtTotal: u.priorDebtTotal,
          priorDebtCount: u.priorDebtCount,
          priorDebts: [...u.priorDebts],
          initialBalance: u.initialBalance,
          totalWithDebt: u.totalWithDebt
      }));
      const periodSnapshot = selectedPeriodLabel;
      const totalMonthSnapshot = Number((totalOrdinary + totalExtraordinary + reserveContribution - totalCreditApplied).toFixed(2));
      const totalPriorDebtSnapshot = totalPriorDebt;
      const totalUnitsCountSnapshot = unitDebts.length;

      const { consortiumData } = await preparePDFData();

      const lastSettlement = history && history.length > 0 ? history[0] : null;
      const settlementDate = lastSettlement ? new Date(lastSettlement.dateClosed).getTime() : 0;
      const recentPayments = payments.filter(p => p.status === 'APPROVED' && new Date(p.date).getTime() >= settlementDate);
      const totalCollected = recentPayments.reduce((sum, p) => sum + p.amount, 0);

      const record: SettlementRecord = {
          id: '', month: periodSnapshot, dateClosed: new Date().toISOString(),
          totalExpenses: totalOrdinary + totalExtraordinary, totalCollected, reserveBalanceStart: reserveBalanceStart,
          reserveContribution, reserveExpense: totalReserveSpent, reserveBalanceAtClose: newReserveBalance,
          firstExpirationDate: firstDate, secondExpirationDate: secondDate, snapshotExpenses: expenses, snapshotPayments: recentPayments, couponMessage,
          unitDetails: unitDebts.map(u => ({
              unitId: u.unitId,
              totalToPay: u.total,
              proratePercentage: u.proratePercentage,
              ordinaryAmount: u.ordinaryAmount,
              extraordinaryAmount: u.extraordinaryAmount,
              reserveAmount: u.reserveAmount,
              creditApplied: u.creditApplied
          }))
      };

      const finalRecordForPDF = { ...record };

      try {
          await onCloseMonth(record);

          if (isMountedRef.current) {
              setClosedSnapshot({
                  periodLabel: periodSnapshot,
                  totalMonthToEmit: totalMonthSnapshot,
                  totalPriorDebt: totalPriorDebtSnapshot,
                  totalUnitsCount: totalUnitsCountSnapshot,
                  debtorUnits: debtorUnitsSnapshot,
                  unitsToPrint: unitsToPrintSnapshot,
                  rawUnits: rawUnitsSnapshot,
                  record: finalRecordForPDF,
                  consortiumData
              });
              setCloseStage('DONE');
          }

          await downloadCouponsSequentially(unitsToPrintSnapshot, rawUnitsSnapshot, finalRecordForPDF, consortiumData);
      } catch (error: any) {
          if (isMountedRef.current) {
              setCloseStage('CONFIRM');
          }
          alert(error?.message || "Error al cerrar el mes.");
      } finally {
          if (isMountedRef.current) {
              setIsProcessing(false);
          }
      }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
          <div>
            <h2 className="text-2xl font-bold text-slate-800">Cierre de Liquidación</h2>
            <p className="text-slate-500">Revise los números, fechas y cupones de prueba antes de emitir.</p>
          </div>
          <div className="flex flex-wrap gap-3 items-center">
              {/* SELECTOR DE CUPÓN DE PRUEBA */}
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg p-1 shadow-sm">
                  <select 
                      className="bg-transparent text-sm font-medium outline-none px-2 text-slate-700 w-32" 
                      value={testUnitId} 
                      onChange={e => setTestUnitId(e.target.value)}
                  >
                      <option value="">Elegir UF...</option>
                      {units.map(u => <option key={u.id} value={u.id}>UF {u.unitNumber}</option>)}
                  </select>
                  <button onClick={handleTestCoupon} disabled={isProcessing || !testUnitId} className="flex items-center gap-2 px-3 py-1.5 bg-indigo-50 text-indigo-700 font-bold rounded-md hover:bg-indigo-100 disabled:opacity-50 transition-colors">
                      <Download className="w-4 h-4" /> Probar Cupón
                  </button>
              </div>

              <div className="h-8 w-px bg-slate-300 hidden xl:block"></div>

              <button onClick={handlePreviewPDF} disabled={isProcessing} className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 text-slate-700 font-bold rounded-lg hover:bg-slate-50 shadow-sm disabled:opacity-50">
                  {isProcessing ? 'Generando...' : <><FileText className="w-4 h-4" /> Expensa Global</>}
              </button>
              <button
                  onClick={handleOpenCloseModal}
                  disabled={isProcessing || !!existingSettlementForPeriod}
                  title={existingSettlementForPeriod ? `El período ${selectedPeriodLabel} ya existe en el historial` : `Cerrar liquidación de ${selectedPeriodLabel}`}
                  className="flex items-center gap-2 px-6 py-2 bg-indigo-600 text-white font-bold rounded-lg hover:bg-indigo-700 shadow-lg shadow-indigo-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                  {isProcessing ? 'Procesando...' : <><Archive className="w-4 h-4" /> Cerrar {selectedPeriodLabel.toUpperCase()}</>}
              </button>
          </div>
      </div>

      {existingSettlementForPeriod && (
          <div className="bg-red-50 border-2 border-red-300 rounded-xl p-4 flex items-start gap-3 text-red-800 shadow-sm">
              <AlertTriangle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
              <div className="text-sm">
                  <p className="font-black text-red-900">
                      El período "{selectedPeriodLabel.toUpperCase()}" ya se encuentra cerrado en el Archivo Histórico
                  </p>
                  <p className="mt-0.5 text-red-700">
                      El botón de cierre está bloqueado para evitar sobrescribir el historial y las deudas de ese mes. Seleccioná otro mes en <strong>Período a Liquidar</strong> (por ejemplo, el mes siguiente).
                  </p>
              </div>
          </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-6">
              {/* SELECTOR DE PERÍODO A LIQUIDAR */}
              <div className={`bg-white p-6 rounded-xl shadow-sm border-2 ${existingSettlementForPeriod ? 'border-red-300 bg-red-50/30' : 'border-indigo-200'}`}>
                  <h3 className="font-bold text-slate-800 mb-1 flex items-center gap-2">
                      <Calendar className="w-5 h-5 text-indigo-600"/> Período a Liquidar
                  </h3>
                  <p className="text-xs text-slate-500 mb-3">
                      Elegí el mes y año al que corresponde esta liquidación (se imprimirá en los cupones y en el historial).
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                      <div>
                          <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Mes</label>
                          <select
                              value={selectedMonthIndex}
                              onChange={e => setSelectedMonthIndex(Number(e.target.value))}
                              className="w-full p-2.5 border border-slate-300 rounded-lg font-bold text-slate-800 bg-white capitalize outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                              {MONTH_NAMES.map((m, idx) => (
                                  <option key={m} value={idx} className="capitalize">{m.charAt(0).toUpperCase() + m.slice(1)}</option>
                              ))}
                          </select>
                      </div>
                      <div>
                          <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">Año</label>
                          <select
                              value={selectedYear}
                              onChange={e => setSelectedYear(Number(e.target.value))}
                              className="w-full p-2.5 border border-slate-300 rounded-lg font-bold text-slate-800 bg-white outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                              {[today.getFullYear() - 1, today.getFullYear(), today.getFullYear() + 1].map(y => (
                                  <option key={y} value={y}>{y}</option>
                              ))}
                          </select>
                      </div>
                  </div>
              </div>
              <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                  <h3 className="font-bold text-slate-700 mb-4 flex items-center gap-2"><Calculator className="w-5 h-5 text-indigo-500"/> Resumen Financiero</h3>
                  <div className="space-y-3">
                      <div className="flex justify-between text-sm"><span className="text-slate-600">Gastos Ordinarios</span><span className="font-bold">{formatCurrency(totalOrdinary)}</span></div>
                      <div className="flex justify-between text-sm"><span className="text-slate-600">Gastos Extraordinarios</span><span className="font-bold">{formatCurrency(totalExtraordinary)}</span></div>
                      <div className="pt-2 border-t border-slate-100">
                          <div className="flex justify-between text-sm">
                              <span className="text-slate-600">+ Fondo Reserva ({settings.monthlyReserveContributionPercentage}% s/ ordinarios)</span>
                              <span className="font-bold text-emerald-600">{formatCurrency(reserveContribution)}</span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                              Aplicado a {occupiedCount} UF ocupadas ({freeCount} UF libres exentas)
                          </p>
                      </div>
                      {totalCreditApplied > 0 && (
                          <div className="flex justify-between text-sm pt-2 border-t border-slate-100">
                              <span className="text-indigo-600 font-medium">(-) Saldos a Favor aplicados</span>
                              <span className="font-bold text-indigo-600">-{formatCurrency(totalCreditApplied)}</span>
                          </div>
                      )}
                      <div className="flex justify-between text-lg pt-2 border-t border-slate-200 font-bold">
                          <span className="text-slate-800">Total a Emitir</span>
                          <span className="text-indigo-600">{formatCurrency(totalOrdinary + totalExtraordinary + reserveContribution - totalCreditApplied)}</span>
                      </div>

                      {/* Bloque resumen de Deudas Acumuladas Previas */}
                      <div className={`mt-3 p-3 rounded-xl border ${debtorUnits.length > 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'}`}>
                          <div className="flex items-center justify-between gap-2">
                              <span className={`text-xs font-bold flex items-center gap-1.5 ${debtorUnits.length > 0 ? 'text-red-800' : 'text-emerald-800'}`}>
                                  {debtorUnits.length > 0 ? (
                                      <><AlertTriangle className="w-4 h-4 text-red-600 shrink-0" /> Deudas Acumuladas</>
                                  ) : (
                                      <><CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" /> Sin Deudas Previas</>
                                  )}
                              </span>
                              <span className={`text-sm font-black ${debtorUnits.length > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                                  {formatCurrency(totalPriorDebt)}
                              </span>
                          </div>
                          {debtorUnits.length > 0 ? (
                              <div className="flex items-center justify-between mt-1.5">
                                  <span className="text-[11px] text-red-700">
                                      <strong>{debtorUnits.length}</strong> de {unitDebts.length} UF arrastran mora
                                  </span>
                                  <button
                                      type="button"
                                      onClick={() => setShowOnlyDebtors(prev => !prev)}
                                      className="text-[11px] font-bold text-red-700 underline hover:text-red-900"
                                  >
                                      {showOnlyDebtors ? 'Ver todas' : 'Filtrar deudores'}
                                  </button>
                              </div>
                          ) : (
                              <p className="text-[11px] text-emerald-700 mt-1">
                                  Todas las unidades se encuentran al día.
                              </p>
                          )}
                      </div>
                  </div>
              </div>

              <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                  <h3 className="font-bold text-slate-700 mb-4 flex items-center gap-2"><Calendar className="w-5 h-5 text-indigo-500"/> Vencimientos</h3>
                  <div className="space-y-4">
                      <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-1">1° Vencimiento</label>
                          <input type="date" className="w-full p-2 border rounded font-bold text-slate-700 outline-none focus:border-indigo-500" value={firstDate} onChange={e => setFirstDate(e.target.value)} />
                      </div>
                      <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-1">2° Vencimiento</label>
                          <input type="date" className="w-full p-2 border rounded font-bold text-slate-700 outline-none focus:border-indigo-500" value={secondDate} onChange={e => setSecondDate(e.target.value)} />
                      </div>
                  </div>
              </div>

              <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200">
                  <h3 className="font-bold text-slate-700 mb-2 text-sm flex items-center gap-2"><CheckSquare className="w-4 h-4 text-indigo-500"/> Mensaje en Liquidación</h3>
                  <textarea 
                    className="w-full p-3 border rounded-lg text-sm outline-none focus:border-indigo-500 bg-slate-50" 
                    rows={4} 
                    placeholder="Ej: Se recuerda a los vecinos mantener limpios los espacios comunes..." 
                    value={couponMessage}
                    onChange={e => setCouponMessage(e.target.value)}
                  />
              </div>
          </div>

          <div className="md:col-span-2 bg-white p-6 rounded-xl shadow-sm border border-slate-200 flex flex-col h-[700px]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                  <div>
                      <h3 className="font-bold text-slate-700 flex items-center gap-2"><User className="w-5 h-5 text-indigo-500"/> Distribución Final por Unidad</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                          El Fondo de Reserva ({settings.monthlyReserveContributionPercentage}%) se aplica sobre gastos ordinarios únicamente a las unidades ocupadas.
                      </p>
                  </div>
                  <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-lg self-start sm:self-auto shrink-0">
                      <button
                          type="button"
                          onClick={() => setShowOnlyDebtors(false)}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors ${!showOnlyDebtors ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                      >
                          Todas ({unitDebts.length})
                      </button>
                      <button
                          type="button"
                          onClick={() => setShowOnlyDebtors(true)}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors flex items-center gap-1 ${
                              showOnlyDebtors
                                  ? 'bg-red-600 text-white shadow-sm'
                                  : debtorUnits.length > 0
                                      ? 'text-red-700 hover:bg-red-50'
                                      : 'text-slate-400'
                          }`}
                      >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Con Deuda ({debtorUnits.length})
                      </button>
                  </div>
              </div>
              <div className="flex-1 overflow-y-auto pr-1">
                  <table className="w-full text-sm">
                      <thead className="bg-slate-100 text-slate-600 sticky top-0 uppercase text-[11px] z-10">
                          <tr>
                              <th className="px-2.5 py-3 text-left">UF</th>
                              <th className="px-2.5 py-3 text-left">Propietario</th>
                              <th className="px-2.5 py-3 text-right">Ord. + Ext.</th>
                              <th className="px-2.5 py-3 text-right">F. Reserva</th>
                              <th className="px-2.5 py-3 text-right">Cuota Mes</th>
                              <th className="px-2.5 py-3 text-right">Deuda Acum.</th>
                              <th className="px-2.5 py-3 text-right">Total Cupón</th>
                          </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                          {displayedUnits.length === 0 ? (
                              <tr>
                                  <td colSpan={7} className="px-4 py-12 text-center text-slate-400 text-sm">
                                      No hay unidades con deuda acumulada.
                                  </td>
                              </tr>
                          ) : displayedUnits.map(u => {
                              const hasDebt = u.priorDebtTotal > 0;
                              return (
                                  <tr
                                      key={u.unitId}
                                      className={`transition-colors ${hasDebt ? 'bg-red-50/40 hover:bg-red-50/80' : 'hover:bg-slate-50'}`}
                                  >
                                      <td className="px-2.5 py-3 font-bold text-slate-800 whitespace-nowrap">
                                          <div className="flex items-center gap-1.5">
                                              {hasDebt && <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" title="Tiene deuda acumulada" />}
                                              <span>{u.unitNumber}</span>
                                          </div>
                                      </td>
                                      <td className="px-2.5 py-3 text-slate-600">
                                          <div className="truncate max-w-[145px] font-medium">{u.owner}</div>
                                          {!u.isOccupied && (
                                              <span className="inline-block text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-bold mt-0.5">
                                                  Libre (Sin Reserva)
                                              </span>
                                          )}
                                          {u.creditApplied > 0 && (
                                              <span className="inline-block text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-bold mt-0.5 ml-1">
                                                  A favor: -{formatCurrency(u.creditApplied)}
                                              </span>
                                          )}
                                      </td>
                                      <td className="px-2.5 py-3 text-right text-slate-600 font-medium whitespace-nowrap">
                                          {formatCurrency(u.ordinaryAmount + u.extraordinaryAmount)}
                                      </td>
                                      <td className="px-2.5 py-3 text-right whitespace-nowrap">
                                          {u.isOccupied ? (
                                              <span className="font-bold text-emerald-600">+{formatCurrency(u.reserveAmount)}</span>
                                          ) : (
                                              <span className="text-xs font-bold text-amber-600">$0</span>
                                          )}
                                      </td>
                                      <td className="px-2.5 py-3 text-right font-bold text-indigo-700 whitespace-nowrap">
                                          {formatCurrency(u.total)}
                                      </td>
                                      <td className="px-2.5 py-3 text-right whitespace-nowrap">
                                          {hasDebt ? (
                                              <div>
                                                  <span className="font-black text-red-600">{formatCurrency(u.priorDebtTotal)}</span>
                                                  <div className="text-[10px] text-red-500 font-semibold">
                                                      {u.priorDebtCount} {u.priorDebtCount === 1 ? 'ítem' : 'períodos'}
                                                  </div>
                                              </div>
                                          ) : (
                                              <span className="inline-block text-[10px] bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full font-bold">
                                                  Al día
                                              </span>
                                          )}
                                      </td>
                                      <td className={`px-2.5 py-3 text-right font-black whitespace-nowrap ${hasDebt ? 'text-slate-900' : 'text-slate-500'}`}>
                                          {formatCurrency(u.totalWithDebt)}
                                      </td>
                                  </tr>
                              );
                          })}
                      </tbody>
                  </table>
              </div>
          </div>
      </div>

      {/* MODAL DE CONFIRMACIÓN DE LIQUIDACIÓN Y REPORTE DE DEUDAS ACUMULADAS */}
      {isCloseModalOpen && (() => {
          const isDone = closeStage === 'DONE' && closedSnapshot;
          const modalPeriodLabel = isDone ? closedSnapshot.periodLabel : selectedPeriodLabel;
          const modalTotalMonth = isDone
              ? closedSnapshot.totalMonthToEmit
              : Number((totalOrdinary + totalExtraordinary + reserveContribution - totalCreditApplied).toFixed(2));
          const modalDebtors = isDone ? closedSnapshot.debtorUnits : debtorUnits;
          const modalTotalPriorDebt = isDone ? closedSnapshot.totalPriorDebt : totalPriorDebt;
          const modalTotalUnitsCount = isDone ? closedSnapshot.totalUnitsCount : unitDebts.length;
          const modalCouponsCount = isDone ? closedSnapshot.unitsToPrint.length : unitsEligibleForCoupons.length;
          const upToDateCount = Math.max(0, modalTotalUnitsCount - modalDebtors.length);
          const isDownloadingCoupons = Boolean(isDone && downloadProgress.completed < downloadProgress.total);

          return (
              <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 backdrop-blur-sm">
                  <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-2xl border border-slate-200 flex flex-col max-h-[92vh]">
                      {/* Header */}
                      <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100">
                          <div className="flex items-center gap-3">
                              <div className={`p-3 rounded-xl ${isDone ? 'bg-emerald-100 text-emerald-700' : 'bg-indigo-100 text-indigo-700'}`}>
                                  {isDone ? <CheckCircle2 className="w-6 h-6" /> : <Printer className="w-6 h-6" />}
                              </div>
                              <div>
                                  <h3 className="text-xl font-black text-slate-800">
                                      {isDone
                                          ? `Liquidación de ${modalPeriodLabel.toUpperCase()} Cerrada`
                                          : `Confirmar Cierre — ${modalPeriodLabel.toUpperCase()}`}
                                  </h3>
                                  <p className="text-xs text-slate-500 mt-0.5">
                                      {isDone
                                          ? 'El cierre quedó guardado en el Archivo Histórico y se emitieron las cuotas del período.'
                                          : 'Revisá quiénes arrastran deudas acumuladas antes de cerrar el mes e imprimir los cupones automáticamente.'}
                                  </p>
                              </div>
                          </div>
                          {closeStage !== 'CLOSING' && (
                              <button
                                  type="button"
                                  onClick={() => setIsCloseModalOpen(false)}
                                  className="p-2 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
                              >
                                  <X className="w-5 h-5" />
                              </button>
                          )}
                      </div>

                      {/* Contenido Scrolleable */}
                      <div className="my-4 overflow-y-auto flex-1 pr-1 space-y-4">
                          {/* Barra de progreso automática de cupones cuando ya cerró */}
                          {isDone && (
                              <div className={`p-4 rounded-xl border ${isDownloadingCoupons ? 'bg-indigo-50 border-indigo-200' : 'bg-emerald-50 border-emerald-200'}`}>
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                      <div className="flex items-center gap-2.5">
                                          {isDownloadingCoupons ? (
                                              <Loader2 className="w-5 h-5 text-indigo-600 animate-spin shrink-0" />
                                          ) : (
                                              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                                          )}
                                          <div>
                                              <p className={`text-sm font-bold ${isDownloadingCoupons ? 'text-indigo-900' : 'text-emerald-900'}`}>
                                                  {isDownloadingCoupons
                                                      ? `Descargando cupones automáticamente (${downloadProgress.completed} de ${downloadProgress.total}) — UF ${downloadProgress.currentUnit || ''}`
                                                      : `¡Listo! Se descargaron ${downloadProgress.total} cupones PDF automáticamente.`}
                                              </p>
                                              <p className="text-[11px] text-slate-600 mt-0.5">
                                                  Si tu navegador bloqueó descargas múltiples, permitilas en la barra de direcciones o descargá nuevamente desde acá.
                                              </p>
                                          </div>
                                      </div>
                                      <div className="flex items-center gap-2 shrink-0">
                                          <button
                                              type="button"
                                              onClick={() => generateSettlementPDF(closedSnapshot.record, closedSnapshot.consortiumData, closedSnapshot.rawUnits)}
                                              className="px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm"
                                          >
                                              <FileText className="w-3.5 h-3.5" /> Expensa Global
                                          </button>
                                          <button
                                              type="button"
                                              disabled={isDownloadingCoupons}
                                              onClick={() => downloadCouponsSequentially(
                                                  closedSnapshot.unitsToPrint,
                                                  closedSnapshot.rawUnits,
                                                  closedSnapshot.record,
                                                  closedSnapshot.consortiumData
                                              )}
                                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                                          >
                                              <Download className="w-3.5 h-3.5" /> Re-descargar ({modalCouponsCount})
                                          </button>
                                      </div>
                                  </div>
                                  {downloadProgress.total > 0 && (
                                      <div className="w-full h-2 bg-white/80 rounded-full overflow-hidden mt-3 border border-slate-200/70">
                                          <div
                                              className={`h-full transition-all duration-300 ${isDownloadingCoupons ? 'bg-indigo-600' : 'bg-emerald-500'}`}
                                              style={{ width: `${Math.round((downloadProgress.completed / downloadProgress.total) * 100)}%` }}
                                          />
                                      </div>
                                  )}
                              </div>
                          )}

                          {/* Tarjetas KPI */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                                  <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Expensas del Mes</p>
                                  <p className="text-base font-black text-indigo-700 mt-0.5">{formatCurrency(modalTotalMonth)}</p>
                              </div>
                              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                                  <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Cupones PDF</p>
                                  <p className="text-base font-black text-slate-800 mt-0.5">{modalCouponsCount} unidades</p>
                              </div>
                              <div className={`p-3 rounded-xl border ${modalDebtors.length > 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'}`}>
                                  <p className={`text-[10px] uppercase font-bold tracking-wider ${modalDebtors.length > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                                      UF con Deuda Acum.
                                  </p>
                                  <p className={`text-base font-black mt-0.5 ${modalDebtors.length > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                                      {modalDebtors.length} de {modalTotalUnitsCount}
                                  </p>
                              </div>
                              <div className={`p-3 rounded-xl border ${modalDebtors.length > 0 ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-200'}`}>
                                  <p className={`text-[10px] uppercase font-bold tracking-wider ${modalDebtors.length > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                                      Deuda Acum. Total
                                  </p>
                                  <p className={`text-base font-black mt-0.5 ${modalDebtors.length > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                                      {formatCurrency(modalTotalPriorDebt)}
                                  </p>
                              </div>
                          </div>

                          {/* LISTADO DE UNIDADES CON DEUDA ACUMULADA */}
                          <div>
                              <div className="flex items-center justify-between mb-2">
                                  <h4 className="text-sm font-black text-slate-800 flex items-center gap-2">
                                      <AlertTriangle className={`w-4 h-4 ${modalDebtors.length > 0 ? 'text-red-600' : 'text-emerald-600'}`} />
                                      Unidades con Deuda Acumulada ({modalDebtors.length})
                                  </h4>
                                  <span className="text-xs text-slate-500 flex items-center gap-1">
                                      <Users className="w-3.5 h-3.5 text-emerald-600" />
                                      <strong>{upToDateCount}</strong> UF al día
                                  </span>
                              </div>

                              {modalDebtors.length === 0 ? (
                                  <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-xl text-center">
                                      <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto mb-2" />
                                      <p className="text-sm font-bold text-emerald-900">
                                          ¡Todas las unidades están al día!
                                      </p>
                                      <p className="text-xs text-emerald-700 mt-0.5">
                                          Ningún propietario arrastra deuda acumulada de períodos anteriores.
                                      </p>
                                  </div>
                              ) : (
                                  <div className="border border-red-200 rounded-xl overflow-hidden shadow-sm">
                                      <div className="max-h-72 overflow-y-auto">
                                          <table className="w-full text-xs">
                                              <thead className="bg-red-50 text-red-900 uppercase text-[10px] font-bold sticky top-0">
                                                  <tr>
                                                      <th className="px-3 py-2.5 text-left">UF</th>
                                                      <th className="px-3 py-2.5 text-left">Propietario</th>
                                                      <th className="px-3 py-2.5 text-left">Detalle Deuda Acumulada</th>
                                                      <th className="px-3 py-2.5 text-right">Deuda Acum.</th>
                                                      <th className="px-3 py-2.5 text-right">Cuota Mes</th>
                                                      <th className="px-3 py-2.5 text-right">Total Cupón</th>
                                                      {isDone && <th className="px-3 py-2.5 text-center">PDF</th>}
                                                  </tr>
                                              </thead>
                                              <tbody className="divide-y divide-red-100 bg-white">
                                                  {modalDebtors.map(d => (
                                                      <tr key={d.unitId} className="hover:bg-red-50/50 transition-colors">
                                                          <td className="px-3 py-2.5 font-black text-slate-800 whitespace-nowrap">
                                                              {d.unitNumber}
                                                          </td>
                                                          <td className="px-3 py-2.5 font-medium text-slate-700">
                                                              {d.owner}
                                                          </td>
                                                          <td className="px-3 py-2.5 text-slate-600 capitalize">
                                                              {summarizePriorPeriods(d.priorDebts, d.initialBalance)}
                                                          </td>
                                                          <td className="px-3 py-2.5 text-right font-black text-red-600 whitespace-nowrap">
                                                              {formatCurrency(d.priorDebtTotal)}
                                                          </td>
                                                          <td className="px-3 py-2.5 text-right font-semibold text-indigo-700 whitespace-nowrap">
                                                              {formatCurrency(d.total)}
                                                          </td>
                                                          <td className="px-3 py-2.5 text-right font-black text-slate-900 whitespace-nowrap">
                                                              {formatCurrency(d.totalWithDebt)}
                                                          </td>
                                                          {isDone && (
                                                              <td className="px-3 py-2.5 text-center">
                                                                  <button
                                                                      type="button"
                                                                      onClick={() => {
                                                                          const rawU = closedSnapshot.rawUnits.find(u => u.id === d.unitId);
                                                                          const safeU = buildSafeUnit(rawU, d.unitId, d.unitNumber, d.owner);
                                                                          generateIndividualCouponPDF(closedSnapshot.record, safeU, closedSnapshot.consortiumData, settings, closedSnapshot.rawUnits);
                                                                      }}
                                                                      className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                                                                      title={`Descargar cupón de UF ${d.unitNumber}`}
                                                                  >
                                                                      <Download className="w-4 h-4" />
                                                                  </button>
                                                              </td>
                                                          )}
                                                      </tr>
                                                  ))}
                                              </tbody>
                                              <tfoot className="bg-slate-900 text-white font-bold">
                                                  <tr>
                                                      <td colSpan={3} className="px-3 py-2.5 text-right uppercase text-[10px] tracking-wider">
                                                          Totales ({modalDebtors.length} UF con deuda)
                                                      </td>
                                                      <td className="px-3 py-2.5 text-right text-red-300 whitespace-nowrap">
                                                          {formatCurrency(modalTotalPriorDebt)}
                                                      </td>
                                                      <td className="px-3 py-2.5 text-right text-indigo-300 whitespace-nowrap">
                                                          {formatCurrency(modalDebtors.reduce((s, u) => s + u.total, 0))}
                                                      </td>
                                                      <td className="px-3 py-2.5 text-right text-white whitespace-nowrap">
                                                          {formatCurrency(modalDebtors.reduce((s, u) => s + u.totalWithDebt, 0))}
                                                      </td>
                                                      {isDone && <td />}
                                                  </tr>
                                              </tfoot>
                                          </table>
                                      </div>
                                  </div>
                              )}
                          </div>

                          {!isDone && (
                              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 space-y-1">
                                  <p className="font-bold text-slate-700">Al confirmar esta liquidación:</p>
                                  <p>1. Se guardará definitivamente bajo el período <strong>{selectedPeriodLabel.toUpperCase()}</strong> en el Archivo Histórico.</p>
                                  <p>2. Se imputará la cuota del mes a cada unidad y se limpiarán los gastos cargados.</p>
                                  <p>3. Se descargarán automáticamente los <strong>{modalCouponsCount} cupones PDF</strong> a tu PC (con el anexo de deuda en las UF morosas).</p>
                              </div>
                          )}
                      </div>

                      {/* Footer */}
                      <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
                          {isDone ? (
                              <>
                                  <button
                                      type="button"
                                      onClick={() => {
                                          setIsCloseModalOpen(false);
                                          onChangeView('history');
                                      }}
                                      className="px-5 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold rounded-xl text-xs transition-colors"
                                  >
                                      Ir al Archivo Histórico
                                  </button>
                                  <button
                                      type="button"
                                      onClick={() => setIsCloseModalOpen(false)}
                                      className="px-6 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl text-xs transition-colors"
                                  >
                                      Cerrar
                                  </button>
                              </>
                          ) : (
                              <>
                                  <button
                                      type="button"
                                      disabled={closeStage === 'CLOSING'}
                                      onClick={() => setIsCloseModalOpen(false)}
                                      className="px-5 py-2.5 text-slate-600 font-bold hover:bg-slate-100 rounded-xl transition-colors text-xs disabled:opacity-50"
                                  >
                                      Cancelar
                                  </button>
                                  <button
                                      type="button"
                                      disabled={closeStage === 'CLOSING'}
                                      onClick={handleConfirmCloseAndPrint}
                                      className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center gap-2 text-xs disabled:opacity-50"
                                  >
                                      {closeStage === 'CLOSING' ? (
                                          <>
                                              <Loader2 className="w-4 h-4 animate-spin" />
                                              Cerrando liquidación...
                                          </>
                                      ) : (
                                          <>
                                              <Archive className="w-4 h-4" />
                                              Confirmar y Descargar Cupones ({modalCouponsCount})
                                          </>
                                      )}
                                  </button>
                              </>
                          )}
                      </div>
                  </div>
              </div>
          );
      })()}
    </div>
  );
};

export default SettlementView;