import React, { useState, useMemo, useEffect } from 'react';
import {
  RotateCcw,
  X,
  CheckSquare,
  Square,
  AlertTriangle,
  CheckCircle2,
  EyeOff,
  Calendar,
  Search,
  ArrowLeft,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { useInventory } from '../../context/InventoryContext';
import { StockMovement } from '../../types/inventory';
import {
  computeReportDateRange,
  isRecordInDateRange,
  formatArabicDateTime,
} from '../../utils/reportDateFilters';
import { signedBaseQty, isSilentMovement } from '../../utils/stockRules';
import { findItemInList } from '../../utils/productionHelpers';
import { playNotificationSound } from '../../services/sound';

interface RevertAdjustmentsModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultPeriod?: 'today' | 'yesterday' | 'this_week' | 'all';
}

type AdjustmentPeriodTab = 'today' | 'yesterday' | 'this_week' | 'all';

export function isAdjustmentMovementRecord(m: StockMovement | undefined | null): boolean {
  if (!m) return false;
  const ref = (m.referenceNumber || '').toUpperCase();
  const notes = m.notes || '';
  return m.type === 'ADJUSTMENT' || ref.startsWith('ADJ-') || notes.includes('تسوية جردية');
}

export const RevertAdjustmentsModal: React.FC<RevertAdjustmentsModalProps> = ({
  isOpen,
  onClose,
  defaultPeriod = 'today',
}) => {
  const { movements, items, units, getItemStock, revertAdjustments } = useInventory();

  const [activePeriod, setActivePeriod] = useState<AdjustmentPeriodTab>(defaultPeriod);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('التراجع عن التسويات الجردية واسترجاع الكميات الأصلية');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resultBanner, setResultBanner] = useState<{
    revertedCount: number;
    skippedItems?: { itemName: string; resultingStock: number }[];
  } | null>(null);

  // All adjustment movements (INCLUDING silent adjustments) sorted newest first
  const allAdjustments = useMemo(() => {
    return movements
      .filter((m) => isAdjustmentMovementRecord(m))
      .sort(
        (a, b) =>
          new Date(b.date || b.createdAt).getTime() -
          new Date(a.date || a.createdAt).getTime()
      );
  }, [movements]);

  // Period counts using exact Riyadh timezone
  const periodRanges = useMemo(
    () => ({
      today: computeReportDateRange('today'),
      yesterday: computeReportDateRange('yesterday'),
      this_week: computeReportDateRange('this_week'),
      all: computeReportDateRange('all'),
    }),
    []
  );

  const periodCounts = useMemo(
    () => ({
      today: allAdjustments.filter((m) =>
        isRecordInDateRange(m.date || m.createdAt, periodRanges.today)
      ).length,
      yesterday: allAdjustments.filter((m) =>
        isRecordInDateRange(m.date || m.createdAt, periodRanges.yesterday)
      ).length,
      this_week: allAdjustments.filter((m) =>
        isRecordInDateRange(m.date || m.createdAt, periodRanges.this_week)
      ).length,
      all: allAdjustments.length,
    }),
    [allAdjustments, periodRanges]
  );

  // Filtered adjustments for current tab & search
  const filteredAdjustments = useMemo(() => {
    const activeRange = periodRanges[activePeriod];
    const q = searchQuery.trim().toLowerCase();

    return allAdjustments.filter((m) => {
      if (activePeriod !== 'all' && !isRecordInDateRange(m.date || m.createdAt, activeRange)) {
        return false;
      }
      if (!q) return true;
      const item = findItemInList(items, m.itemId, m.itemCode, m.itemName);
      return (
        (item?.name || m.itemName || '').toLowerCase().includes(q) ||
        (item?.code || m.itemCode || '').toLowerCase().includes(q) ||
        (m.referenceNumber || '').toLowerCase().includes(q) ||
        (m.notes || '').toLowerCase().includes(q)
      );
    });
  }, [allAdjustments, activePeriod, periodRanges, searchQuery, items]);

  // Reset & auto-select all visible adjustments when modal opens or tab changes
  useEffect(() => {
    if (isOpen) {
      setActivePeriod(defaultPeriod);
      setErrorMsg(null);
      setResultBanner(null);
    }
  }, [isOpen, defaultPeriod]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedIds(new Set(filteredAdjustments.map((m) => m.id)));
    setErrorMsg(null);
  }, [isOpen, activePeriod, filteredAdjustments.length]);

  // Compute live projected stock per item for currently selected adjustments
  const itemProjections = useMemo(() => {
    const selectedMovs = filteredAdjustments.filter((m) => selectedIds.has(m.id));
    const deltaByItem = new Map<string, number>();

    for (const m of selectedMovs) {
      const delta = signedBaseQty(m);
      deltaByItem.set(m.itemId, (deltaByItem.get(m.itemId) || 0) + delta);
    }

    const projMap = new Map<
      string,
      { currentStock: number; totalDeltaRemoved: number; projectedStock: number; wouldBeNegative: boolean }
    >();

    for (const [itemId, totalDelta] of deltaByItem.entries()) {
      const currentStock = getItemStock(itemId);
      const projectedStock = Math.round((currentStock - totalDelta) * 1000) / 1000;
      projMap.set(itemId, {
        currentStock,
        totalDeltaRemoved: Math.round(totalDelta * 1000) / 1000,
        projectedStock,
        wouldBeNegative: projectedStock < -0.0005,
      });
    }

    return projMap;
  }, [filteredAdjustments, selectedIds, getItemStock]);

  const selectedCount = useMemo(
    () => filteredAdjustments.filter((m) => selectedIds.has(m.id)).length,
    [filteredAdjustments, selectedIds]
  );

  const negativeItemCount = useMemo(() => {
    let count = 0;
    for (const proj of itemProjections.values()) {
      if (proj.wouldBeNegative) count++;
    }
    return count;
  }, [itemProjections]);

  const allSelected =
    filteredAdjustments.length > 0 && selectedCount === filteredAdjustments.length;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredAdjustments.map((m) => m.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirmRevert = async () => {
    const idsToRevert = filteredAdjustments
      .filter((m) => selectedIds.has(m.id))
      .map((m) => m.id);

    if (idsToRevert.length === 0 || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMsg(null);
    setResultBanner(null);

    const res = await revertAdjustments(idsToRevert, reason);
    setIsSubmitting(false);

    if (res.success) {
      playNotificationSound('bell');
      setResultBanner({
        revertedCount: res.revertedCount,
        skippedItems: res.skippedItems,
      });
      setSelectedIds(new Set());
    } else {
      setErrorMsg(res.error || 'تعذر تنفيذ التراجع عن التسويات الجردية');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-3xl max-w-5xl w-full max-h-[92vh] border border-slate-200 shadow-2xl overflow-hidden flex flex-col text-right animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="p-5 sm:p-6 bg-gradient-to-l from-rose-700 via-rose-800 to-slate-900 text-white flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center shrink-0">
              <RotateCcw className="w-6 h-6 text-rose-200" />
            </div>
            <div>
              <h3 className="text-lg font-black tracking-tight">
                التراجع عن التسويات الجردية واسترجاع الكميات
              </h3>
              <p className="text-xs text-rose-100/90 mt-0.5">
                إلغاء التسويات الجردية (العادية والصامتة) وإرجاع أرصدة الأصناف كما كانت تماماً قبل التسوية
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Period Tabs & Search */}
        <div className="p-4 border-b border-slate-200 bg-slate-50 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { key: 'today', label: 'تسويات اليوم', count: periodCounts.today },
                { key: 'yesterday', label: 'تسويات أمس', count: periodCounts.yesterday },
                { key: 'this_week', label: 'هذا الأسبوع', count: periodCounts.this_week },
                { key: 'all', label: 'جميع التسويات', count: periodCounts.all },
              ] as { key: AdjustmentPeriodTab; label: string; count: number }[]
            ).map((tab) => {
              const active = activePeriod === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActivePeriod(tab.key)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black ${
                      active
                        ? 'bg-rose-500 text-white'
                        : tab.count > 0
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث باسم الصنف أو رقم السند..."
              className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-rose-500"
            />
          </div>
        </div>

        {/* Feedback Banners */}
        {resultBanner && (
          <div className="mx-4 mt-4 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start gap-2.5 shrink-0">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-black">
                تم التراجع عن {resultBanner.revertedCount} تسوية جردية واسترجاع الكميات الأصلية في قاعدة البيانات بنجاح!
              </div>
              {resultBanner.skippedItems && resultBanner.skippedItems.length > 0 && (
                <div className="text-amber-800 font-bold">
                  تم تجاوز {resultBanner.skippedItems.length} صنف لأن التراجع عنها سيؤدي لرصيد سالب بسبب حركات صرف لاحقة:{' '}
                  {resultBanner.skippedItems.map((s) => s.itemName).join('، ')}
                </div>
              )}
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mx-4 mt-4 p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Main Table Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {filteredAdjustments.length === 0 ? (
            <div className="py-14 text-center space-y-2">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <div className="text-sm font-black text-slate-800">
                لا توجد تسويات جردية مسجلة في هذه الفترة
              </div>
              <p className="text-xs text-slate-500">
                {activePeriod === 'today'
                  ? 'لم يتم تسجيل أي تسويات جردية اليوم بتوقيت الرياض، يمكنك فحص «تسويات أمس» أو «جميع التسويات».'
                  : 'لا توجد تسويات مطابقة لخيارات البحث أو الفترة المختارة.'}
              </p>
            </div>
          ) : (
            <>
              {/* Summary Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                  <span className="text-slate-500 font-bold">التسويات المحددة للتراجع</span>
                  <span className="font-mono font-black text-base text-slate-900">
                    {selectedCount} / {filteredAdjustments.length}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 flex items-center justify-between text-xs">
                  <span className="text-indigo-800 font-bold">الأصناف التي ستُرجع كمياتها</span>
                  <span className="font-mono font-black text-base text-indigo-950">
                    {itemProjections.size} صنف
                  </span>
                </div>
                <div
                  className={`p-3 rounded-xl border flex items-center justify-between text-xs ${
                    negativeItemCount > 0
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                  }`}
                >
                  <span className="font-bold">فحص سلامة الأرصدة</span>
                  <span className="font-black">
                    {negativeItemCount > 0
                      ? `${negativeItemCount} صنف يحتاج مراجعة`
                      : 'جميع الأرصدة آمنة (لا يوجد سالب)'}
                  </span>
                </div>
              </div>

              {/* Adjustments Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                      <tr>
                        <th className="p-3 w-11 text-center">
                          <button
                            type="button"
                            onClick={toggleSelectAll}
                            className="inline-flex items-center justify-center text-slate-700 hover:text-rose-700 cursor-pointer"
                            title={allSelected ? 'إلغاء تحديد الكل' : 'تحديد الكل'}
                          >
                            {allSelected ? (
                              <CheckSquare className="w-4 h-4 text-rose-600" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400" />
                            )}
                          </button>
                        </th>
                        <th className="p-3">الصنف والرمز</th>
                        <th className="p-3">التاريخ والوقت (الرياض)</th>
                        <th className="p-3 text-center">فرق التسوية المُسجل</th>
                        <th className="p-3 text-center">الرصيد الحالي ← بعد التراجع</th>
                        <th className="p-3">التفاصيل والسبب</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredAdjustments.map((m) => {
                        const isChecked = selectedIds.has(m.id);
                        const item = findItemInList(items, m.itemId, m.itemCode, m.itemName);
                        const baseUnit =
                          units.find((u) => u.id === item?.baseUnitId)?.name ||
                          units.find((u) => u.id === m.unitId)?.name ||
                          'وحدة';
                        const delta = Math.round(signedBaseQty(m) * 1000) / 1000;
                        const currentStock = getItemStock(m.itemId);
                        const proj = itemProjections.get(m.itemId);
                        const restoredStock = proj
                          ? proj.projectedStock
                          : Math.round((currentStock - delta) * 1000) / 1000;
                        const isSilent = isSilentMovement(m);
                        const wouldBeNegative = isChecked && proj?.wouldBeNegative;

                        return (
                          <tr
                            key={m.id}
                            onClick={() => toggleSelectOne(m.id)}
                            className={`transition-colors cursor-pointer ${
                              wouldBeNegative
                                ? 'bg-amber-50/70 hover:bg-amber-50'
                                : isChecked
                                ? 'bg-rose-50/40 hover:bg-rose-50/70'
                                : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="p-3 text-center">
                              {isChecked ? (
                                <CheckSquare className="w-4 h-4 text-rose-600 mx-auto" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-300 mx-auto" />
                              )}
                            </td>

                            <td className="p-3">
                              <div className="font-black text-slate-900">
                                {item?.name || m.itemName || 'صنف'}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 text-[10px]">
                                <span className="font-mono bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                                  {item?.code || m.itemCode || '-'}
                                </span>
                                <span className="font-mono text-slate-400">
                                  {m.referenceNumber || m.id.substring(0, 10)}
                                </span>
                                {isSilent && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-bold">
                                    <EyeOff className="w-2.5 h-2.5" />
                                    صامتة
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="p-3 text-slate-600 whitespace-nowrap font-medium">
                              {formatArabicDateTime(m.date || m.createdAt)}
                            </td>

                            <td className="p-3 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2.5 py-1 rounded-full font-mono font-black text-xs ${
                                  delta > 0
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                    : 'bg-rose-100 text-rose-800 border border-rose-200'
                                }`}
                              >
                                {delta > 0 ? `+${delta}` : delta} {baseUnit}
                              </span>
                            </td>

                            <td className="p-3 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 font-mono font-bold">
                                <span className="text-slate-500">
                                  {currentStock.toLocaleString('ar-SA')}
                                </span>
                                <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
                                <span
                                  className={`px-2 py-0.5 rounded-lg font-black ${
                                    wouldBeNegative
                                      ? 'bg-rose-100 text-rose-700'
                                      : isChecked
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {restoredStock.toLocaleString('ar-SA')} {baseUnit}
                                </span>
                              </div>
                              {wouldBeNegative && (
                                <div className="text-[10px] text-amber-800 font-bold mt-1 flex items-center justify-center gap-1">
                                  <ShieldAlert className="w-3 h-3 text-amber-600" />
                                  <span>سيُتجاوز لمنع الرصيد السالب</span>
                                </div>
                              )}
                            </td>

                            <td className="p-3 text-slate-600 max-w-xs">
                              <div className="line-clamp-2 text-[11px]">{m.notes || '-'}</div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer Controls */}
        <div className="p-4 sm:p-5 border-t border-slate-200 bg-slate-50 space-y-3 shrink-0">
          {filteredAdjustments.length > 0 && (
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                سبب التراجع (يُحفظ في سجل التدقيق الرسمي):
              </label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="مثال: التراجع عن التسويات الجردية التي تمت اليوم واسترجاع الكميات"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-rose-500"
              />
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <p className="text-[11px] text-slate-500">
              ملاحظة: يتم حذف حركات التسوية المحددة فقط وإرجاع أرصدة الأصناف فوراً في المستودع والسحابة مع حفظ أثر العملية في سجل التدقيق.
            </p>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
              >
                إغلاق
              </button>

              {filteredAdjustments.length > 0 && (
                <button
                  type="button"
                  onClick={handleConfirmRevert}
                  disabled={selectedCount === 0 || isSubmitting}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-md shadow-rose-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>جاري التراجع واسترجاع الكميات...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-4 h-4" />
                      <span>تأكيد التراجع واسترجاع الكميات ({selectedCount})</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
