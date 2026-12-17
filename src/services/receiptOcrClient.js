import { supabase } from '../lib/supabaseClient';
import { normalizeReceiptGroups } from '../../supabase/functions/receipt-ocr/receipt.mjs';

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const [header, data] = result.split(',');
      resolve({
        data,
        mediaType: header.match(/data:(.*);base64/)?.[1] || file.type || 'image/jpeg',
      });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function analyzeReceipt(files) {
  const safeFiles = Array.from(files || []).filter((file) => file?.type?.startsWith('image/')).slice(0, 5);
  if (safeFiles.length === 0) throw new Error('분석할 영수증 이미지가 없습니다.');

  const images = await Promise.all(safeFiles.map(fileToBase64));
  const { data, error } = await supabase.functions.invoke('receipt-ocr', {
    body: { images },
  });

  if (error) throw new Error(`영수증 인식 요청 실패: ${error.message}`);
  if (data?.error) throw new Error(data.error);
  return data;
}

function groupByOrderDate(groups) {
  const orders = new Map();
  groups.forEach(({ date, label, items, subtotal }, index) => {
    if (!items.length) return;
    // An undated group cannot safely inherit another group's purchase day.
    const key = date || index;
    const order = orders.get(key) || { date, label, indexes: [], itemCount: 0, amount: 0 };
    order.indexes.push(index);
    order.itemCount += items.length;
    order.amount += subtotal;
    if (order.indexes.length > 1) order.label = `${order.indexes.length}개 묶음`;
    orders.set(key, order);
  });
  return [...orders.values()];
}

export function getReceiptOrders(result) {
  return groupByOrderDate(normalizeReceiptGroups(result));
}

export function toGoodlifeFormat(result, selectedGroupIndexes = null) {
  const groups = normalizeReceiptGroups(result);
  if (selectedGroupIndexes !== null && (!Array.isArray(selectedGroupIndexes)
      || selectedGroupIndexes.some(index => !Number.isInteger(index) || !groups[index]?.items.length))) {
    throw new Error('선택한 주문을 확인해주세요.');
  }
  const selected = selectedGroupIndexes === null
    ? groups
    : groups.filter((_, index) => selectedGroupIndexes.includes(index));
  const orders = groupByOrderDate(selected);
  if (!orders.length) throw new Error('인식한 상품이 없습니다.');
  if (orders.length > 1) throw new Error('한 번에 주문일 하나만 선택해주세요.');
  const allItems = selected.flatMap(group => group.items);

  return {
    store: result.store || '',
    date: orders[0].date,
    productItems: allItems.map(({ name, unitPrice, quantity, discountAmount, finalAmount }) => ({
      name, unitPrice, quantity, discountAmount, amount: finalAmount,
    })),
    amount: orders[0].amount,
    discountAmount: allItems.reduce((sum, item) => sum + item.discountAmount, 0),
    paymentMethod: result.paymentMethod || '',
    memo: '영수증 자동인식',
  };
}
