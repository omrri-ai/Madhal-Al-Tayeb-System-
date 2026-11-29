import { Category, Item, StockMovement, Unit } from '../types/inventory';

/**
 * Searches for an item in the provided list using multiple fallback strategies:
 * 1. Exact match on item.id
 * 2. Case-insensitive / trimmed match on item.id
 * 3. Match on item.code (SKU)
 * 4. Match on item.name
 */
export function findItemInList(
  items: Item[],
  itemId?: string,
  itemCode?: string,
  itemName?: string
): Item | undefined {
  if (!items || items.length === 0) return undefined;

  // 1. Direct and normalized match by itemId
  if (itemId) {
    const direct = items.find((i) => i.id === itemId);
    if (direct) return direct;

    const trimmedId = String(itemId).trim().toLowerCase();
    const byTrimmedId = items.find((i) => String(i.id).trim().toLowerCase() === trimmedId);
    if (byTrimmedId) return byTrimmedId;

    // Check if itemId was stored as SKU code
    const byCode = items.find((i) => i.code && String(i.code).trim().toLowerCase() === trimmedId);
    if (byCode) return byCode;

    // Check if itemId was stored as item name
    const byName = items.find((i) => i.name && String(i.name).trim().toLowerCase() === trimmedId);
    if (byName) return byName;
  }

  // 2. Match by itemCode
  if (itemCode) {
    const cleanCode = String(itemCode).trim().toLowerCase();
    const byCode = items.find((i) => i.code && String(i.code).trim().toLowerCase() === cleanCode);
    if (byCode) return byCode;
  }

  // 3. Match by itemName
  if (itemName) {
    const cleanName = String(itemName).trim().toLowerCase();
    const byName = items.find((i) => i.name && String(i.name).trim().toLowerCase() === cleanName);
    if (byName) return byName;
  }

  return undefined;
}

export interface ResolvedMovementItemDetails {
  item?: Item;
  itemName: string;
  itemCode: string;
  categoryName: string;
  unitName: string;
  baseUnitName: string;
  unitCost: number;
  totalCost: number;
  rawQty: number;
  baseQty: number;
  isOut: boolean;
  typeLabel: string;
  shortTypeLabel: string;
}

/**
 * Comprehensive resolution of movement data with complete and accurate item names,
 * SKU codes, category, units, amounts, and prices.
 */
export function resolveMovementItemDetails(
  m: StockMovement,
  items: Item[],
  units: Unit[],
  categories: Category[]
): ResolvedMovementItemDetails {
  const item = findItemInList(items, m.itemId, m.itemCode, m.itemName);

  // Extract cleanest possible item name (never generic fallback if any clue exists)
  let resolvedName = item?.name || m.itemName || '';
  if (!resolvedName && m.notes) {
    const cleanNotes = m.notes.trim();
    // Check if notes looks like a short item name without line breaks
    if (cleanNotes.length > 0 && cleanNotes.length <= 40 && !cleanNotes.includes('\n') && !cleanNotes.startsWith('أمر') && !cleanNotes.startsWith('سند')) {
      resolvedName = cleanNotes;
    }
  }
  if (!resolvedName) {
    resolvedName = 'صنف تصنيع';
  }

  const itemCode = item?.code || m.itemCode || '-';

  const category = item?.categoryId ? categories.find((c) => c.id === item.categoryId) : undefined;
  const categoryName = category?.name || (item?.isProductionItem ? 'قسم التصنيع والإنتاج' : 'المستودع الرئيسي');

  const uObj = units.find((u) => u.id === m.unitId);
  const buObj = item?.baseUnitId ? units.find((u) => u.id === item.baseUnitId) : undefined;

  const unitName = uObj?.name || m.unitName || buObj?.name || 'وحدة';
  const baseUnitName = buObj?.name || 'وحدة';

  const isOut = Boolean(
    m.type === 'MFG_OUT' ||
    m.type === 'OUT' ||
    m.type === 'PRODUCTION_DISPATCH' ||
    (m.type as string) === 'خروج للمصنع' ||
    (m.referenceNumber && m.referenceNumber.startsWith('MFG-OUT-'))
  );

  const typeLabel = isOut ? 'خروج للمصنع (صرف خامات ومواد)' : 'وارد من المصنع (استلام إنتاج تام)';
  const shortTypeLabel = isOut ? 'خروج للمصنع' : 'وارد من المصنع';

  const rawQty =
    typeof m.quantity === 'number' && !isNaN(m.quantity) && m.quantity > 0
      ? m.quantity
      : typeof m.baseQuantity === 'number' && !isNaN(m.baseQuantity)
      ? m.baseQuantity
      : Number(m.quantity) || Number(m.baseQuantity) || 0;

  const baseQty =
    typeof m.baseQuantity === 'number' && !isNaN(m.baseQuantity) && m.baseQuantity > 0
      ? m.baseQuantity
      : Number(m.baseQuantity) || rawQty;

  const unitCost = Number(item?.costPrice ?? item?.salePrice ?? 0);
  const totalCost = Math.round(baseQty * unitCost * 100) / 100;

  return {
    item,
    itemName: resolvedName,
    itemCode,
    categoryName,
    unitName,
    baseUnitName,
    unitCost,
    totalCost,
    rawQty,
    baseQty,
    isOut,
    typeLabel,
    shortTypeLabel,
  };
}
