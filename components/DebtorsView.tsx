import React, { useState, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Unit, DebtItem, SettlementRecord, Payment, Consortium, InterestLog } from '../types';
import { 
  Search, Plus, Trash2, Save, Users, ChevronRight, ChevronDown, AlertTriangle, 
  CheckSquare, Download, AlertCircle, Clock, FileSpreadsheet, 
  Upload, CheckCircle2, X, AlertOctagon, HelpCircle, ArrowRight, Loader2, Info
} from 'lucide-react';
import { generateDebtDetailPDF } from '../services/pdfService';
import * as XLSX from 'xlsx';
import { importDebtsBatch } from '../services/firestoreService';
import { parseDebtWorkbook, ParsedDebtWorkbook, ParsedUnitGroup } from '../utils/debtExcelParser';

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount || 0);
};

interface DebtorsViewProps {
  units: Unit[];
  setUnits?: React.Dispatch<React.SetStateAction<Unit[]>>;
  history: SettlementRecord[];
  payments: Payment[];
  consortium: Consortium;
  onUpdateUnit: (unitId: string, updates: Partial<Unit>) => Promise<void>;
}

const DebtorsView: React.FC<DebtorsViewProps> = ({ units, setUnits, history, payments, consortium, onUpdateUnit }) => {
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedUnit, setSelectedUnit] = useState<Unit | null>(null);
  const [editingDebts, setEditingDebts] = useState<DebtItem[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const [selectedDebtIds, setSelectedDebtIds] = useState<string[]>([]);
  const [bulkInterestRate, setBulkInterestRate] = useState<number | ''>('');

  // Estados para Importación Masiva Excel y Kárdex de Intereses
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isImportingToFirebase, setIsImportingToFirebase] = useState(false);
  const [importMode, setImportMode] = useState<'REPLACE' | 'APPEND'>('REPLACE');
  const [parsedWorkbook, setParsedWorkbook] = useState<ParsedDebtWorkbook | null>(null);
  const [unitAssignments, setUnitAssignments] = useState<Record<string, string>>({});
  const [clearOtherUnits, setClearOtherUnits] = useState<boolean>(true);
  const [resetInitialBalance, setResetInitialBalance] = useState<boolean>(true);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [viewingLogsDebt, setViewingLogsDebt] = useState<DebtItem | null>(null);

  const handleSelectUnit = (unit: Unit) => {
    setSelectedUnit(unit);
    setEditingDebts(unit.debts || []);
    setSelectedDebtIds([]);
    setBulkInterestRate('');
  };

  const getUnitDebt = (unit: Unit | null) => {
    if (!unit) return { historical: 0, current: 0, total: 0, pendingPeriod: '' };

    const historical = (unit.debts || []).reduce((acc, d) => acc + d.total, 0) + (unit.initialBalance || 0);

    let current = 0;
    let pendingPeriod = '';

    if (history.length > 0) {
      const lastSettlement = history[0];
      const unitDetail = lastSettlement.unitDetails?.find(d => d.unitId === unit.id);

      if (unitDetail) {
        const isAlreadyInDebts = (unit.debts || []).some(d => d.period === lastSettlement.month);
        if (!isAlreadyInDebts) {
          const settlementDate = new Date(lastSettlement.dateClosed).getTime();
          const paidSinceThen = payments
            .filter(p => p.unitId === unit.id && p.status === 'APPROVED' && new Date(p.date).getTime() >= settlementDate)
            .reduce((sum, p) => sum + p.amount, 0);

          const amountOwed = unitDetail.totalToPay - paidSinceThen;
          if (amountOwed > 1) {
            current = amountOwed;
            pendingPeriod = lastSettlement.month;
          }
        }
      }
    }

    return { historical, current, total: historical + current, pendingPeriod };
  };

  const addSuggestedDebt = () => {
    if (!selectedUnit) return;
    const debtObj = getUnitDebt(selectedUnit);
    if (debtObj.current <= 0) return;

    const exists = editingDebts.some(d => d.period === debtObj.pendingPeriod);
    if (exists) {
      alert("El período ya está en la lista de deudas.");
      return;
    }
    const newDebt: DebtItem = {
      id: Math.random().toString(36).substr(2, 9),
      period: debtObj.pendingPeriod,
      baseAmount: Number(debtObj.current.toFixed(2)),
      interestRate: 0,
      interestAmount: 0,
      total: Number(debtObj.current.toFixed(2))
    };
    setEditingDebts([...editingDebts, newDebt]);
  };

  const addDebtRow = () => {
    const newDebt: DebtItem = {
      id: Math.random().toString(36).substr(2, 9),
      period: '', baseAmount: 0, interestRate: 0, interestAmount: 0, total: 0
    };
    setEditingDebts([...editingDebts, newDebt]);
  };

  const removeDebtRow = (idOrPeriod: string) => {
    setEditingDebts(editingDebts.filter(d => (d.id || d.period) !== idOrPeriod));
    setSelectedDebtIds(selectedDebtIds.filter(selectedId => selectedId !== idOrPeriod));
  };

  const clearAllDebts = () => {
    if (confirm('⚠️ ¿Estás seguro de eliminar TODAS las deudas de esta unidad?\n\n(Debes hacer click en "Guardar Sistema" luego para confirmar)')) {
      setEditingDebts([]);
      setSelectedDebtIds([]);
    }
  };

  const updateDebtField = (idOrPeriod: string, field: keyof DebtItem, value: string) => {
    const updated = editingDebts.map((debt, index) => {
      const safeId = debt.id || debt.period || String(index);
      if (safeId === idOrPeriod) {
        const newDebt = { ...debt };
        if (field === 'period') {
          newDebt.period = value;
        } else if (field === 'baseAmount') {
          const numValue = Math.max(0, parseFloat(value) || 0);
          newDebt.baseAmount = numValue;
          // Interés simple calculado sobre el nuevo monto base del período
          newDebt.interestAmount = Number((numValue * ((newDebt.interestRate || 0) / 100)).toFixed(2));
          newDebt.total = Number((numValue + newDebt.interestAmount).toFixed(2));
        } else if (field === 'interestRate') {
          const numValue = Math.max(0, parseFloat(value) || 0);
          newDebt.interestRate = numValue;
          // Interés simple: baseAmount * rate%
          newDebt.interestAmount = Number((newDebt.baseAmount * (numValue / 100)).toFixed(2));
          newDebt.total = Number((newDebt.baseAmount + newDebt.interestAmount).toFixed(2));
        } else if (field === 'interestAmount') {
          const numValue = Math.max(0, parseFloat(value) || 0);
          newDebt.interestAmount = numValue;
          // Deducir el porcentaje simple a partir del monto en pesos
          newDebt.interestRate = newDebt.baseAmount > 0 ? Number(((numValue / newDebt.baseAmount) * 100).toFixed(2)) : 0;
          newDebt.total = Number((newDebt.baseAmount + numValue).toFixed(2));
        }
        return newDebt;
      }
      return debt;
    });
    setEditingDebts(updated);
  };

  const toggleSelection = (safeId: string) => {
    if (selectedDebtIds.includes(safeId)) {
      setSelectedDebtIds(selectedDebtIds.filter(itemId => itemId !== safeId));
    } else {
      setSelectedDebtIds([...selectedDebtIds, safeId]);
    }
  };

  const toggleSelectAll = () => {
    if (selectedDebtIds.length === editingDebts.length) {
      setSelectedDebtIds([]);
    } else {
      setSelectedDebtIds(editingDebts.map((d, i) => d.id || d.period || String(i)));
    }
  };

  const applyBulkInterest = () => {
    if (bulkInterestRate === '' || selectedDebtIds.length === 0) return;
    const rate = Number(bulkInterestRate);
    const dateApplied = new Date().toISOString();

    const updated = editingDebts.map((debt, i) => {
      const safeId = debt.id || debt.period || String(i);
      if (selectedDebtIds.includes(safeId)) {
        // Interés simple calculado sobre el capital base original del período
        const addedAmount = Number((debt.baseAmount * (rate / 100)).toFixed(2));
        const newInterestAmount = Number(((debt.interestAmount || 0) + addedAmount).toFixed(2));
        const newTotal = Number((debt.baseAmount + newInterestAmount).toFixed(2));
        const newRate = debt.baseAmount > 0 
          ? Number(((newInterestAmount / debt.baseAmount) * 100).toFixed(2)) 
          : rate;

        const currentLogs: InterestLog[] = debt.interestLogs ? [...debt.interestLogs] : [];
        const newLog: InterestLog = {
          dateApplied,
          rate,
          addedAmount,
          currentTotal: newTotal
        };

        return { 
          ...debt, 
          interestRate: newRate, 
          interestAmount: newInterestAmount, 
          total: newTotal,
          interestLogs: [...currentLogs, newLog]
        };
      }
      return debt;
    });

    setEditingDebts(updated);
    setSelectedDebtIds([]);
    setBulkInterestRate('');
  };

  const removeBulkInterest = () => {
    if (selectedDebtIds.length === 0) return;
    const updated = editingDebts.map((debt, i) => {
      const safeId = debt.id || debt.period || String(i);
      if (selectedDebtIds.includes(safeId)) {
        return {
          ...debt,
          interestRate: 0,
          interestAmount: 0,
          total: Number(debt.baseAmount.toFixed(2)),
          interestLogs: []
        };
      }
      return debt;
    });
    setEditingDebts(updated);
    setSelectedDebtIds([]);
  };

  const saveDebts = async () => {
    if (!selectedUnit) return;
    setIsSaving(true);
    try {
      // Se guardan los intereses aplicados para que queden reflejados en el PDF y el Kárdex
      const cleanDebts = editingDebts.map(d => ({
        id: d.id,
        period: d.period || '',
        baseAmount: Number(d.baseAmount) || 0,
        paidAmount: Number(d.paidAmount) || 0,
        interestRate: Number(d.interestRate) || 0,
        interestAmount: Number(d.interestAmount) || 0,
        total: Number(d.total) || 0,
        createdAt: d.createdAt || new Date().toISOString(),
        interestLogs: d.interestLogs || []
      }));

      await onUpdateUnit(selectedUnit.id, { debts: cleanDebts });
      alert("¡Guardado exitoso!\n\nLos intereses se han guardado y quedarán reflejados en el detalle y en el PDF.");

      setSelectedUnit({ ...selectedUnit, debts: cleanDebts });
      setEditingDebts(cleanDebts);
      if (setUnits) {
        setUnits(prev => prev.map(u => u.id === selectedUnit.id ? { ...u, debts: cleanDebts } : u));
      }
    } catch (error) {
      alert("Error al guardar el historial de deuda.");
    } finally {
      setIsSaving(false);
    }
  };

  // --- DESCARGAR PLANTILLA EXCEL ---
  const handleDownloadBlankTemplate = () => {
    const templateData = [
      {
        "Unidad": "1A",
        "Periodo": "Enero 2024",
        "MontoBase": 45000,
        "InteresAcumulado": 4500
      },
      {
        "Unidad": "1A",
        "Periodo": "Febrero 2024",
        "MontoBase": 48000,
        "InteresAcumulado": 2400
      },
      {
        "Unidad": "2B",
        "Periodo": "Marzo 2024",
        "MontoBase": 52000,
        "InteresAcumulado": 0
      }
    ];

    const worksheet = XLSX.utils.json_to_sheet(templateData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Deudas");
    worksheet['!cols'] = [{ wch: 15 }, { wch: 20 }, { wch: 18 }, { wch: 20 }];
    XLSX.writeFile(workbook, "plantilla_deudas_historicas.xlsx");
  };

  // --- IMPORTACIÓN MASIVA EXCEL (SOPORTA PLANILLA MULTI-HOJA "DEUDA ..." Y PLANTILLA SIMPLE) ---
  const handleExcelFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const buffer = evt.target?.result;
        if (!buffer) {
          alert("No se pudo leer el contenido del archivo Excel.");
          return;
        }
        const data = new Uint8Array(buffer as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const parsed = parseDebtWorkbook(workbook, units);

        if (parsed.groups.length === 0) {
          alert(
            "No se encontraron deudas válidas para importar.\n\n" +
            "Asegurate de subir tu planilla con hojas 'DEUDA Depto X' (columnas A-F) o la plantilla simple (Unidad, Periodo, MontoBase, InteresAcumulado)."
          );
          return;
        }

        const initialAssignments: Record<string, string> = {};
        parsed.groups.forEach(g => {
          initialAssignments[g.groupKey] = g.matchedUnitId || '';
        });

        setParsedWorkbook(parsed);
        setUnitAssignments(initialAssignments);
        setImportMode('REPLACE');
        setClearOtherUnits(parsed.format === 'MULTI_SHEET_DEUDA');
        setResetInitialBalance(true);
        setExpandedGroupKey(null);
        setIsImportModalOpen(true);
      } catch (err) {
        console.error("Error al procesar el archivo Excel:", err);
        alert("Ocurrió un error al leer el archivo Excel. Verifica que tenga un formato válido (.xlsx).");
      } finally {
        if (e.target) e.target.value = '';
      }
    };

    reader.readAsArrayBuffer(file);
  };

  // Resumen reactivo de la importación según las asignaciones manuales/automáticas y checkboxes
  const resolvedImport = useMemo(() => {
    if (!parsedWorkbook) return null;

    const mergedByUnitId = new Map<string, {
      unit: Unit;
      newDebts: DebtItem[];
      subtotalBase: number;
      subtotalInterest: number;
      subtotalDebt: number;
      sourceLabels: string[];
    }>();

    const unassignedGroups: ParsedUnitGroup[] = [];

    parsedWorkbook.groups.forEach(group => {
      const assignedId = unitAssignments[group.groupKey] || '';
      const unit = units.find(u => u.id === assignedId);
      if (!unit) {
        unassignedGroups.push(group);
        return;
      }

      if (!mergedByUnitId.has(unit.id)) {
        mergedByUnitId.set(unit.id, {
          unit,
          newDebts: [],
          subtotalBase: 0,
          subtotalInterest: 0,
          subtotalDebt: 0,
          sourceLabels: [],
        });
      }
      const entry = mergedByUnitId.get(unit.id)!;
      entry.newDebts.push(...group.newDebts);
      entry.subtotalBase = Number((entry.subtotalBase + group.subtotalBase).toFixed(2));
      entry.subtotalInterest = Number((entry.subtotalInterest + group.subtotalInterest).toFixed(2));
      entry.subtotalDebt = Number((entry.subtotalDebt + group.subtotalDebt).toFixed(2));
      entry.sourceLabels.push(group.sourceSheetName);
    });

    const assignedEntries = Array.from(mergedByUnitId.values());
    const validPeriodsCount = assignedEntries.reduce((sum, e) => sum + e.newDebts.length, 0);
    const totalBaseAmount = Number(assignedEntries.reduce((sum, e) => sum + e.subtotalBase, 0).toFixed(2));
    const totalInterestAmount = Number(assignedEntries.reduce((sum, e) => sum + e.subtotalInterest, 0).toFixed(2));
    const totalDebtAmount = Number(assignedEntries.reduce((sum, e) => sum + e.subtotalDebt, 0).toFixed(2));

    // Unidades que NO figuran en el Excel y actualmente tienen deuda o saldo inicial en Firebase
    const nonExcelUnitsWithStaleDebt = units.filter(u => {
      if (mergedByUnitId.has(u.id)) return false;
      const existingTotal = (u.debts || []).reduce((s, d) => s + (d.total || 0), 0) + (u.initialBalance || 0);
      return (u.debts && u.debts.length > 0) || existingTotal > 0;
    });

    const unitsToZero = importMode === 'REPLACE' && clearOtherUnits ? nonExcelUnitsWithStaleDebt : [];

    return {
      assignedEntries,
      unassignedGroups,
      validPeriodsCount,
      totalBaseAmount,
      totalInterestAmount,
      totalDebtAmount,
      nonExcelUnitsWithStaleDebt,
      unitsToZero,
    };
  }, [parsedWorkbook, unitAssignments, units, importMode, clearOtherUnits]);

  const handleConfirmImport = async () => {
    if (!parsedWorkbook || !resolvedImport || !consortium) return;

    if (resolvedImport.assignedEntries.length === 0 && resolvedImport.unitsToZero.length === 0) {
      alert("Asigná al menos una unidad para poder importar las deudas.");
      return;
    }

    setIsImportingToFirebase(true);

    try {
      const finalUpdates: { unitId: string; debts: DebtItem[]; initialBalance?: number }[] =
        resolvedImport.assignedEntries.map(entry => {
          const existingDebts = entry.unit.debts || [];
          const finalDebts = importMode === 'REPLACE'
            ? entry.newDebts
            : [...existingDebts, ...entry.newDebts];
          const updateObj: { unitId: string; debts: DebtItem[]; initialBalance?: number } = {
            unitId: entry.unit.id,
            debts: finalDebts,
          };
          if (importMode === 'REPLACE' && resetInitialBalance) {
            updateObj.initialBalance = 0;
          }
          return updateObj;
        });

      // Limpiar a $0 las demás unidades si está activa la opción en modo Saneamiento
      resolvedImport.unitsToZero.forEach(u => {
        finalUpdates.push({
          unitId: u.id,
          debts: [],
          initialBalance: 0,
        });
      });

      await importDebtsBatch(consortium.id, finalUpdates);

      const updatesMap = new Map(finalUpdates.map(up => [up.unitId, up]));

      // Actualizar estado en memoria e invalidar caché de React Query
      if (setUnits) {
        setUnits(prevUnits => prevUnits.map(u => {
          const match = updatesMap.get(u.id);
          if (!match) return u;
          return {
            ...u,
            debts: match.debts,
            initialBalance: match.initialBalance !== undefined ? match.initialBalance : u.initialBalance,
          };
        }));
      }

      if (selectedUnit) {
        const match = updatesMap.get(selectedUnit.id);
        if (match) {
          setSelectedUnit({
            ...selectedUnit,
            debts: match.debts,
            initialBalance: match.initialBalance !== undefined ? match.initialBalance : selectedUnit.initialBalance,
          });
          setEditingDebts(match.debts);
        }
      }

      await queryClient.invalidateQueries({ queryKey: ['units', consortium.id] });

      setIsImportModalOpen(false);
      const zeroMsg = resolvedImport.unitsToZero.length > 0
        ? `\n• Se pusieron en $0 (Al día) ${resolvedImport.unitsToZero.length} unidad(es) que no figuraban con deuda en el Excel.`
        : '';
      const alertMsg = importMode === 'REPLACE'
        ? `¡Saneamiento exitoso!\n\n• Se reemplazó la deuda de ${resolvedImport.assignedEntries.length} unidad(es) (${resolvedImport.validPeriodsCount} períodos) por un total de ${formatCurrency(resolvedImport.totalDebtAmount)}.${zeroMsg}`
        : `¡Importación exitosa!\n\n• Se anexaron ${resolvedImport.validPeriodsCount} períodos de deuda a ${resolvedImport.assignedEntries.length} unidad(es) por un total de ${formatCurrency(resolvedImport.totalDebtAmount)}.`;

      alert(alertMsg);
      setParsedWorkbook(null);
      setUnitAssignments({});
    } catch (error) {
      console.error("Error al guardar en Firebase:", error);
      alert("Error al guardar la importación en Firebase. Revisa tu conexión a internet.");
    } finally {
      setIsImportingToFirebase(false);
    }
  };

  const exportPDF = () => {
    if (!selectedUnit) return;
    const tempUnit = { ...selectedUnit, debts: editingDebts };
    generateDebtDetailPDF(tempUnit, consortium);
  };

  const currentUnitDebt = getUnitDebt(selectedUnit);
  const realTimeHistoricalDebt = editingDebts.reduce((sum, d) => sum + d.total, 0) + (selectedUnit?.initialBalance || 0);
  const totalBaseDebt = editingDebts.reduce((sum, d) => sum + (d.baseAmount || 0), 0) + (selectedUnit?.initialBalance || 0);
  const totalInterestDebt = editingDebts.reduce((sum, d) => sum + (d.interestAmount || 0), 0);

  const filteredUnits = units.filter(u =>
    u.unitNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.ownerName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <AlertTriangle className="w-6 h-6 text-red-600" />
            Gestión de Deudas y Pendientes
          </h2>
          <p className="text-slate-500">Visualiza saldos pendientes del mes y administra la morosidad histórica.</p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={handleDownloadBlankTemplate}
            className="flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-colors border border-slate-200 shadow-sm"
            title="Descargar plantilla de Excel con formato de ejemplo"
          >
            <Download className="w-4 h-4 text-slate-600" />
            Plantilla Excel
          </button>
          
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-2 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-colors shadow-sm"
            title="Importar deudas desde tu planilla Excel (hojas DEUDA Depto X o plantilla simple)"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Importar Deudas (Excel)
          </button>

          <input
            type="file"
            ref={fileInputRef}
            onChange={handleExcelFileSelect}
            accept=".xlsx, .xls"
            className="hidden"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

        {/* LISTADO DE UNIDADES */}
        <div className="lg:col-span-1 bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col h-[700px]">
          <div className="p-4 border-b border-slate-100">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
              <input
                type="text"
                placeholder="Buscar unidad..."
                className="w-full pl-10 pr-4 py-2 bg-slate-50 border-none rounded-lg text-sm outline-none focus:ring-2 focus:ring-indigo-500"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>
          <div className="overflow-y-auto flex-1">
            {filteredUnits.map(unit => {
              const uDebtObj = getUnitDebt(unit);
              return (
                <button
                  key={unit.id}
                  onClick={() => handleSelectUnit(unit)}
                  className={`w-full p-4 flex items-center justify-between border-b border-slate-50 transition-colors ${selectedUnit?.id === unit.id ? 'bg-indigo-50 border-l-4 border-indigo-500' : 'hover:bg-slate-50 border-l-4 border-transparent'
                    }`}
                >
                  <div className="text-left flex-1">
                    <p className="font-bold text-slate-800">{unit.unitNumber}</p>
                    <p className="text-xs text-slate-500 truncate w-32">{unit.ownerName}</p>
                  </div>

                  <div className="text-right flex flex-col items-end gap-1 pr-2">
                    {uDebtObj.historical > 0 && (
                      <span className="text-[10px] font-bold text-red-700 bg-red-100 px-2 py-0.5 rounded border border-red-200 shadow-sm flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" /> {formatCurrency(uDebtObj.historical)}
                      </span>
                    )}
                    {uDebtObj.current > 0 && (
                      <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded border border-amber-200 shadow-sm flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {formatCurrency(uDebtObj.current)}
                      </span>
                    )}
                    {uDebtObj.total <= 0 && (
                      <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100">
                        Al día
                      </span>
                    )}
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-300" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-2">
          {selectedUnit ? (
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 flex flex-col h-[700px]">

              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Detalle: {selectedUnit.unitNumber}</h2>
                  <p className="text-sm text-slate-500">{selectedUnit.ownerName}</p>
                </div>

                <div className="flex gap-4 text-right">
                  {currentUnitDebt.current > 0 && (
                    <div className="bg-amber-50 px-3 py-2 rounded-lg border border-amber-100">
                      <p className="text-[10px] text-amber-600 uppercase font-bold tracking-wider">Mes Pendiente</p>
                      <p className="text-xl font-black text-amber-600">{formatCurrency(currentUnitDebt.current)}</p>
                    </div>
                  )}
                  <div className="bg-red-50 px-3 py-2 rounded-lg border border-red-100 text-right">
                    <p className="text-[10px] text-red-600 uppercase font-bold tracking-wider">Deuda Histórica</p>
                    <p className="text-xl font-black text-red-600">{formatCurrency(realTimeHistoricalDebt)}</p>
                    <p className="text-[10px] text-slate-500 font-medium">Base: {formatCurrency(totalBaseDebt)} | Int: {formatCurrency(totalInterestDebt)}</p>
                  </div>
                </div>
              </div>

              {currentUnitDebt.current > 0 && (
                <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-amber-800">
                    <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-sm">Saldo impago del mes actual detectado</p>
                      <p className="text-xs text-amber-700">Período {currentUnitDebt.pendingPeriod}: {formatCurrency(currentUnitDebt.current)}</p>
                    </div>
                  </div>
                  <button
                    onClick={addSuggestedDebt}
                    className="w-full sm:w-auto px-4 py-2 bg-white hover:bg-amber-100 text-amber-800 font-bold text-xs rounded-lg transition-colors border border-amber-300 shadow-sm"
                  >
                    + Pasar a Morosidad
                  </button>
                </div>
              )}

              {editingDebts.length > 0 && (
                <div className="mb-4 p-3 bg-indigo-50 border border-indigo-100 rounded-lg flex items-center gap-4 flex-wrap">
                  <div className="flex items-center gap-2">
                    <CheckSquare className="w-5 h-5 text-indigo-600" />
                    <span className="text-sm font-bold text-indigo-800">
                      {selectedDebtIds.length} seleccionados
                    </span>
                  </div>
                  <div className="h-6 w-px bg-indigo-200 mx-2 hidden sm:block"></div>
                  <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                    <span className="text-sm text-indigo-700">Aplicar interés:</span>
                    <input
                      type="number"
                      step="0.1"
                      placeholder="Ej: 7.3"
                      className="w-20 p-1.5 border border-indigo-200 rounded text-sm outline-none focus:border-indigo-500"
                      value={bulkInterestRate}
                      onChange={(e) => setBulkInterestRate(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                    <span className="text-sm font-bold text-indigo-700">%</span>
                    <button
                      onClick={applyBulkInterest}
                      disabled={selectedDebtIds.length === 0 || bulkInterestRate === ''}
                      className="ml-auto px-3 py-1.5 bg-indigo-600 text-white text-xs font-bold rounded hover:bg-indigo-700 disabled:opacity-50 transition-colors shadow-sm"
                    >
                      Aplicar Lote
                    </button>
                    <button
                      onClick={removeBulkInterest}
                      disabled={selectedDebtIds.length === 0}
                      className="px-3 py-1.5 bg-slate-200 text-slate-700 hover:bg-slate-300 text-xs font-bold rounded disabled:opacity-50 transition-colors shadow-sm"
                      title="Quitar intereses de los períodos seleccionados"
                    >
                      Quitar Interés
                    </button>
                  </div>
                </div>
              )}

              <div className="flex-1 overflow-y-auto pr-2 space-y-3 mb-6">
                <div className="grid grid-cols-12 gap-2 px-2 text-[10px] font-bold text-slate-400 uppercase items-center">
                  <div className="col-span-1 flex justify-center">
                    <input
                      type="checkbox"
                      checked={editingDebts.length > 0 && selectedDebtIds.length === editingDebts.length}
                      onChange={toggleSelectAll}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>
                  <div className="col-span-3">Período / Mes</div>
                  <div className="col-span-2">Monto Base</div>
                  <div className="col-span-2">% Int</div>
                  <div className="col-span-2">Interés $</div>
                  <div className="col-span-2 text-right">Subtotal</div>
                </div>

                {selectedUnit.initialBalance > 0 && (
                  <div className="grid grid-cols-12 gap-2 items-center p-3 rounded-lg bg-orange-50 border border-orange-200 text-orange-800">
                    <div className="col-span-1"></div>
                    <div className="col-span-3 font-bold text-sm">Saldo Inicial</div>
                    <div className="col-span-2 font-medium">{formatCurrency(selectedUnit.initialBalance)}</div>
                    <div className="col-span-2">-</div>
                    <div className="col-span-2">-</div>
                    <div className="col-span-2 text-right font-bold">{formatCurrency(selectedUnit.initialBalance)}</div>
                  </div>
                )}

                {editingDebts.length === 0 && selectedUnit.initialBalance === 0 && (
                  <div className="text-center py-12 bg-slate-50 rounded-lg border-2 border-dashed border-slate-200">
                    <p className="text-slate-400 font-medium">Esta unidad no registra deuda histórica.</p>
                  </div>
                )}

                {editingDebts.map((debt, index) => {
                  const safeId = debt.id || debt.period || String(index);
                  return (
                    <div key={safeId} className={`grid grid-cols-12 gap-2 items-center p-2 rounded-lg group border transition-colors ${selectedDebtIds.includes(safeId) ? 'bg-indigo-50/50 border-indigo-200' : 'bg-slate-50 border-slate-100'}`}>
                      <div className="col-span-1 flex justify-center">
                        <input
                          type="checkbox"
                          checked={selectedDebtIds.includes(safeId)}
                          onChange={() => toggleSelection(safeId)}
                          className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500 cursor-pointer"
                        />
                      </div>
                      <div className="col-span-3">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            placeholder="Ej: Marzo 2026"
                            className="w-full bg-white border border-slate-200 rounded text-sm p-2 outline-none focus:border-indigo-500"
                            value={debt.period}
                            onChange={(e) => updateDebtField(safeId, 'period', e.target.value)}
                          />
                          {debt.interestLogs && debt.interestLogs.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setViewingLogsDebt(debt)}
                              className="flex-shrink-0 p-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded border border-indigo-200 transition-colors"
                              title={`Ver ${debt.interestLogs.length} aplicaciones de interés histórico (Kárdex)`}
                            >
                              <Clock className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="col-span-2">
                        <div className="relative">
                          <span className="absolute left-2 top-2 text-slate-400 text-sm">$</span>
                          <input
                            type="number"
                            className="w-full pl-6 bg-white border border-slate-200 rounded text-sm p-2 outline-none focus:border-indigo-500"
                            value={debt.baseAmount === 0 ? '' : debt.baseAmount}
                            onChange={(e) => updateDebtField(safeId, 'baseAmount', e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="col-span-2">
                        <div className="relative">
                          <input
                            type="number"
                            step="0.1"
                            className="w-full pr-6 bg-white border border-slate-200 rounded text-sm p-2 outline-none focus:border-indigo-500"
                            value={debt.interestRate === 0 ? '' : debt.interestRate}
                            onChange={(e) => updateDebtField(safeId, 'interestRate', e.target.value)}
                          />
                          <span className="absolute right-2 top-2 text-slate-400 text-sm">%</span>
                        </div>
                      </div>
                      <div className="col-span-2">
                        <div className="relative">
                          <span className="absolute left-2 top-2 text-slate-400 text-sm">$</span>
                          <input
                            type="number"
                            step="0.01"
                            placeholder="0.00"
                            className="w-full pl-6 bg-white border border-slate-200 rounded text-sm p-2 outline-none focus:border-indigo-500"
                            value={debt.interestAmount === 0 ? '' : debt.interestAmount}
                            onChange={(e) => updateDebtField(safeId, 'interestAmount', e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="col-span-2 flex items-center justify-end gap-2">
                        <span className="text-sm font-bold text-slate-800">
                          {formatCurrency(debt.total)}
                        </span>
                        <button
                          onClick={() => removeDebtRow(safeId)}
                          className="p-1.5 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded transition-colors"
                          title="Eliminar fila"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}

                <div className="flex gap-2 mt-4">
                  <button
                    onClick={addDebtRow}
                    className="flex-1 py-3 border-2 border-dashed border-slate-200 rounded-lg text-slate-500 text-sm font-bold hover:bg-slate-50 hover:text-indigo-600 flex items-center justify-center gap-2 transition-colors"
                  >
                    <Plus className="w-4 h-4" /> Agregar Deuda Manual
                  </button>

                  {editingDebts.length > 0 && (
                    <button
                      onClick={clearAllDebts}
                      className="px-4 py-3 border-2 border-red-200 bg-red-50 rounded-lg text-red-600 text-sm font-bold hover:bg-red-100 flex items-center justify-center gap-2 transition-colors shadow-sm"
                      title="Borrar todas las deudas de la lista"
                    >
                      <Trash2 className="w-4 h-4" /> Vaciar Lista
                    </button>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 flex justify-end gap-3">
                <button
                  onClick={exportPDF}
                  className="flex items-center gap-2 px-6 py-3 border border-slate-300 text-slate-700 font-bold rounded-xl hover:bg-slate-50 transition-colors"
                >
                  <Download className="w-4 h-4" /> PDF Deuda
                </button>
                <button
                  onClick={saveDebts}
                  disabled={isSaving}
                  className="bg-indigo-600 text-white px-8 py-3 rounded-xl font-bold flex items-center justify-center gap-2 hover:bg-indigo-700 shadow-lg shadow-indigo-200 disabled:opacity-50 transition-all"
                >
                  <Save className="w-5 h-5" /> {isSaving ? 'Guardando...' : 'Guardar Sistema'}
                </button>
              </div>
            </div>
          ) : (
            <div className="h-[700px] flex flex-col items-center justify-center bg-white rounded-xl shadow-sm border border-slate-200 text-slate-400">
              <Users className="w-16 h-16 mb-4 opacity-20" />
              <p className="text-lg">Selecciona una unidad en el panel izquierdo</p>
              <p className="text-sm">Para administrar y visualizar sus saldos</p>
            </div>
          )}
        </div>
      </div>

      {/* MODAL KÁRDEX MATRICIAL: HISTORIAL EVOLUTIVO DE INTERESES */}
      {viewingLogsDebt && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-100 flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-lg">Historial Evolutivo de Intereses</h3>
                  <p className="text-xs text-slate-500">Período: <span className="font-bold text-slate-700">{viewingLogsDebt.period}</span> — Base: <span className="font-bold text-slate-700">{formatCurrency(viewingLogsDebt.baseAmount)}</span></p>
                </div>
              </div>
              <button 
                onClick={() => setViewingLogsDebt(null)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="my-4 overflow-y-auto flex-1 pr-1">
              <div className="bg-slate-50 rounded-xl p-3 mb-4 flex justify-between items-center text-xs text-slate-600 border border-slate-200">
                <span>Total Actual: <strong className="text-indigo-700 text-sm">{formatCurrency(viewingLogsDebt.total)}</strong></span>
                <span>Interés Acumulado: <strong className="text-amber-700 text-sm">{formatCurrency(viewingLogsDebt.interestAmount)}</strong></span>
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-12 text-[10px] font-bold text-slate-400 uppercase px-3 py-1">
                  <span className="col-span-4">Fecha</span>
                  <span className="col-span-2 text-center">Tasa</span>
                  <span className="col-span-3 text-right">Interés Aplicado</span>
                  <span className="col-span-3 text-right">Subtotal</span>
                </div>

                {(viewingLogsDebt.interestLogs || []).map((log, lIdx) => (
                  <div key={lIdx} className="grid grid-cols-12 items-center p-3 rounded-lg bg-white border border-slate-200 text-xs shadow-sm">
                    <div className="col-span-4 flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-700 flex items-center justify-center font-bold text-[10px]">{lIdx + 1}</span>
                      <span className="font-medium text-slate-700">
                        {log.dateApplied ? new Date(log.dateApplied).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '-'}
                      </span>
                    </div>
                    <div className="col-span-2 text-center font-bold text-indigo-600">
                      +{log.rate}%
                    </div>
                    <div className="col-span-3 text-right font-semibold text-amber-700">
                      +{formatCurrency(log.addedAmount)}
                    </div>
                    <div className="col-span-3 text-right font-bold text-slate-800">
                      {formatCurrency(log.currentTotal)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => setViewingLogsDebt(null)}
                className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL RESUMEN DE IMPORTACIÓN DE DEUDAS (EXCEL) */}
      {isImportModalOpen && parsedWorkbook && resolvedImport && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl border border-slate-100 flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-emerald-50 text-emerald-600 rounded-xl">
                  <FileSpreadsheet className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-black text-slate-800 text-xl">Resumen de Importación de Deudas</h3>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                      parsedWorkbook.format === 'MULTI_SHEET_DEUDA'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-indigo-100 text-indigo-800'
                    }`}>
                      {parsedWorkbook.format === 'MULTI_SHEET_DEUDA'
                        ? `Planilla Multi-Hoja (${parsedWorkbook.detectedSheets.length} hojas DEUDA)`
                        : 'Plantilla Simple'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Revisá las unidades detectadas y sus períodos antes de actualizar Firebase.
                  </p>
                </div>
              </div>
              <button 
                onClick={() => { setIsImportModalOpen(false); setParsedWorkbook(null); }}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="my-4 overflow-y-auto flex-1 pr-1 space-y-4">
              {/* Tarjetas de métricas */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">UF con Deuda</p>
                  <p className="text-lg font-black text-slate-800">{resolvedImport.assignedEntries.length}</p>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Períodos</p>
                  <p className="text-lg font-black text-indigo-600">{resolvedImport.validPeriodsCount}</p>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Capital Base</p>
                  <p className="text-base font-black text-slate-700">{formatCurrency(resolvedImport.totalBaseAmount)}</p>
                </div>
                <div className="bg-red-50 p-3 rounded-xl border border-red-200">
                  <p className="text-[10px] text-red-600 uppercase font-bold tracking-wider">Deuda Total</p>
                  <p className="text-base font-black text-red-700">{formatCurrency(resolvedImport.totalDebtAmount)}</p>
                </div>
              </div>

              {/* Advertencia de hojas/unidades sin asignar */}
              {resolvedImport.unassignedGroups.length > 0 && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      Hay {resolvedImport.unassignedGroups.length} hoja(s)/grupo(s) sin vincular automáticamente.
                    </p>
                    <p className="text-[11px] text-amber-800 mt-0.5">
                      Elegí la unidad funcional correspondiente en el desplegable de abajo para incluirla, o dejala sin asignar para omitirla.
                    </p>
                  </div>
                </div>
              )}

              {/* Advertencia de filas ignoradas */}
              {parsedWorkbook.ignoredRows.length > 0 && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-2">
                  <div className="flex items-center gap-2 font-bold text-amber-900">
                    <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                    <span>Se omitirán {parsedWorkbook.ignoredRows.length} fila(s) con datos incompletos:</span>
                  </div>
                  <div className="max-h-24 overflow-y-auto pl-6 space-y-1 text-[11px]">
                    {parsedWorkbook.ignoredRows.map((ign, idx) => (
                      <p key={idx}>
                        • [{ign.sheetName}] Fila {ign.rowNumber} ({ign.unitNumber}): {ign.errorMessage}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {/* Selector de modo: Saneamiento vs Anexo */}
              <div className="p-4 bg-indigo-50/50 rounded-xl border border-indigo-100 space-y-3">
                <p className="text-xs font-bold text-indigo-900">Modo de actualización en la plataforma:</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className={`p-3 rounded-lg border cursor-pointer transition-all flex items-start gap-2.5 ${importMode === 'REPLACE' ? 'bg-white border-indigo-500 shadow-sm ring-1 ring-indigo-500' : 'bg-slate-50/60 border-slate-200 hover:bg-white'}`}>
                    <input
                      type="radio"
                      name="importMode"
                      value="REPLACE"
                      checked={importMode === 'REPLACE'}
                      onChange={() => setImportMode('REPLACE')}
                      className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                    />
                    <div>
                      <p className="text-xs font-bold text-slate-800">Reemplazar Historial (Saneamiento)</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">Sobrescribe las deudas actuales por los valores reales de tu Excel.</p>
                    </div>
                  </label>

                  <label className={`p-3 rounded-lg border cursor-pointer transition-all flex items-start gap-2.5 ${importMode === 'APPEND' ? 'bg-white border-indigo-500 shadow-sm ring-1 ring-indigo-500' : 'bg-slate-50/60 border-slate-200 hover:bg-white'}`}>
                    <input
                      type="radio"
                      name="importMode"
                      value="APPEND"
                      checked={importMode === 'APPEND'}
                      onChange={() => setImportMode('APPEND')}
                      className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                    />
                    <div>
                      <p className="text-xs font-bold text-slate-800">Anexar a Deudas Existentes</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">Conserva las deudas actuales y agrega las del Excel como períodos adicionales.</p>
                    </div>
                  </label>
                </div>

                {/* Opciones de saneamiento total en modo REPLACE */}
                {importMode === 'REPLACE' && (
                  <div className="pt-2 border-t border-indigo-100 space-y-2">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={clearOtherUnits}
                        onChange={(e) => setClearOtherUnits(e.target.checked)}
                        className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <div className="text-xs">
                        <span className="font-bold text-slate-800">
                          Poner en $0 (Al día) a las demás unidades que NO tienen deuda en este Excel
                        </span>
                        {resolvedImport.nonExcelUnitsWithStaleDebt.length > 0 ? (
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Se limpiará la deuda desactualizada de {resolvedImport.nonExcelUnitsWithStaleDebt.length} unidad(es):{' '}
                            <span className="font-semibold text-slate-800">
                              {resolvedImport.nonExcelUnitsWithStaleDebt.map(u => `UF ${u.unitNumber}`).join(', ')}
                            </span>.
                          </p>
                        ) : (
                          <p className="text-[11px] text-emerald-700 mt-0.5">
                            Las demás unidades del consorcio ya se encuentran en $0.
                          </p>
                        )}
                      </div>
                    </label>

                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={resetInitialBalance}
                        onChange={(e) => setResetInitialBalance(e.target.checked)}
                        className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                      />
                      <div className="text-xs">
                        <span className="font-bold text-slate-800">
                          Limpiar "Saldo Inicial" previo en las unidades importadas
                        </span>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Recomendado para evitar que un saldo inicial viejo se sume dos veces al desglose del Excel.
                        </p>
                      </div>
                    </label>
                  </div>
                )}
              </div>

              {/* Vista previa de unidades/hojas detectadas con selector de vinculación y desglose expandible */}
              <div>
                <p className="text-xs font-bold text-slate-700 mb-2">
                  Detalle de Hojas / Unidades Detectadas ({parsedWorkbook.groups.length}) — hacé clic en una fila para ver sus períodos:
                </p>
                <div className="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {parsedWorkbook.groups.map(group => {
                    const assignedId = unitAssignments[group.groupKey] || '';
                    const matchedUnit = units.find(u => u.id === assignedId);
                    const isExpanded = expandedGroupKey === group.groupKey;

                    return (
                      <div key={group.groupKey} className={`${!matchedUnit ? 'bg-amber-50/40' : 'bg-white'}`}>
                        <div className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50 transition-colors">
                          <div className="flex items-start gap-2 min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => setExpandedGroupKey(isExpanded ? null : group.groupKey)}
                              className="mt-0.5 p-0.5 text-slate-400 hover:text-indigo-600 rounded"
                              title="Ver detalle de períodos"
                            >
                              {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </button>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-slate-800">
                                  {parsedWorkbook.format === 'MULTI_SHEET_DEUDA'
                                    ? `Hoja "${group.sourceSheetName}"`
                                    : `Excel: "${group.sourceUnitLabel}"`}
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                  {group.newDebts.length} período(s)
                                </span>
                              </div>
                              <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                                <span className="text-[11px] text-slate-500">Vincular a:</span>
                                <select
                                  value={assignedId}
                                  onChange={(e) => setUnitAssignments(prev => ({ ...prev, [group.groupKey]: e.target.value }))}
                                  className={`text-xs font-bold rounded-lg px-2 py-1 border outline-none focus:ring-2 focus:ring-indigo-500 ${
                                    matchedUnit
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                      : 'bg-amber-50 border-amber-400 text-amber-900'
                                  }`}
                                >
                                  <option value="">-- Omitir (No importar) --</option>
                                  {units.map(u => (
                                    <option key={u.id} value={u.id}>
                                      UF {u.unitNumber} — {u.ownerName}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              {group.summaryDiscrepancyNote && (
                                <p className="text-[10px] text-indigo-700 bg-indigo-50 border border-indigo-100 rounded px-2 py-1 mt-1.5 flex items-start gap-1.5">
                                  <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-indigo-500" />
                                  <span>{group.summaryDiscrepancyNote}</span>
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="text-right shrink-0 pl-6 sm:pl-0">
                            <p className="font-black text-slate-900 text-sm">{formatCurrency(group.subtotalDebt)}</p>
                            <p className="text-[10px] text-slate-500">
                              Base: {formatCurrency(group.subtotalBase)} | Mora: {formatCurrency(group.subtotalInterest)}
                            </p>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-4 pb-3 pt-1 bg-slate-50 border-t border-slate-100">
                            <table className="w-full text-[11px]">
                              <thead className="text-slate-400 uppercase border-b border-slate-200">
                                <tr>
                                  <th className="py-1 text-left">Período</th>
                                  <th className="py-1 text-right">Base</th>
                                  <th className="py-1 text-right">Interés (%)</th>
                                  <th className="py-1 text-right">Total</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/60">
                                {group.newDebts.map(d => (
                                  <tr key={d.id}>
                                    <td className="py-1 font-medium text-slate-700 capitalize">{d.period}</td>
                                    <td className="py-1 text-right text-slate-600">{formatCurrency(d.baseAmount)}</td>
                                    <td className="py-1 text-right text-amber-700">
                                      {formatCurrency(d.interestAmount)} ({d.interestRate}%)
                                    </td>
                                    <td className="py-1 text-right font-bold text-slate-900">{formatCurrency(d.total)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3 flex-wrap">
              <div className="text-[11px] text-slate-500">
                {resolvedImport.unitsToZero.length > 0 && (
                  <span>
                    Se actualizarán <strong>{resolvedImport.assignedEntries.length}</strong> UF con deuda y se pondrán en $0{' '}
                    <strong>{resolvedImport.unitsToZero.length}</strong> UF al día.
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => { setIsImportModalOpen(false); setParsedWorkbook(null); }}
                  disabled={isImportingToFirebase}
                  className="px-5 py-2.5 text-slate-600 font-bold hover:bg-slate-100 rounded-xl transition-colors text-xs"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleConfirmImport}
                  disabled={isImportingToFirebase || (resolvedImport.assignedEntries.length === 0 && resolvedImport.unitsToZero.length === 0)}
                  className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-md transition-all flex items-center gap-2 text-xs disabled:opacity-50"
                >
                  {isImportingToFirebase ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Guardando en Firebase...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      Confirmar e Importar ({resolvedImport.validPeriodsCount} períodos)
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DebtorsView;