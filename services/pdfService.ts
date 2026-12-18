import { getLocalIsoDate, formatLocalDate } from '../utils/dateUtils';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { SettlementRecord, Unit, Consortium, Payment, ConsortiumSettings, DebtItem } from '../types';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';

// --- UTILIDADES ---

const formatCurrency = (amount: number) => {
  return new Intl.NumberFormat('es-AR', { 
      style: 'currency', 
      currency: 'ARS', 
      minimumFractionDigits: 2, 
      maximumFractionDigits: 2 
  }).format(amount || 0);
};

export const formatDate = (isoString: string) => {
    if (!isoString) return '';
    let dateStr = isoString;
    if (dateStr.length === 10) {
        dateStr += 'T12:00:00Z';
    }
    const d = new Date(dateStr);
    return format(d, 'dd/MM/yyyy', { locale: es });
};

// PALETA DE COLORES CORPORATIVA
const THEME = {
    primary: [30, 58, 138] as [number, number, number],   // Azul Institucional
    secondary: [71, 85, 105] as [number, number, number], // Gris Pizarra
    stripe: [241, 245, 249] as [number, number, number],  // Fondo cebra tablas
    border: [203, 213, 225] as [number, number, number],  // Bordes
    text: [30, 41, 59] as [number, number, number]        // Texto principal
};

// --- HELPERS DE DIBUJO ---

function drawHeader(doc: jsPDF, consortium: Consortium, title: string, settlement: SettlementRecord) {
    const pageWidth = doc.internal.pageSize.width;
    
    // Fondo azul superior
    doc.setFillColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
    doc.rect(0, 0, pageWidth, 38, 'F');
    doc.setTextColor(255, 255, 255);
    
    const nameStr = (consortium.name || "CONSORCIO").toUpperCase();
    const leftX = consortium.image ? 42 : 14;
    if (consortium.image) {
        try { doc.addImage(consortium.image, 'JPEG', 14, 8, 22, 22); } catch (e) { }
    }

    // Ajustar tamaño de fuente dinámicamente para evitar superposición con el título derecho
    const nameFontSize = nameStr.length > 26 ? 13.5 : nameStr.length > 20 ? 15.5 : 17;
    doc.setFontSize(nameFontSize);
    doc.setFont("helvetica", "bold");
    doc.text(nameStr, leftX, 16, { maxWidth: pageWidth - leftX - 72 });

    doc.setFontSize(9.5);
    doc.setFont("helvetica", "normal");
    doc.text(consortium.address || "", leftX, 23, { maxWidth: pageWidth - leftX - 72 });

    if (consortium.cuit) {
        doc.text(`CUIT: ${consortium.cuit}`, leftX, 29);
    }

    // Título a la derecha
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    doc.text(title, pageWidth - 14, 16, { align: 'right' });
    
    doc.setFontSize(10);
    doc.setFont("helvetica", "normal");
    doc.text(`Período: ${(settlement.month || '-').toUpperCase()}`, pageWidth - 14, 24, { align: 'right' });
}

function drawFooter(doc: jsPDF, settlement: SettlementRecord, pageWidth: number, yPos: number) {
    doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]); 
    doc.line(14, yPos, pageWidth - 14, yPos); 
    yPos += 8;
    
    doc.setFontSize(10); 
    doc.setFont("helvetica", "bold"); 
    doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
    doc.text("VENCIMIENTOS:", 14, yPos);
    
    doc.setFont("helvetica", "normal"); 
    doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
    
    const vto1 = settlement.firstExpirationDate ? formatDate(settlement.firstExpirationDate) : '-';
    const vto2 = settlement.secondExpirationDate ? formatDate(settlement.secondExpirationDate) : '-';
    
    doc.text(`1° Vencimiento: ${vto1}`, 50, yPos); 
    doc.text(`2° Vencimiento: ${vto2}`, 110, yPos);
    
    if (settlement.couponMessage) {
        yPos += 8; 
        doc.setFontSize(9); 
        doc.setFont("helvetica", "italic"); 
        doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
        doc.text(`Aviso: ${settlement.couponMessage}`, 14, yPos, { maxWidth: pageWidth - 28 });
    }
}

function addPageNumbers(doc: jsPDF) {
    const pageCount = doc.getNumberOfPages(); 
    const pageWidth = doc.internal.pageSize.width; 
    const pageHeight = doc.internal.pageSize.height;
    
    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i); 
        doc.setFontSize(8); 
        doc.setTextColor(150);
        doc.text(`Página ${i} de ${pageCount}`, pageWidth / 2, pageHeight - 8, { align: 'center' });
    }
}

// --- GENERADOR CUPÓN INDIVIDUAL ITEMIZADO (REDISEÑADO A 1 PÁGINA) ---


export const normalizePeriod = (str: string) => {
    return (str || '')
        .toLowerCase()
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/\bde\b/g, '')
        .replace(/\bdel\b/g, '')
        .replace(/\bborrador\b/g, '')
        .replace(/\bvista previa\b/g, '')
        .replace(/[-/]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
};

export const isCurrentPeriodDebt = (debtPeriod: string, settlementMonth: string) => {
    const p1 = normalizePeriod(debtPeriod);
    const p2 = normalizePeriod(settlementMonth);
    
    // Si coinciden los períodos normalizados
    if (p1 && p2 && p1 === p2) return true;

    // Si el settlementMonth dice BORRADOR o está vacío, comparamos contra el mes actual del sistema
    const currentSystemMonth = normalizePeriod(new Date().toLocaleString('es-AR', { month: 'long', year: 'numeric' }));
    if ((!p2 || (settlementMonth || '').toUpperCase().includes('BORRADOR')) && p1 === currentSystemMonth) {
        return true;
    }

    return false;
};

export interface CouponDebtPrintSelection {
    /** Si es false, NO se adjunta la hoja 2 de deuda (se imprime únicamente la liquidación mensual en 1 hoja). */
    includeDebt: boolean;
    /** Claves de los DebtItem seleccionados (generadas con getDebtSelectionKey). Si se omite con includeDebt=true, incluye todas las deudas previas. */
    selectedDebtKeys?: string[];
    /** Si se incluye el saldo inicial (unit.initialBalance > 0) en el anexo. Por defecto true cuando includeDebt=true. */
    includeInitialBalance?: boolean;
    /** Etiqueta opcional de destinatario en el anexo de Hoja 2 (ej: "Propietario", "Inquilino"). */
    recipientLabel?: string;
}

export const getDebtSelectionKey = (debt: DebtItem, index: number): string =>
    debt.id ? `id:${debt.id}` : `p:${debt.period || index}:${debt.baseAmount}:${index}`;

interface ResolvedDebtSelection {
    selectedPriorDebts: DebtItem[];
    includedInitialBalance: number;
    totalSelectedDebt: number;
    recipientLabel: string;
}

const resolveSelectedDebts = (
    unit: Unit,
    settlementMonth: string,
    debtOptions?: CouponDebtPrintSelection
): ResolvedDebtSelection => {
    const allPriorDebts = (unit.debts || []).filter(debt => !isCurrentPeriodDebt(debt.period, settlementMonth));
    const rawInitialBalance = Number(unit.initialBalance || 0) > 0 ? Number(Number(unit.initialBalance).toFixed(2)) : 0;

    if (debtOptions && !debtOptions.includeDebt) {
        return {
            selectedPriorDebts: [],
            includedInitialBalance: 0,
            totalSelectedDebt: 0,
            recipientLabel: ''
        };
    }

    let selectedPriorDebts: DebtItem[];
    if (debtOptions?.selectedDebtKeys) {
        const keySet = new Set(debtOptions.selectedDebtKeys);
        selectedPriorDebts = allPriorDebts.filter((debt, idx) => keySet.has(getDebtSelectionKey(debt, idx)));
    } else {
        selectedPriorDebts = allPriorDebts;
    }

    const includeInit = debtOptions ? debtOptions.includeInitialBalance !== false : true;
    const includedInitialBalance = includeInit ? rawInitialBalance : 0;

    let totalSelectedDebt = includedInitialBalance;
    selectedPriorDebts.forEach(debt => {
        totalSelectedDebt = Number((totalSelectedDebt + (debt.total || 0)).toFixed(2));
    });

    return {
        selectedPriorDebts,
        includedInitialBalance,
        totalSelectedDebt,
        recipientLabel: (debtOptions?.recipientLabel || '').trim()
    };
};

const drawDebtAnnexSection = (
    doc: jsPDF,
    settlement: SettlementRecord,
    unit: Unit,
    consortium: Consortium,
    settings: ConsortiumSettings,
    monthExpensesTotal: number | null,
    debtData: ResolvedDebtSelection
) => {
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const title = debtData.recipientLabel
        ? `ANEXO DE DEUDA — ${debtData.recipientLabel.toUpperCase()}`
        : "ANEXO: DETALLE DE DEUDA";

    drawHeader(doc, consortium, title, settlement);

    let anexoY = 42;

    // Ficha de unidad en la hoja del anexo
    doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
    doc.setFillColor(250, 250, 252);
    doc.roundedRect(14, anexoY, pageWidth - 28, 18, 2, 2, 'FD');

    doc.setFontSize(12.5);
    doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
    doc.setFont("helvetica", "bold");
    doc.text(`Unidad: ${unit.unitNumber || '-'}`, 20, anexoY + 7.5);

    doc.setFontSize(9);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
    doc.text(`Propietario: ${unit.ownerName || 'A designar'}`, 20, anexoY + 13.5);

    const itemsCount = debtData.selectedPriorDebts.length + (debtData.includedInitialBalance > 0 ? 1 : 0);
    if (debtData.recipientLabel) {
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(180, 83, 9);
        doc.text(`CORRESPONDIENTE A: ${debtData.recipientLabel.toUpperCase()}`, pageWidth - 20, anexoY + 7.5, { align: 'right' });
        doc.setFontSize(8);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
        doc.text(`Períodos incluidos: ${itemsCount}`, pageWidth - 20, anexoY + 13.5, { align: 'right' });
    } else {
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
        doc.text("DETALLE DE DEUDA ACUMULADA", pageWidth - 20, anexoY + 7.5, { align: 'right' });
        doc.setFont("helvetica", "normal");
        doc.text(`Períodos incluidos: ${itemsCount}`, pageWidth - 20, anexoY + 13.5, { align: 'right' });
    }

    anexoY += 23;

    const debtRows: any[][] = [];
    if (debtData.includedInitialBalance > 0) {
        debtRows.push(['Saldo Inicial / Deuda Previa', formatCurrency(debtData.includedInitialBalance), '-', formatCurrency(debtData.includedInitialBalance)]);
    }
    debtData.selectedPriorDebts.forEach(debt => {
        const interestDetail = debt.interestAmount > 0 ? `${formatCurrency(debt.interestAmount)} (${debt.interestRate}%)` : '-';
        debtRows.push([debt.period, formatCurrency(debt.baseAmount), interestDetail, formatCurrency(debt.total)]);
    });
    debtRows.push(['TOTAL DEUDA ACUMULADA', '', '', formatCurrency(debtData.totalSelectedDebt)]);

    autoTable(doc, {
        startY: anexoY,
        head: [['PERÍODO / CONCEPTO', 'IMPORTE BASE', 'INTERÉS', 'SUBTOTAL']],
        body: debtRows,
        theme: 'plain',
        headStyles: { fillColor: THEME.secondary, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
        bodyStyles: { fontSize: 8, textColor: THEME.text, cellPadding: 2.3 },
        columnStyles: {
            0: { cellWidth: 70 },
            1: { halign: 'right' },
            2: { halign: 'center' },
            3: { halign: 'right', fontStyle: 'bold' }
        },
        margin: { left: 14, right: 14 },
        alternateRowStyles: { fillColor: THEME.stripe },
        didParseCell: (data) => {
            if (data.row.index === debtRows.length - 1 && data.section === 'body') {
                data.cell.styles.fillColor = [254, 226, 226];
                data.cell.styles.textColor = [220, 38, 38];
                data.cell.styles.fontSize = 9.5;
            }
        }
    });

    // @ts-ignore
    let footerY = doc.lastAutoTable.finalY + 6;
    const showBank = settings.showBankDetailsOnCoupon !== false && Boolean(settings.bankCBU || settings.bankAlias || settings.bankName);
    const neededFooter = (monthExpensesTotal !== null ? 24 : 14) + (showBank ? 16 : 0);

    if (footerY + neededFooter > pageHeight - 14) {
        doc.addPage();
        footerY = 20;
    }

    // Caja resumen al pie de la hoja de deuda
    if (monthExpensesTotal !== null) {
        const combinedTotal = Number((monthExpensesTotal + debtData.totalSelectedDebt).toFixed(2));
        doc.setDrawColor(15, 23, 42);
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, footerY, pageWidth - 28, 21, 2, 2, 'FD');

        doc.setFontSize(8.5);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
        doc.text(`Cuota del Período (${(settlement.month || '-').toUpperCase()}) [Hoja 1]:`, 20, footerY + 6);
        doc.setFont("helvetica", "bold");
        doc.text(formatCurrency(monthExpensesTotal), pageWidth - 20, footerY + 6, { align: 'right' });

        doc.setFont("helvetica", "normal");
        doc.setTextColor(220, 38, 38);
        doc.text(`Deuda Acumulada Adjunta [Este Anexo]:`, 20, footerY + 11.5);
        doc.setFont("helvetica", "bold");
        doc.text(formatCurrency(debtData.totalSelectedDebt), pageWidth - 20, footerY + 11.5, { align: 'right' });

        doc.setDrawColor(203, 213, 225);
        doc.line(20, footerY + 13.5, pageWidth - 20, footerY + 13.5);

        doc.setFontSize(9.5);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(15, 23, 42);
        doc.text(`TOTAL GENERAL (Mes + Deuda Adjunta):`, 20, footerY + 18.5);
        doc.text(formatCurrency(combinedTotal), pageWidth - 20, footerY + 18.5, { align: 'right' });

        footerY += 25;
    }

    // Referencia bancaria compacta para que el anexo sea autosuficiente si se entrega por separado
    if (showBank) {
        doc.setDrawColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.setFillColor(241, 245, 249);
        doc.roundedRect(14, footerY, pageWidth - 28, 13, 1.5, 1.5, 'FD');

        doc.setFontSize(7.5);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.text("DATOS PARA TRANSFERENCIA BANCARIA", 20, footerY + 4.5);

        doc.setFont("helvetica", "normal");
        doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
        const bankLine = `Banco: ${settings.bankName || '-'}   |   CBU: ${settings.bankCBU || '-'}   |   Alias: ${(settings.bankAlias || '-').toUpperCase()}`;
        doc.text(bankLine, 20, footerY + 9.5, { maxWidth: pageWidth - 40 });
    }
};

const createCouponDoc = (
    settlement: SettlementRecord,
    unit: Unit,
    consortium: Consortium,
    settings: ConsortiumSettings,
    allUnitsData: Unit[],
    debtOptions?: CouponDebtPrintSelection
) => {
    const formattedPercentage = Number(unit.proratePercentage || 0).toFixed(4);
    const participatesInReserve = unit.contributesToReserve !== false && unit.isOccupied !== false;

    // --- PROCESAMIENTO Y SEPARACIÓN DE GASTOS (ORDINARIOS Y EXTRAORDINARIOS) ---
    const allExpenses = settlement.snapshotExpenses || [];
    
    // Deduplicar listado de unidades cargadas en memoria
    const cleanAllUnitsMap = new Map<string, Unit>();
    (allUnitsData || []).forEach(u => cleanAllUnitsMap.set(u.id, u));

    // Si quien descarga es un vecino (USER), allUnitsData solo contiene su(s) unidad(es) por privacidad.
    // Reconstruimos el padrón numérico del consorcio usando settlement.unitDetails para que Partes Iguales
    // y Prorrateo calculen exactamente sobre la totalidad real de unidades del edificio.
    interface RosterEntry { id: string; proratePercentage?: number; }
    let rosterUnits: RosterEntry[];
    const detailsList = settlement.unitDetails || [];

    if (detailsList.length > cleanAllUnitsMap.size) {
        const rosterMap = new Map<string, RosterEntry>();
        detailsList.forEach(d => {
            const loaded = cleanAllUnitsMap.get(d.unitId);
            rosterMap.set(d.unitId, {
                id: d.unitId,
                proratePercentage: d.proratePercentage !== undefined
                    ? Number(d.proratePercentage)
                    : (loaded ? Number(loaded.proratePercentage || 0) : undefined)
            });
        });
        if (!rosterMap.has(unit.id)) {
            rosterMap.set(unit.id, { id: unit.id, proratePercentage: Number(unit.proratePercentage || 0) });
        }
        rosterUnits = Array.from(rosterMap.values());
    } else {
        rosterUnits = Array.from(cleanAllUnitsMap.values()).map(u => ({
            id: u.id,
            proratePercentage: Number(u.proratePercentage || 0)
        }));
    }

    const currentUnitPercentage = detailsList.find(d => d.unitId === unit.id)?.proratePercentage !== undefined
        ? Number(detailsList.find(d => d.unitId === unit.id)!.proratePercentage)
        : Number(unit.proratePercentage || 0);

    let sumOrdinary = 0;
    let sumExtraordinary = 0;

    const ordinaryRows: any[][] = [];
    const extraordinaryRows: any[][] = [];
    const reserveCoveredRows: any[][] = [];

    allExpenses.forEach(exp => {
        // Si el gasto se pagó con el Fondo de Reserva, NO se cobra a los propietarios
        if (exp.distributionType === 'FROM_RESERVE') {
            const rowItem = [
                exp.description,
                formatCurrency(exp.amount),
                'Fondo Reserva (Sin Cargo)',
                formatCurrency(0)
            ];
            reserveCoveredRows.push(rowItem);
            return;
        }

        const hasSpecificUnits = Boolean(exp.affectedUnitIds && exp.affectedUnitIds.length > 0);
        if (hasSpecificUnits && !exp.affectedUnitIds!.includes(unit.id)) return; // No afecta a esta unidad

        const affectedUnits = hasSpecificUnits
            ? rosterUnits.filter(u => exp.affectedUnitIds!.includes(u.id))
            : rosterUnits;

        if (!hasSpecificUnits && !affectedUnits.some(u => u.id === unit.id)) return;
        
        let unitAmount = 0;
        let distributionLabel = '';

        if (exp.distributionType === 'EQUAL_PARTS') {
            const totalEqualCount = hasSpecificUnits
                ? (affectedUnits.length || exp.affectedUnitIds!.length || 1)
                : (affectedUnits.length || 1);
            unitAmount = Number((exp.amount / totalEqualCount).toFixed(2));
            distributionLabel = `Partes Iguales (${totalEqualCount} UF)`;
        } else {
            const allAffectedHaveProrate = affectedUnits.length > 0 && affectedUnits.every(u => u.proratePercentage !== undefined);
            const totalAffectedProrate = allAffectedHaveProrate
                ? (affectedUnits.reduce((sum, u) => sum + (Number(u.proratePercentage) || 0), 0) || 100)
                : 100;
            unitAmount = Number((exp.amount * (currentUnitPercentage / totalAffectedProrate)).toFixed(2));
            distributionLabel = !hasSpecificUnits || affectedUnits.length === rosterUnits.length
                ? `Prorrateo ${formattedPercentage}%` 
                : `Prorrateo Normalizado`;
        }

        const rowItem = [
            exp.description,
            formatCurrency(exp.amount),
            distributionLabel,
            formatCurrency(unitAmount)
        ];

        if (exp.category === 'Ordinary') {
            sumOrdinary = Number((sumOrdinary + unitAmount).toFixed(2));
            ordinaryRows.push(rowItem);
        } else {
            sumExtraordinary = Number((sumExtraordinary + unitAmount).toFixed(2));
            extraordinaryRows.push(rowItem);
        }
    });

    let reserveContributionForUnit = 0;
    if (participatesInReserve && (settings.monthlyReserveContributionPercentage || 0) > 0 && sumOrdinary > 0) {
        reserveContributionForUnit = Number(((sumOrdinary * settings.monthlyReserveContributionPercentage) / 100).toFixed(2));
    }

    const grossMonthTotal = Number((sumOrdinary + sumExtraordinary + reserveContributionForUnit).toFixed(2));
    const unitSettlementDetail = (settlement.unitDetails || []).find(d => d.unitId === unit.id);
    const creditApplied = unitSettlementDetail?.creditApplied !== undefined
        ? Number(unitSettlementDetail.creditApplied)
        : (settlement.id === 'preview' && (unit.creditBalance || 0) > 0
            ? Number(Math.min(grossMonthTotal, Number(unit.creditBalance || 0)).toFixed(2))
            : 0);

    const monthExpensesTotal = Number(Math.max(0, grossMonthTotal - creditApplied).toFixed(2));

    const interestRate = settings.interestRate || 0;
    const interestAmountMonth = Number(((monthExpensesTotal * interestRate) / 100).toFixed(2));
    const secondDueMonth = Number((monthExpensesTotal + interestAmountMonth).toFixed(2));
    const vto1 = settlement.firstExpirationDate ? formatDate(settlement.firstExpirationDate) : '-';
    const vto2 = settlement.secondExpirationDate ? formatDate(settlement.secondExpirationDate) : '-';
    const showBank = settings.showBankDetailsOnCoupon !== false && Boolean(settings.bankCBU || settings.bankAlias || settings.bankName);

    const estimatedRowsCount =
        ordinaryRows.length + (ordinaryRows.length > 0 ? 2 : 0) +
        extraordinaryRows.length + (extraordinaryRows.length > 0 ? 2 : 0) +
        (reserveContributionForUnit > 0 ? 3 : 0) +
        reserveCoveredRows.length + (reserveCoveredRows.length > 0 ? 2 : 0) +
        (creditApplied > 0 ? 1 : 0) + 1;

    const DENSITY_PRESETS = [
        { headerH: 32, cardH: 19, cardGap: 3.5, tableGap: 3.5, headFs: 8, bodyFs: 7.5, secFs: 8, totFs: 9, pad: 1.6, vtoH: 11.5, bankH: 14.5, cashH: 9.5, boxGap: 3.5, msgFs: 7.5 },
        { headerH: 27, cardH: 16, cardGap: 2.5, tableGap: 2.5, headFs: 7.3, bodyFs: 6.8, secFs: 7.3, totFs: 8.3, pad: 1.05, vtoH: 10, bankH: 13, cashH: 8.5, boxGap: 2.5, msgFs: 7 },
        { headerH: 24, cardH: 14, cardGap: 2, tableGap: 2, headFs: 6.6, bodyFs: 6.1, secFs: 6.6, totFs: 7.6, pad: 0.7, vtoH: 9, bankH: 12, cashH: 8, boxGap: 2, msgFs: 6.5 },
        { headerH: 21, cardH: 12.5, cardGap: 1.5, tableGap: 1.5, headFs: 5.9, bodyFs: 5.4, secFs: 5.9, totFs: 6.9, pad: 0.45, vtoH: 8, bankH: 11, cashH: 7.5, boxGap: 1.5, msgFs: 6 }
    ];

    const startLevel = estimatedRowsCount > 44 ? 3 : estimatedRowsCount > 32 ? 2 : estimatedRowsCount > 22 ? 1 : 0;

    // --- HOJA 1: LIQUIDACIÓN INDIVIDUAL DEL MES (GARANTIZADA EN 1 SOLA HOJA) ---
    const renderPageOne = (level: number): { doc: jsPDF; fitsOnePage: boolean } => {
        const cfg = DENSITY_PRESETS[level];
        const doc = new jsPDF();
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();

        // Encabezado institucional
        doc.setFillColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.rect(0, 0, pageWidth, cfg.headerH, 'F');
        doc.setTextColor(255, 255, 255);

        const imgSize = Math.min(20, cfg.headerH - 8);
        const leftX = consortium.image ? 14 + imgSize + 4 : 14;
        if (consortium.image) {
            try { doc.addImage(consortium.image, 'JPEG', 14, (cfg.headerH - imgSize) / 2, imgSize, imgSize); } catch (e) { }
        }

        const nameStr = (consortium.name || "CONSORCIO").toUpperCase();
        const baseNameFs = level >= 2 ? 13 : 15.5;
        const nameFs = nameStr.length > 26 ? baseNameFs - 2 : baseNameFs;
        doc.setFontSize(nameFs);
        doc.setFont("helvetica", "bold");
        doc.text(nameStr, leftX, cfg.headerH * 0.40, { maxWidth: pageWidth - leftX - 68 });

        doc.setFontSize(level >= 2 ? 7.8 : 8.8);
        doc.setFont("helvetica", "normal");
        doc.text(consortium.address || "", leftX, cfg.headerH * 0.62, { maxWidth: pageWidth - leftX - 68 });
        if (consortium.cuit) {
            doc.text(`CUIT: ${consortium.cuit}`, leftX, cfg.headerH * 0.82);
        }

        doc.setFontSize(level >= 2 ? 9.5 : 11);
        doc.setFont("helvetica", "bold");
        doc.text("CUPÓN DE PAGO INDIVIDUAL", pageWidth - 14, cfg.headerH * 0.44, { align: 'right' });

        doc.setFontSize(level >= 2 ? 8.5 : 9.8);
        doc.setFont("helvetica", "normal");
        doc.text(`Período: ${(settlement.month || '-').toUpperCase()}`, pageWidth - 14, cfg.headerH * 0.72, { align: 'right' });

        let y = cfg.headerH + cfg.cardGap;

        // Ficha de Unidad Funcional
        doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
        doc.setFillColor(250, 250, 252);
        doc.roundedRect(14, y, pageWidth - 28, cfg.cardH, 2, 2, 'FD');

        doc.setFontSize(level >= 2 ? 10.5 : 12.5);
        doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.setFont("helvetica", "bold");
        doc.text(`Unidad: ${unit.unitNumber || '-'}`, 20, y + cfg.cardH * 0.42);

        doc.setFontSize(level >= 2 ? 7.8 : 9);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
        doc.text(`Propietario: ${unit.ownerName || 'A designar'}`, 20, y + cfg.cardH * 0.78);

        if (unit.block) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(level >= 2 ? 7 : 8);
            doc.setTextColor(67, 56, 202);
            doc.text(`SECTOR: ${unit.block.toUpperCase()}`, 80, y + cfg.cardH * 0.42);
        }

        if (!participatesInReserve) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(level >= 2 ? 6.8 : 7.5);
            doc.setTextColor(180, 83, 9);
            doc.text(`[DESOCUPADO / EXENTO FONDO DE RESERVA]`, 80, y + cfg.cardH * 0.78);
        }

        doc.setFontSize(level >= 2 ? 7 : 8);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
        doc.text("PRORRATEO BASE", pageWidth - 20, y + cfg.cardH * 0.38, { align: 'right' });

        doc.setFontSize(level >= 2 ? 10 : 12);
        doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.setFont("helvetica", "bold");
        doc.text(`${formattedPercentage}%`, pageWidth - 20, y + cfg.cardH * 0.80, { align: 'right' });

        y += cfg.cardH + cfg.tableGap;

        // Filas de la liquidación mensual (SIN deuda acarreada: la deuda va en Hoja 2 separada si el admin la adjunta)
        const bodyRows: any[][] = [];

        if (ordinaryRows.length > 0) {
            bodyRows.push([
                { content: '1. GASTOS ORDINARIOS', colSpan: 4, styles: { fontStyle: 'bold', fillColor: [241, 245, 249], textColor: THEME.primary, fontSize: cfg.secFs } }
            ]);
            ordinaryRows.forEach(r => bodyRows.push(r));
            bodyRows.push([
                { content: 'SUBTOTAL EXPENSAS ORDINARIAS', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: THEME.primary } },
                { content: formatCurrency(sumOrdinary), styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: THEME.primary } }
            ]);
        }

        if (extraordinaryRows.length > 0) {
            bodyRows.push([
                { content: '2. GASTOS EXTRAORDINARIOS', colSpan: 4, styles: { fontStyle: 'bold', fillColor: [254, 243, 199], textColor: [180, 83, 9], fontSize: cfg.secFs } }
            ]);
            extraordinaryRows.forEach(r => bodyRows.push(r));
            bodyRows.push([
                { content: 'SUBTOTAL EXPENSAS EXTRAORDINARIAS', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [180, 83, 9] } },
                { content: formatCurrency(sumExtraordinary), styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [180, 83, 9] } }
            ]);
        }

        if (reserveContributionForUnit > 0) {
            bodyRows.push([
                { content: '3. FONDO DE RESERVA', colSpan: 4, styles: { fontStyle: 'bold', fillColor: [236, 253, 245], textColor: [4, 120, 87], fontSize: cfg.secFs } }
            ]);
            bodyRows.push([
                `Aporte Mensual (${settings.monthlyReserveContributionPercentage}% sobre Ordinarias)`,
                formatCurrency(sumOrdinary),
                `${settings.monthlyReserveContributionPercentage}% directo`,
                formatCurrency(reserveContributionForUnit)
            ]);
            bodyRows.push([
                { content: 'SUBTOTAL APORTE FONDO DE RESERVA', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [4, 120, 87] } },
                { content: formatCurrency(reserveContributionForUnit), styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [4, 120, 87] } }
            ]);
        }

        if (reserveCoveredRows.length > 0) {
            bodyRows.push([
                { content: '4. GASTOS CUBIERTOS CON FONDO DE RESERVA (Sin cargo para propietarios)', colSpan: 4, styles: { fontStyle: 'bold', fillColor: [243, 244, 246], textColor: [71, 85, 105], fontSize: cfg.secFs } }
            ]);
            reserveCoveredRows.forEach(r => bodyRows.push(r));
            bodyRows.push([
                { content: 'SUBTOTAL GASTOS CUBIERTOS POR RESERVA', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [71, 85, 105] } },
                { content: formatCurrency(0), styles: { fontStyle: 'bold', halign: 'right', fontSize: cfg.secFs, textColor: [71, 85, 105] } }
            ]);
        }

        if (creditApplied > 0) {
            bodyRows.push([
                { content: '(-) SALDO A FAVOR APLICADO (Pago a cuenta anterior)', colSpan: 3, styles: { fontStyle: 'bold', fontSize: cfg.secFs, halign: 'right', textColor: [4, 120, 87], fillColor: [236, 253, 245] } },
                { content: `-${formatCurrency(creditApplied)}`, styles: { fontStyle: 'bold', fontSize: cfg.secFs, halign: 'right', textColor: [4, 120, 87], fillColor: [236, 253, 245] } }
            ]);
        }

        bodyRows.push([
            { content: 'TOTAL A PAGAR DEL MES (Ord. + Ext. + F. Reserva)', colSpan: 3, styles: { fontStyle: 'bold', fontSize: cfg.totFs, halign: 'right', textColor: [255, 255, 255], fillColor: THEME.primary } },
            { content: formatCurrency(monthExpensesTotal), styles: { fontStyle: 'bold', fontSize: cfg.totFs, halign: 'right', textColor: [255, 255, 255], fillColor: THEME.primary } }
        ]);

        autoTable(doc, {
            startY: y,
            head: [['DESCRIPCIÓN DEL CONCEPTO', 'TOTAL GENERAL', 'MÉTODO / %', 'TU CUOTA']],
            body: bodyRows,
            theme: 'plain',
            headStyles: { fillColor: THEME.secondary, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: cfg.headFs, cellPadding: cfg.pad },
            bodyStyles: { fontSize: cfg.bodyFs, textColor: THEME.text, cellPadding: cfg.pad },
            columnStyles: {
                0: { cellWidth: 80 },
                1: { cellWidth: 30, halign: 'right' },
                2: { cellWidth: 32, halign: 'center' },
                3: { cellWidth: 40, halign: 'right', fontStyle: 'bold' }
            },
            margin: { left: 14, right: 14, bottom: 12 },
            alternateRowStyles: { fillColor: THEME.stripe }
        });

        // @ts-ignore
        let footerY = doc.lastAutoTable.finalY + cfg.boxGap;

        // Calcular altura necesaria para vencimientos + datos bancarios + aviso
        doc.setFontSize(cfg.msgFs);
        const msgLines = settlement.couponMessage
            ? doc.splitTextToSize(`Aviso: ${settlement.couponMessage}`, pageWidth - 28)
            : [];
        const msgHeight = msgLines.length > 0 ? msgLines.length * (cfg.msgFs * 0.45) + 3 : 0;
        const payBoxH = showBank ? cfg.bankH : cfg.cashH;
        const neededHeight = cfg.vtoH + cfg.boxGap + payBoxH + msgHeight;

        const fitsOnePage = doc.getNumberOfPages() === 1 && footerY + neededHeight <= pageHeight - 11;

        // Si en el último nivel todavía quedara muy justo, compactamos los bloques del pie al espacio disponible en Página 1
        if (doc.getNumberOfPages() === 1 && !fitsOnePage && level === DENSITY_PRESETS.length - 1) {
            footerY = Math.min(footerY, pageHeight - 11 - neededHeight);
        }

        // Cuadro de Vencimientos (Exclusivo de la cuota del mes)
        doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, footerY, pageWidth - 28, cfg.vtoH, 1.5, 1.5, 'FD');

        doc.setFontSize(level >= 2 ? 7.8 : 8.5);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
        doc.text(`1° VTO (${vto1}):`, 20, footerY + cfg.vtoH * 0.64);
        doc.setFontSize(level >= 2 ? 8.5 : 9.5);
        doc.text(`${formatCurrency(monthExpensesTotal)}`, 60, footerY + cfg.vtoH * 0.64);

        if (interestRate > 0) {
            doc.setFontSize(level >= 2 ? 7.5 : 8);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
            doc.text(`2° VTO (${vto2}) [+${interestRate}%]: ${formatCurrency(secondDueMonth)}`, pageWidth - 20, footerY + cfg.vtoH * 0.64, { align: 'right' });
        }

        footerY += cfg.vtoH + cfg.boxGap;

        // Caja de Modalidad de Pago
        if (showBank) {
            doc.setDrawColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
            doc.setFillColor(241, 245, 249);
            doc.roundedRect(14, footerY, pageWidth - 28, cfg.bankH, 1.5, 1.5, 'FD');

            doc.setFontSize(level >= 2 ? 7 : 8);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
            doc.text("DATOS PARA TRANSFERENCIA BANCARIA", 20, footerY + cfg.bankH * 0.30);

            doc.setFontSize(level >= 2 ? 6.8 : 7.5);
            doc.setFont("helvetica", "normal");
            doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
            const holderPart = settings.bankHolder ? `   |   Titular: ${settings.bankHolder}` : '';
            const cuitPart = settings.bankCuit ? `   |   CUIT: ${settings.bankCuit}` : '';
            doc.text(`Banco: ${settings.bankName || '-'}${holderPart}${cuitPart}`, 20, footerY + cfg.bankH * 0.60);
            doc.setFont("helvetica", "bold");
            doc.text(`CBU: ${settings.bankCBU || '-'}   |   Alias: ${(settings.bankAlias || '-').toUpperCase()}`, 20, footerY + cfg.bankH * 0.88);

            footerY += cfg.bankH + 2;
        } else {
            doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
            doc.setFillColor(248, 250, 252);
            doc.roundedRect(14, footerY, pageWidth - 28, cfg.cashH, 1.5, 1.5, 'FD');

            doc.setFontSize(level >= 2 ? 7.2 : 8);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
            doc.text("MODALIDAD DE PAGO: En efectivo en Administración del Consorcio", 20, footerY + cfg.cashH * 0.64);

            footerY += cfg.cashH + 2;
        }

        if (msgLines.length > 0) {
            doc.setFontSize(cfg.msgFs);
            doc.setFont("helvetica", "italic");
            doc.setTextColor(THEME.secondary[0], THEME.secondary[1], THEME.secondary[2]);
            doc.text(msgLines, 14, footerY + 2);
        }

        return { doc, fitsOnePage };
    };

    let finalDoc: jsPDF | null = null;
    for (let lvl = startLevel; lvl < DENSITY_PRESETS.length; lvl++) {
        const attempt = renderPageOne(lvl);
        finalDoc = attempt.doc;
        if (attempt.fitsOnePage) break;
    }

    const doc = finalDoc!;

    // --- HOJA 2 (SEPARADA): ANEXO DE DEUDA ACUMULADA (Solo si el administrador eligió adjuntarla) ---
    const debtSelection = resolveSelectedDebts(unit, settlement.month, debtOptions);
    if (debtSelection.totalSelectedDebt > 0) {
        doc.addPage();
        drawDebtAnnexSection(doc, settlement, unit, consortium, settings, monthExpensesTotal, debtSelection);
    }

    addPageNumbers(doc);
    return doc;
};

export const generateIndividualCouponPDF = (
    settlement: SettlementRecord,
    unit: Unit,
    consortium: Consortium,
    settings: ConsortiumSettings,
    allUnitsData: Unit[],
    debtOptions?: CouponDebtPrintSelection
) => {
    const doc = createCouponDoc(settlement, unit, consortium, settings, allUnitsData, debtOptions);
    const safeUnit = (unit.unitNumber || '00').replace(/[^a-z0-9]/gi, '_');
    const safeLabel = debtOptions?.includeDebt && debtOptions?.recipientLabel
        ? `_${debtOptions.recipientLabel.replace(/[^a-z0-9]/gi, '_').toUpperCase()}`
        : '';
    doc.save(`CUPON_DE_PAGO_${safeUnit}${safeLabel}.pdf`);
};

export const generateStandaloneDebtAnnexPDF = (
    settlement: SettlementRecord,
    unit: Unit,
    consortium: Consortium,
    settings: ConsortiumSettings,
    debtOptions: CouponDebtPrintSelection
) => {
    const debtSelection = resolveSelectedDebts(unit, settlement.month, { ...debtOptions, includeDebt: true });
    if (debtSelection.totalSelectedDebt <= 0) return;

    const doc = new jsPDF();
    drawDebtAnnexSection(doc, settlement, unit, consortium, settings, null, debtSelection);
    addPageNumbers(doc);

    const safeUnit = (unit.unitNumber || '00').replace(/[^a-z0-9]/gi, '_');
    const safeLabel = debtSelection.recipientLabel
        ? `_${debtSelection.recipientLabel.replace(/[^a-z0-9]/gi, '_').toUpperCase()}`
        : '';
    doc.save(`ANEXO_DEUDA_${safeUnit}${safeLabel}.pdf`);
};

export const generateCouponBase64 = (
    settlement: SettlementRecord,
    unit: Unit,
    consortium: Consortium,
    settings: ConsortiumSettings,
    allUnitsData: Unit[],
    debtOptions?: CouponDebtPrintSelection
): string => {
    const doc = createCouponDoc(settlement, unit, consortium, settings, allUnitsData, debtOptions);
    return doc.output('datauristring').split(',')[1]; 
};

export const generateSettlementPDF = (settlement: SettlementRecord, consortium: Consortium, units: Unit[]) => {
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.width;
  
  drawHeader(doc, consortium, "LIQUIDACIÓN GENERAL", settlement);
  
  let finalY = 45;

  const expenses = settlement.snapshotExpenses || [];
  const ordinaryExpenses = expenses.filter(e => e.category === 'Ordinary' && e.distributionType !== 'FROM_RESERVE').sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  const extraordinaryExpenses = expenses.filter(e => e.category === 'Extraordinary' && e.distributionType !== 'FROM_RESERVE').sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  const reserveExpenses = expenses.filter(e => e.distributionType === 'FROM_RESERVE').sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  
  const totalOrd = ordinaryExpenses.reduce((sum, e) => sum + e.amount, 0);
  const totalExtra = extraordinaryExpenses.reduce((sum, e) => sum + e.amount, 0);
  const totalReserveExp = reserveExpenses.reduce((sum, e) => sum + e.amount, 0);

  const drawExpenseTable = (title: string, dataRows: any[], total: number) => {
      doc.setFontSize(12); 
      doc.setFont("helvetica", "bold"); 
      doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
      doc.text(title, 14, finalY); 
      finalY += 3;
      
      const rows = dataRows.map(exp => [
        formatDate(exp.date),
        exp.itemCategory || 'General',
        exp.description + (exp.affectedUnitIds && exp.affectedUnitIds.length > 0 ? ' (*Distribución Específica)' : ''),
        formatCurrency(exp.amount)
      ]);
      
      autoTable(doc, {
        startY: finalY, 
        head: [['FECHA', 'RUBRO', 'DETALLE', 'IMPORTE']], 
        body: rows, 
        theme: 'plain',
        headStyles: { fillColor: THEME.secondary, textColor: [255,255,255], fontStyle: 'bold' },
        bodyStyles: { fontSize: 9, textColor: THEME.text, cellPadding: 3 },
        columnStyles: { 
            0: { cellWidth: 25 }, 
            1: { cellWidth: 35, fontStyle: 'bold' }, 
            2: { cellWidth: 'auto' }, 
            3: { cellWidth: 35, halign: 'right' } 
        },
        alternateRowStyles: { fillColor: THEME.stripe }
      });
      
      // @ts-ignore
      finalY = doc.lastAutoTable.finalY + 5;
      
      doc.setFont("helvetica", "bold"); 
      doc.setFontSize(11); 
      doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
      doc.text(`Subtotal: ${formatCurrency(total)}`, pageWidth - 14, finalY, { align: 'right' });
      finalY += 10;
  };

  if (ordinaryExpenses.length > 0) {
      drawExpenseTable("GASTOS ORDINARIOS", ordinaryExpenses, totalOrd);
  }
  
  if (extraordinaryExpenses.length > 0) { 
      if (finalY > 230) { doc.addPage(); finalY = 20; } 
      drawExpenseTable("GASTOS EXTRAORDINARIOS", extraordinaryExpenses, totalExtra); 
  }

  if (reserveExpenses.length > 0) { 
      if (finalY > 230) { doc.addPage(); finalY = 20; } 
      drawExpenseTable("GASTOS CUBIERTOS CON FONDO DE RESERVA", reserveExpenses, totalReserveExp); 
  }

  // TOTAL DE GASTOS DEL PERIODO
  if (finalY > 250) { doc.addPage(); finalY = 20; }
  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
  doc.text(`TOTAL GASTOS DEL PERÍODO (Ord. + Ext.): ${formatCurrency(totalOrd + totalExtra)}`, pageWidth - 14, finalY, { align: 'right' });
  finalY += 15;

  // RESUMEN DE COBROS
  const payments = settlement.snapshotPayments || [];
  if (payments.length > 0) {
      if (finalY > 220) { doc.addPage(); finalY = 20; }
      
      const paymentsByMonth: Record<string, number> = {};
      payments.forEach(p => {
          const m = p.date.substring(0, 7); // YYYY-MM
          paymentsByMonth[m] = (paymentsByMonth[m] || 0) + p.amount;
      });

      doc.setFontSize(12); 
      doc.setFont("helvetica", "bold"); 
      doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
      doc.text("INGRESOS / COBROS DEL PERÍODO", 14, finalY); 
      finalY += 3;

      const paymentRows = Object.keys(paymentsByMonth).sort().map(monthKey => {
          const [year, month] = monthKey.split('-');
          const monthName = new Date(parseInt(year), parseInt(month) - 1, 1).toLocaleString('es-AR', { month: 'long', year: 'numeric' });
          return [
              `Cobros mes de ${monthName}`,
              formatCurrency(paymentsByMonth[monthKey])
          ];
      });

      autoTable(doc, {
        startY: finalY, 
        head: [['CONCEPTO', 'TOTAL RECAUDADO']], 
        body: paymentRows, 
        theme: 'plain',
        headStyles: { fillColor: [16, 185, 129], textColor: [255,255,255], fontStyle: 'bold' }, // Emerald green for income
        bodyStyles: { fontSize: 10, textColor: THEME.text, cellPadding: 3 },
        columnStyles: { 
            0: { cellWidth: 'auto', fontStyle: 'bold' }, 
            1: { cellWidth: 50, halign: 'right', fontStyle: 'bold' } 
        },
        alternateRowStyles: { fillColor: [240, 253, 244] } // Light emerald stripe
      });

      // @ts-ignore
      finalY = doc.lastAutoTable.finalY + 5;
      
      doc.setFont("helvetica", "bold"); 
      doc.setFontSize(11); 
      doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
      doc.text(`Total Recaudado: ${formatCurrency(settlement.totalCollected || 0)}`, pageWidth - 14, finalY, { align: 'right' });
      finalY += 15;
  }
  
  if (finalY > 200) { doc.addPage(); finalY = 20; }

  // ESTADO FINANCIERO Y RESERVA
  doc.setFillColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
  doc.roundedRect(14, finalY, pageWidth - 28, 60, 2, 2, 'F'); 
  
  doc.setFontSize(14); 
  doc.setTextColor(255, 255, 255); 
  doc.setFont("helvetica", "bold");
  doc.text("ESTADO FINANCIERO Y RESERVA", 20, finalY + 10);

  const col1X = 20; 
  const col2X = pageWidth - 25; 
  let currentY = finalY + 22; 
  const lh = 7; 
  
  doc.setFontSize(10); 
  doc.setFont("helvetica", "normal");
  
  doc.text("Fondo de Reserva Actual", col1X, currentY); 
  doc.text(formatCurrency(settlement.reserveBalanceStart), col2X, currentY, { align: 'right' }); 
  currentY += lh;
  
  if (settlement.reserveExpense > 0) { 
      doc.text("(-) Débitos en Liquidación Actual", col1X, currentY); 
      doc.text(`- ${formatCurrency(settlement.reserveExpense)}`, col2X, currentY, { align: 'right' }); 
      currentY += lh; 
      
      doc.setFont("helvetica", "bold");
      doc.text("Saldo Neto del Fondo", col1X, currentY);
      doc.text(formatCurrency(settlement.reserveBalanceStart - settlement.reserveExpense), col2X, currentY, { align: 'right' });
      currentY += lh;
      doc.setFont("helvetica", "normal");
  }
  
  doc.text("(+) Estimación a cobrar (Mes Corriente)", col1X, currentY); 
  doc.text(formatCurrency(settlement.reserveContribution), col2X, currentY, { align: 'right' }); 
  currentY += lh;
  
  doc.setDrawColor(255,255,255); 
  doc.line(20, currentY, pageWidth - 20, currentY); 
  currentY += 6;
  
  doc.setFontSize(12); 
  doc.setFont("helvetica", "bold");
  doc.text("SALDO FINAL DISPONIBLE (ESTIMADO)", col1X, currentY); 
  doc.text(formatCurrency(settlement.reserveBalanceAtClose), col2X, currentY, { align: 'right' });

  finalY += 75; 
  
  drawFooter(doc, settlement, pageWidth, finalY); 
  addPageNumbers(doc);
  
  doc.save(`Expensas_Generales_${(consortium.name || 'Consorcio').replace(/[^a-z0-9]/gi, '_')}_${settlement.month || 'Mes'}.pdf`);
};

export const generateReserveLedgerPDF = (ledgerData: any[], consortium: Consortium) => {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.width;
    
    drawHeader(doc, consortium, "MAYOR: FONDO DE RESERVA", { month: formatLocalDate() } as any);

    let finalY = 45;
    const currentBalance = ledgerData.length > 0 ? ledgerData[0].runningBalance : 0;

    doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
    doc.setFillColor(THEME.stripe[0], THEME.stripe[1], THEME.stripe[2]);
    doc.roundedRect(14, finalY, pageWidth - 28, 20, 2, 2, 'FD');
    
    doc.setFontSize(12); 
    doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
    doc.setFont("helvetica", "bold");
    doc.text(`SALDO ACTUAL DISPONIBLE: ${formatCurrency(currentBalance)}`, 20, finalY + 12);
    
    finalY += 25;

    const tableBody = ledgerData.map(t => [
        formatDate(t.date), 
        t.description + (t.type === 'SYSTEM' ? ' (Auto)' : ''),
        t.amount > 0 ? formatCurrency(t.amount) : '-', 
        t.amount < 0 ? formatCurrency(Math.abs(t.amount)) : '-', 
        formatCurrency(t.runningBalance)
    ]);
    
    autoTable(doc, {
        startY: finalY, 
        head: [['FECHA', 'CONCEPTO', 'INGRESO (+)', 'EGRESO (-)', 'SALDO']], 
        body: tableBody, 
        theme: 'plain',
        headStyles: { fillColor: THEME.secondary, textColor: [255, 255, 255], fontStyle: 'bold' },
        bodyStyles: { fontSize: 9, textColor: THEME.text, cellPadding: 4 },
        columnStyles: { 
            0: { cellWidth: 25 }, 
            2: { halign: 'right', textColor: [22, 163, 74] }, 
            3: { halign: 'right', textColor: [220, 38, 38] }, 
            4: { halign: 'right', fontStyle: 'bold' } 
        },
        alternateRowStyles: { fillColor: THEME.stripe }
    });

    addPageNumbers(doc);
    doc.save(`Reserva_${(consortium.name || '').replace(/[^a-z0-9]/gi, '_')}.pdf`);
};

export const generateDebtDetailPDF = (unit: Unit, consortium: Consortium) => {
    const doc = new jsPDF(); 
    const pageWidth = doc.internal.pageSize.width;
    
    drawHeader(doc, consortium, "ESTADO DE DEUDA", { month: formatLocalDate() } as any);

    let finalY = 45;
    
    doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]); 
    doc.setFillColor(THEME.stripe[0], THEME.stripe[1], THEME.stripe[2]); 
    doc.roundedRect(14, finalY, pageWidth - 28, 25, 2, 2, 'FD');
    
    doc.setFontSize(14); 
    doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
    doc.setFont("helvetica", "bold");
    doc.text(`Unidad: ${unit.unitNumber || '-'}`, 20, finalY + 10);
    
    doc.setFontSize(11); 
    doc.setFont("helvetica", "normal"); 
    doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
    doc.text(`Propietario: ${unit.ownerName || 'No asignado'}`, 20, finalY + 18);

    finalY += 35;
    
    let totalDebt = 0; 
    const tableBody: any[][] = [];

    if (unit.initialBalance && unit.initialBalance > 0) {
        tableBody.push(['Saldo Inicial / Deuda Previa', formatCurrency(unit.initialBalance), '-', '-', formatCurrency(unit.initialBalance)]);
        totalDebt += unit.initialBalance;
    }
    
    (unit.debts || []).forEach(debt => {
        totalDebt += debt.total;
        tableBody.push([
            { content: debt.period, styles: { fontStyle: 'bold' } }, 
            formatCurrency(debt.baseAmount), 
            `${debt.interestRate}%`, 
            formatCurrency(debt.interestAmount), 
            formatCurrency(debt.total)
        ]);

        // Si la deuda tiene historial evolutivo de intereses (Kárdex matricial), desglosar sub-filas
        if (debt.interestLogs && debt.interestLogs.length > 0) {
            debt.interestLogs.forEach((log, logIdx) => {
                const dateLabel = log.dateApplied ? formatDate(log.dateApplied) : `Aplicación #${logIdx + 1}`;
                tableBody.push([
                    { 
                        content: `    ↳ Reg. Evolutivo: ${dateLabel}`, 
                        styles: { fontSize: 8.5, textColor: [100, 116, 139], fontStyle: 'italic' } 
                    },
                    { 
                        content: '-', 
                        styles: { fontSize: 8.5, textColor: [148, 163, 184], halign: 'right' } 
                    },
                    { 
                        content: `+${log.rate}%`, 
                        styles: { fontSize: 8.5, textColor: [79, 70, 229], halign: 'center', fontStyle: 'bold' } 
                    },
                    { 
                        content: `+${formatCurrency(log.addedAmount)}`, 
                        styles: { fontSize: 8.5, textColor: [180, 83, 9], halign: 'right' } 
                    },
                    { 
                        content: `Acum: ${formatCurrency(log.currentTotal)}`, 
                        styles: { fontSize: 8.5, textColor: [71, 85, 105], halign: 'right', fontStyle: 'italic' } 
                    }
                ]);
            });
        }
    });

    if (tableBody.length === 0) {
        tableBody.push([{ content: 'No registra deuda histórica.', colSpan: 5, styles: { halign: 'center', fontStyle: 'italic' } }]);
    }

    autoTable(doc, {
        startY: finalY, 
        head: [['PERÍODO / CONCEPTO', 'IMPORTE BASE', '% INT.', 'INTERÉS', 'SUBTOTAL']], 
        body: tableBody, 
        theme: 'plain',
        headStyles: { fillColor: THEME.secondary, textColor: [255, 255, 255], fontStyle: 'bold' },
        bodyStyles: { fontSize: 10, textColor: THEME.text, cellPadding: 4 },
        columnStyles: { 
            0: { cellWidth: 55 },
            1: { halign: 'right' }, 
            2: { halign: 'center' }, 
            3: { halign: 'right' }, 
            4: { halign: 'right', fontStyle: 'bold' } 
        },
        alternateRowStyles: { fillColor: THEME.stripe }
    });

    // @ts-ignore
    finalY = doc.lastAutoTable.finalY + 10;
    
    doc.setFillColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
    doc.roundedRect(pageWidth - 90, finalY, 76, 12, 1, 1, 'F');
    doc.setTextColor(255, 255, 255); 
    doc.setFontSize(12); 
    doc.setFont("helvetica", "bold");
    doc.text(`TOTAL ADEUDADO: ${formatCurrency(totalDebt)}`, pageWidth - 86, finalY + 8);
    
    addPageNumbers(doc); 
    doc.save(`Deuda_${(unit.unitNumber || '').replace(/[^a-z0-9]/gi, '_')}.pdf`);
};

export const generateUnitLedgerPDF = (unit: Unit, payments: Payment[], consortium: Consortium) => {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.width;
    
    drawHeader(doc, consortium, "ESTADO DE CUENTA", { month: formatLocalDate() } as any);

    let finalY = 45;
    
    doc.setDrawColor(THEME.border[0], THEME.border[1], THEME.border[2]);
    doc.setFillColor(THEME.stripe[0], THEME.stripe[1], THEME.stripe[2]);
    doc.roundedRect(14, finalY, pageWidth - 28, 25, 2, 2, 'FD');
    
    doc.setFontSize(14); 
    doc.setTextColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]); 
    doc.setFont("helvetica", "bold");
    doc.text(`Unidad: ${unit.unitNumber || '-'}`, 20, finalY + 10);
    
    doc.setFontSize(11); 
    doc.setFont("helvetica", "normal"); 
    doc.setTextColor(THEME.text[0], THEME.text[1], THEME.text[2]);
    doc.text(`Propietario: ${unit.ownerName || 'No asignado'}`, 20, finalY + 18);

    finalY += 35;

    const items: any[] = [];
    
    if (unit.initialBalance) {
        items.push({ date: '-', concept: 'Saldo Inicial / Deuda Previa', charge: unit.initialBalance, payment: 0 });
    }
    
    if (unit.debts) {
        unit.debts.forEach(d => {
            items.push({ date: d.period, concept: `Deuda Histórica / Recargo`, charge: d.total, payment: 0 });
        });
    }
    
    payments.filter(p => p.unitId === unit.id && p.status === 'APPROVED').forEach(p => {
        items.push({ date: formatLocalDate(p.date), concept: `Pago Realizado (${p.method})`, charge: 0, payment: p.amount });
    });

    const tableBody: any[][] = items.map(t => [ 
        t.date, 
        t.concept, 
        t.charge > 0 ? formatCurrency(t.charge) : '-', 
        t.payment > 0 ? formatCurrency(t.payment) : '-' 
    ]);

    if (tableBody.length === 0) {
        tableBody.push([{ content: 'No registra movimientos.', colSpan: 4, styles: { halign: 'center', fontStyle: 'italic' } }]);
    }

    autoTable(doc, {
        startY: finalY,
        head: [['FECHA / PERÍODO', 'CONCEPTO', 'CARGO (+)', 'PAGO (-)']],
        body: tableBody,
        theme: 'plain',
        headStyles: { fillColor: THEME.secondary, textColor: [255, 255, 255], fontStyle: 'bold' },
        bodyStyles: { fontSize: 10, textColor: THEME.text, cellPadding: 4 },
        columnStyles: { 
            0: { cellWidth: 35 }, 
            2: { halign: 'right', textColor: [220, 38, 38] }, 
            3: { halign: 'right', textColor: [22, 163, 74] } 
        },
        alternateRowStyles: { fillColor: THEME.stripe }
    });

    // @ts-ignore
    finalY = doc.lastAutoTable.finalY + 10;
    
    const balance = items.reduce((acc, curr) => acc + curr.charge - curr.payment, 0);

    doc.setFillColor(THEME.primary[0], THEME.primary[1], THEME.primary[2]);
    doc.roundedRect(pageWidth - 90, finalY, 76, 12, 1, 1, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(12); 
    doc.setFont("helvetica", "bold");
    doc.text(`SALDO TOTAL: ${formatCurrency(balance)}`, pageWidth - 86, finalY + 8);
    
    addPageNumbers(doc);
    doc.save(`Estado_Cuenta_${(unit.unitNumber || '').replace(/[^a-z0-9]/gi, '_')}.pdf`);
};