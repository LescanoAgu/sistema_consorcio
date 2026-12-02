import React, { useMemo, useState } from 'react';
import { Unit, Expense, ExpenseDistributionType, SettlementRecord, ConsortiumSettings, ViewState, Consortium, Payment } from '../types';
import { Archive, FileText, Calculator, Calendar, User, Download, CheckSquare, AlertTriangle } from 'lucide-react';
import { generateSettlementPDF, generateIndividualCouponPDF, normalizePeriod } from '../services/pdfService';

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

  // CÁLCULO INTELIGENTE UNIDAD POR UNIDAD
  const { totalOrdinary, totalExtraordinary, totalReserveSpent, reserveContribution, totalCreditApplied, occupiedCount, freeCount, reserveBalanceStart, newReserveBalance, unitDebts } = useMemo(() => {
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
               total: netTotal
           };
      }).sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, undefined, { numeric: true }));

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
          unitDebts: detailedUnits
      };
  }, [units, expenses, settings]);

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

  const handleClose = async () => {
      if (existingSettlementForPeriod) {
          alert(`⚠️ BLOQUEADO: Ya existe una liquidación cerrada para "${selectedPeriodLabel.toUpperCase()}".\n\nCambiá el Período a Liquidar para no sobrescribir el historial ni las deudas de ese mes.`);
          return;
      }
      if(!confirm(`¿CONFIRMAR CIERRE DEFINITIVO DE ${selectedPeriodLabel.toUpperCase()}?\n\n1. Se guardará en el historial bajo el período "${selectedPeriodLabel}".\n2. Se generará la cuota de ese período en cada unidad.\n3. Se DESCARGARÁN todos los cupones a tu PC.`)) return;
      setIsProcessing(true);
      
      const { consortiumData } = await preparePDFData();

      const lastSettlement = history && history.length > 0 ? history[0] : null;
      const settlementDate = lastSettlement ? new Date(lastSettlement.dateClosed).getTime() : 0;
      const recentPayments = payments.filter(p => p.status === 'APPROVED' && new Date(p.date).getTime() >= settlementDate);
      const totalCollected = recentPayments.reduce((sum, p) => sum + p.amount, 0);

      const record: SettlementRecord = {
          id: '', month: selectedPeriodLabel, dateClosed: new Date().toISOString(),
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
          const unitsToPrint = unitDebts.filter(u => u.grossTotal > 0 || u.total > 0);
          
          let delay = 0;
          unitsToPrint.forEach((debtItem) => {
              setTimeout(() => {
                  const rawUnit = units.find(u => u.id === debtItem.unitId);
                  const safeUnit: Unit = {
                      id: debtItem.unitId, 
                      unitNumber: debtItem.unitNumber || '?', 
                      ownerName: debtItem.owner || '?',
                      block: rawUnit?.block || '',
                      proratePercentage: Number(rawUnit?.proratePercentage || 0), 
                      initialBalance: rawUnit?.initialBalance || 0, 
                      creditBalance: rawUnit?.creditBalance || 0,
                      authorizedEmails: rawUnit?.authorizedEmails || [], 
                      debts: rawUnit?.debts || [],
                      isOccupied: rawUnit?.isOccupied,
                      contributesToReserve: rawUnit?.contributesToReserve
                  };
                  generateIndividualCouponPDF(finalRecordForPDF, safeUnit, consortiumData, settings, units);
              }, delay);
              delay += 500;
          });

          alert(`Liquidación de ${selectedPeriodLabel.toUpperCase()} cerrada exitosamente.\n\nSe están descargando ${unitsToPrint.length} cupones de pago.`);
      } catch (error: any) {
          alert(error?.message || "Error al cerrar el mes.");
      } finally {
          setIsProcessing(false);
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
                  onClick={handleClose}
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
              <h3 className="font-bold text-slate-700 mb-1 flex items-center gap-2"><User className="w-5 h-5 text-indigo-500"/> Distribución Final por Unidad</h3>
              <p className="text-xs text-slate-500 mb-4">
                  El Fondo de Reserva ({settings.monthlyReserveContributionPercentage}%) se aplica sobre gastos ordinarios únicamente a las unidades ocupadas.
              </p>
              <div className="flex-1 overflow-y-auto pr-2">
                  <table className="w-full text-sm">
                      <thead className="bg-slate-100 text-slate-600 sticky top-0 uppercase text-xs">
                          <tr>
                              <th className="px-3 py-3 text-left">UF</th>
                              <th className="px-3 py-3 text-left">Propietario</th>
                              <th className="px-3 py-3 text-right">Ord. + Ext.</th>
                              <th className="px-3 py-3 text-right">F. Reserva</th>
                              <th className="px-3 py-3 text-right">Cuota Período</th>
                          </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                          {unitDebts.map(u => (
                              <tr key={u.unitId} className="hover:bg-slate-50 transition-colors">
                                  <td className="px-3 py-3 font-bold text-slate-800">{u.unitNumber}</td>
                                  <td className="px-3 py-3 text-slate-600">
                                      <div className="truncate max-w-[160px] font-medium">{u.owner}</div>
                                      {!u.isOccupied && (
                                          <span className="inline-block text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-bold mt-0.5">
                                              Local Libre (Sin Reserva)
                                          </span>
                                      )}
                                      {u.creditApplied > 0 && (
                                          <span className="inline-block text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded font-bold mt-0.5 ml-1">
                                              Saldo a favor: -{formatCurrency(u.creditApplied)}
                                          </span>
                                      )}
                                  </td>
                                  <td className="px-3 py-3 text-right text-slate-600 font-medium">
                                      {formatCurrency(u.ordinaryAmount + u.extraordinaryAmount)}
                                  </td>
                                  <td className="px-3 py-3 text-right">
                                      {u.isOccupied ? (
                                          <span className="font-bold text-emerald-600">+{formatCurrency(u.reserveAmount)}</span>
                                      ) : (
                                          <span className="text-xs font-bold text-amber-600">Exento ($0)</span>
                                      )}
                                  </td>
                                  <td className="px-3 py-3 text-right font-black text-indigo-700">{formatCurrency(u.total)}</td>
                              </tr>
                          ))}
                      </tbody>
                  </table>
              </div>
          </div>
      </div>
    </div>
  );
};

export default SettlementView;