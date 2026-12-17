import { formatMoney } from '../../utils/recordUtils';
import { travelCosts } from '../../utils/travelCosts';
import './travel-total.css';

export default function TravelTotalField({ form, label, onChange }) {
  const { currency, localTotal, convertedLocal, autoAmount, travelTotalMode, error } = travelCosts(form);
  const manual = travelTotalMode === 'manual';
  const showRate = currency && currency !== 'KRW';
  const converted = localTotal ? ' ' + formatMoney(convertedLocal) : '';
  const estimate = autoAmount == null ? '' : ' · 자동 계산 시 ' + formatMoney(autoAmount);
  const hint = manual ? '직접 입력' + estimate : `항공권과 숙소 비용에 현지 지출${converted}을 더해요.`;
  return (
    <div className="field travel-payment">
      {showRate && <>
        <label htmlFor="travel-rate">환율 · 1 {currency}당 원화</label>
        <input id="travel-rate" type="number" inputMode="decimal" step="any" min="0"
          aria-label="환율" aria-describedby="travel-rate-help"
          value={form.exchangeRate ?? ''} placeholder="1단위당 원화 금액"
          onChange={event => onChange({ exchangeRate: event.target.value })} />
        <small id="travel-rate-help">
          {currency === 'JPY' ? '100 JPY가 950원이면 9.5를 입력하세요.' : '원화 총비용을 직접 입력할 때는 생략할 수 있어요.'}
        </small>
      </>}
      <label htmlFor="travel-krw">{label}</label>
      <input id="travel-krw" type="number" inputMode="numeric" min="0" placeholder="원화 총비용 직접 입력"
        aria-describedby="travel-total-hint" value={manual ? form.krwAmount ?? '' : autoAmount ?? ''}
        onChange={event => onChange({ krwAmount: event.target.value, travelTotalMode: 'manual' })} />
      <div className="travel-total-hint" id="travel-total-hint">
        <span aria-live="polite">{error || hint}</span>
        {manual && <button type="button" onClick={() => onChange({ travelTotalMode: 'auto', krwAmount: '' })}>자동 계산</button>}
      </div>
    </div>
  );
}
