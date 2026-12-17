// Shared by the Edge Function and the journal so both use the same amounts and dates.
function numberOrNull(value) {
  if (typeof value === 'string') {
    const digits = value.replace(/[\s,₩원]/g, '');
    if (!digits) return null;
    value = Number(digits);
  }
  return Number.isFinite(value) ? value : null;
}

function normalizeItem(item) {
  const name = String(item?.name ?? '').trim();
  if (!name) return null;

  const quantity = Math.max(0, numberOrNull(item.quantity) ?? 1);
  const price = Math.max(0, numberOrNull(item.unitPrice) ?? 0);
  const discount = Math.abs(numberOrNull(item.discountAmount) ?? 0);
  const paid = numberOrNull(item.finalAmount) ?? numberOrNull(item.amount);
  const gross = Math.max(0, numberOrNull(item.originalAmount) ?? 0) || price * quantity;
  const finalAmount = quantity ? Math.max(0, paid ?? (gross - discount)) : 0;

  // Some receipts only show the line total. Reconstruct editable fields so saving
  // unitPrice * quantity - discountAmount preserves the printed total, including zero.
  const originalAmount = !quantity ? 0 : gross && gross >= finalAmount ? gross : finalAmount + discount;
  const unitPrice = quantity && originalAmount !== price * quantity ? originalAmount / quantity : price;
  return { name, unitPrice, quantity, originalAmount, discountAmount: originalAmount - finalAmount, finalAmount };
}

function receiptDate(raw) {
  const date = String(raw ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const value = new Date(date + 'T00:00:00Z');
  return Number.isFinite(value.getTime()) && value.toISOString().startsWith(date) ? date : '';
}

export function normalizeReceiptGroups(result) {
  const groups = Array.isArray(result?.groups) ? result.groups : [];
  return groups.map(group => {
    // Repeated items with identical names, prices and quantities are legitimate purchases.
    const items = (Array.isArray(group?.items) ? group.items : []).map(normalizeItem).filter(Boolean);
    const date = String(group?.date ?? '').trim() || (groups.length === 1 ? result.date : '');
    return {
      label: String(group?.label ?? '').trim() || '영수증',
      date: receiptDate(date),
      items,
      subtotal: items.reduce((sum, item) => sum + item.finalAmount, 0),
    };
  });
}

export function normalizeReceipt(result) {
  const groups = normalizeReceiptGroups(result).filter(group => group.items.length);
  const dates = new Set(groups.map(group => group.date));
  return {
    store: String(result?.store ?? '').trim(),
    storeType: String(result?.storeType || 'other').trim(),
    date: dates.size === 1 ? groups[0].date : '',
    groups,
    totalAmount: groups.reduce((sum, group) => sum + group.subtotal, 0),
    discountAmount: groups.flatMap(group => group.items).reduce((sum, item) => sum + item.discountAmount, 0),
    paymentMethod: String(result?.paymentMethod ?? '').trim(),
    notes: Array.isArray(result?.notes) ? result.notes.map(String) : [],
  };
}
