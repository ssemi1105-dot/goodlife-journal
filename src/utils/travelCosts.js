const entered = value => value != null && String(value).trim() !== '';
const number = value => entered(value) ? Number(String(value).replaceAll(',', '')) : 0;

function currencyCode(value) {
  const code = String(value || '').trim().toUpperCase();
  return ['원', '원화', '₩'].includes(code) ? 'KRW' : code;
}

export function formatLocalAmount(value, currency) {
  const unit = currencyCode(currency);
  const amount = number(value).toLocaleString('ko-KR', { maximumFractionDigits: 6 });
  if (unit === 'KRW') return `${amount}원`;
  return unit ? `${unit} ${amount}` : `${amount} (통화 미지정)`;
}

export function travelCosts(data = {}, savedAmount) {
  const currency = currencyCode(data.currency);
  const rows = Array.isArray(data.localExpenses) ? data.localExpenses : [data.localExpenses];
  const localTotal = rows.reduce((sum, item) => {
    const value = item && typeof item === 'object' ? item.amount ?? item.price : item;
    return sum + number(value);
  }, 0);
  const airfare = number(data.airfare);
  const lodging = number(data.lodgingCost);
  const rate = number(data.exchangeRate);
  const foreign = Boolean(currency && currency !== 'KRW');
  const exchangeRate = foreign && Number.isFinite(rate) && rate > 0 ? rate : null;
  const unitRate = currency === 'KRW' ? 1 : exchangeRate;
  // Convert the sum once. Remove floating point noise before rounding half won up.
  const convertedLocal = localTotal === 0 ? 0 : unitRate == null ? null
    : Math.round(Number((localTotal * unitRate).toPrecision(15)));
  const autoAmount = convertedLocal == null ? null : airfare + lodging + convertedLocal;

  // Unmarked older totals, including zero, may already contain a card settlement amount.
  const total = entered(data.krwAmount) || data.travelTotalMode === 'manual' ? data.krwAmount : savedAmount;
  const manual = data.travelTotalMode === 'manual' || (!data.travelTotalMode && entered(total));
  const krwAmount = manual ? (entered(total) ? number(total) : null) : autoAmount;
  let error = '';
  if (!Number.isFinite(localTotal) || !Number.isSafeInteger(airfare) || !Number.isSafeInteger(lodging)) {
    error = '항공권과 숙소 비용은 원 단위로, 현지 지출은 숫자로 입력해주세요.';
  } else if (!manual && localTotal !== 0 && !currency) {
    error = '현지통화를 입력하거나 원화 총비용을 직접 입력해주세요.';
  } else if (!manual && localTotal !== 0 && !unitRate) {
    error = '환율을 입력하거나 원화 총비용을 직접 입력해주세요.';
  } else if (!Number.isSafeInteger(krwAmount) || krwAmount < 0) {
    error = '원화 총비용을 0원 이상의 정수로 입력해주세요.';
  }
  return { currency, exchangeRate, localTotal, convertedLocal, autoAmount, krwAmount, travelTotalMode: manual ? 'manual' : 'auto', error };
}

export function travelPayment(data) {
  const { currency, exchangeRate, krwAmount, travelTotalMode, error } = travelCosts(data);
  if (error) throw new Error(error);
  return { currency, exchangeRate, krwAmount, travelTotalMode };
}
