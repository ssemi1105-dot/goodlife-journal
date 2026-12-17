import { useEffect, useRef, useState } from 'react';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import FieldInput from './FieldInput';
import CategoryIcon from './ui/CategoryIcon';
import { X } from 'lucide-react';
import TcxImportPanel from './TcxImportPanel';
import { calcInvestment, calcKpass, calcSoldInvestment, deliveryPayment, deliverySubtotal, diningPayment, formatInvestmentValue, formatMoney, previewInvestmentBuy, getInvestmentRecordType, getKpassMonth, getKpassRecordDate, getMeetingName, getSalaryNet, isMovieRecord, recordDate, toNumber, todayIso } from '../utils/recordUtils';
import { travelCosts } from '../utils/travelCosts';
import TravelTotalField from './ui/TravelTotalField';
import { useRecordDraft } from '../hooks/useRecordDraft';
import { restoreDraftFields } from '../services/recordDrafts';
import './record-draft.css';
import { searchKisSymbol } from '../services/kisApiClient';
import { analyzeReceipt, getReceiptOrders, toGoodlifeFormat } from '../services/receiptOcrClient';
import {
  DEFAULT_WEATHER_LOCATION,
  fetchWeatherForDate,
  getWeatherTargetDate,
  isWeatherEnabledCategory,
  isValidWeatherCode,
  searchWeatherLocation,
} from '../services/weatherClient';

function buildInitialForm(category, record, initialData = null) {
  const base = Object.fromEntries(category.fields.map((field) => {
    if (['tags', 'multiChoice', 'lineItems', 'photos'].includes(field.type)) return [field.id, []];
    if (field.type === 'rating') return [field.id, 0];
    if (field.type === 'boolean') return [field.id, false];
    if (field.type === 'dateRange') return [field.id, { start: '', end: '' }];
    return [field.id, ''];
  }));
  const data = record?.data || initialData || {};
  const initial = {
    ...base,
    ...data,
    date: (record && recordDate(record)) || data.date || todayIso(),
    photo: record?.photoUrl || '',
    photoPath: data.photoPath || null,
  };
  if (data.weather || record?.weather_code !== null && record?.weather_code !== undefined) {
    initial.weather = data.weather || {
      weatherCode: record?.weather_code ?? null,
      weatherLabel: record?.weather_label || '',
      temperatureMax: record?.temperature_max ?? null,
      temperatureMin: record?.temperature_min ?? null,
      locationName: record?.weather_location || DEFAULT_WEATHER_LOCATION.name,
      latitude: record?.weather_latitude ?? DEFAULT_WEATHER_LOCATION.latitude,
      longitude: record?.weather_longitude ?? DEFAULT_WEATHER_LOCATION.longitude,
      fetchedAt: record?.weather_fetched_at || null,
      date: data.weather?.date || record?.occurred_on || data.date || '',
    };
  }
  category.fields.forEach((field) => {
    if (field.type === 'dateRange') {
      initial[field.id] = {
        start: data[field.startId] || data.startDate || data.date || initial.date || '',
        end: data[field.endId] || data.endDate || '',
      };
    }
  });
  if (category.id === 'meeting' && record) initial.meetingName = getMeetingName(record);
  if (category.id === 'hospital') {
    initial.hospitalName = data.hospitalName || data.hospital || '';
    initial.medicalCost = data.medicalCost || data.amount || '';
    initial.insuranceRefund = data.insuranceRefund || '';
    initial.netMedicalCost = data.netMedicalCost || data.amount || '';
  }
  if (category.id === 'salary') {
    initial.salaryBasis = data.salaryBasis || (data.netAmount !== undefined && data.netAmount !== '' ? '세후' : '세전');
    initial.netAmount = String(getSalaryNet(initial));
  }
  if (category.id === 'investment') {
    const recordType = getInvestmentRecordType(data);
    initial.recordType = recordType;
    initial.symbol = data.symbol || data.ticker || '';
    initial.assetName = data.assetName || '';
    initial.market = data.market || 'KR';
    initial.avgBuyPrice = data.avgBuyPrice || data.buyPrice || '';
    initial.quantity = data.quantity || '';
    initial.currentPrice = data.currentPrice || '';
    initial.targetPrice = data.targetPrice || '';
    initial.sellDate = data.sellDate || data.date || todayIso();
    initial.soldQuantity = data.soldQuantity || '';
    initial.sellPrice = data.sellPrice || '';
    initial.feeTax = data.feeTax || '';
    initial.buyAmount = data.buyAmount || (toNumber(initial.avgBuyPrice) * toNumber(initial.quantity) || '');
    initial.currentAmount = data.currentAmount || (toNumber(initial.currentPrice) * toNumber(initial.quantity) || '');
    initial.sellAmount = data.sellAmount || (toNumber(initial.sellPrice) * toNumber(initial.soldQuantity) || '');
    initial.realizedProfit = data.realizedProfit || '';
    initial.realizedProfitRate = data.realizedProfitRate || '';
  }
  if (category.id === 'delivery') {
    Object.assign(initial, deliveryPayment(data, record?.amount));
  }
  if (category.id === 'dining' && record) {
    const items = Array.isArray(data.menuItems) ? data.menuItems.filter(Boolean) : [];
    initial.menuItems = items.map(item => typeof item === 'string' ? { name: item } : item);
    const total = diningPayment(data, record.amount).diningTotal;
    if (total && (!items.length || !diningPayment(initial).diningTotal)) {
      initial.menuItems.push({ name: items.length ? '기존 식사 총액' : '', quantity: 1, unitPrice: total });
    }
  }
  if (category.id === 'overseasTravel') {
    const { travelTotalMode, krwAmount } = travelCosts(data, record?.amount);
    Object.assign(initial, { travelTotalMode, krwAmount });
  }
  if (category.id === 'shopping') {
    initial.productItems = data.productItems?.length ? data.productItems : data.product ? [{ name: data.product, amount: data.amount || '' }] : data.items || [];
  }
  if (category.id === 'kpass') {
    const currentMonth = todayIso().slice(0, 7);
    const kpass = calcKpass(data);
    initial.date = record ? getKpassRecordDate(record) : data.date || initial.date;
    const savedMonth = record ? getKpassMonth(record) : null;
    initial.yearMonth = record ? (savedMonth === 'unknown' ? '' : savedMonth) : data.yearMonth || currentMonth;
    initial.netCost = data.netCost ?? (kpass.chargeAmount > 0 || kpass.refundAmount > 0 ? String(kpass.netCost) : '');
    initial.refundRate = data.refundRate ?? (kpass.chargeAmount > 0 ? String(kpass.refundRate) : '');
  }
  if (category.id === 'annual_leave') {
    const currentYear = String(new Date().getFullYear());
    initial.recordType = data.recordType || '';
    initial.year = data.year || currentYear;
    initial.date = data.date || record?.occurred_on || todayIso();
  }
  if (category.id === 'fishing') {
    initial.catchCount = data.catchCount || data.count || '';
    initial.targetFish = data.targetFish || data.fishTypes || [];
  }
  return initial;
}

function weatherMatchesForm(form, date) {
  const weather = form.weather || {};
  const latitude = weather.latitude ?? DEFAULT_WEATHER_LOCATION.latitude;
  const longitude = weather.longitude ?? DEFAULT_WEATHER_LOCATION.longitude;
  return Boolean(
    weather.fetchedAt
    && isValidWeatherCode(weather.weatherCode)
    && weather.weatherLabel
    && weather.date === date
    && Number(weather.latitude) === Number(latitude)
    && Number(weather.longitude) === Number(longitude),
  );
}

async function withTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = window.setTimeout(() => resolve(null), ms); })]);
  } finally {
    window.clearTimeout(timer);
  }
}

function DiningSettlement({ form, onChange }) {
  const { diningTotal, personalAmount, equalShare } = diningPayment(form);
  const split = form.payRelation === '더치페이';
  const hasCount = Number.isInteger(Number(form.peopleCount)) && Number(form.peopleCount) >= 2;
  return (
    <div className="dining-settlement">
      <div><span>식사 총액</span><strong>{formatMoney(diningTotal)}</strong></div>
      <div aria-live="polite"><span>내 부담금</span><strong>{split && !hasCount ? '인원수 입력 필요' : formatMoney(personalAmount)}</strong></div>
      {split && hasCount && <label>
        <span>직접 낸 금액이 다르면 입력하세요.</span>
        <input type="number" inputMode="numeric" min="0" max={diningTotal} value={form.diningShare ?? ''}
          aria-label="내 부담금 직접 입력" placeholder={`균등 분할 ${formatMoney(equalShare)}`}
          onChange={event => onChange(event.target.value)} />
      </label>}
    </div>
  );
}

function DeliveryTotalField({ form, label, onChange, onReset }) {
  const manual = form.deliveryTotalMode === 'manual';
  const subtotal = deliverySubtotal(form);
  return (
    <div className="field delivery-payment">
      <label htmlFor="delivery-paid">{label}</label>
      <input id="delivery-paid" type="number" inputMode="numeric" placeholder="0"
        value={manual ? form.totalAmount : subtotal || ''}
        aria-describedby="delivery-payment-hint" onChange={event => onChange(event.target.value)} />
      <div className="delivery-payment-hint" id="delivery-payment-hint">
        {manual ? <>
          <span>직접 입력 · 메뉴와 배달료 합계 {formatMoney(subtotal)}</span>
          <button type="button" onClick={onReset}>자동 계산</button>
        </> : <span>메뉴와 배달료를 자동으로 더해요. 할인받았다면 실제 결제액을 입력하세요.</span>}
      </div>
    </div>
  );
}

function BuyPreview({ records, form, record }) {
  const preview = previewInvestmentBuy(records, form, record);
  if (!preview) return null;
  const price = value => formatInvestmentValue(value, form.market, true);
  const quantity = value => value.toLocaleString('ko-KR', { maximumFractionDigits: 6 }) + '주';
  const { before, after, error, warning } = preview;
  return (
    <aside className="investment-buy-preview" aria-live="polite">
      {before && <small>현재 {quantity(before.quantity)} · 평단가 {price(before.avgBuyPrice)}</small>}
      {error ? <small>{error}</small> : after ? <>
        <div><span>예상 평단가</span><strong>{price(after.avgBuyPrice)}</strong></div>
        <div><span>예상 보유수량</span><strong>{quantity(after.quantity)}</strong></div>
        <div><span>이번 매수금액</span><strong>{formatInvestmentValue(toNumber(form.quantity) * toNumber(form.avgBuyPrice), form.market)}</strong></div>
      </> : <small>{toNumber(form.quantity) > 0 && toNumber(form.avgBuyPrice) > 0 ? '거래 반영 후 남은 수량이 없습니다.' : '이번에 매수한 단가와 수량만 입력하세요.'}</small>}
      {warning && <small className="investment-history-note">{warning}</small>}
    </aside>
  );
}

function DraftPrompt({ draft, onResume }) {
  const [confirm, setConfirm] = useState(false);
  const count = draft.pending.fields.photos?.length || 0;
  const busy = draft.status !== 'pending';
  const saved = new Date(draft.pending.updatedAt).toLocaleString('ko-KR', {
    month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  return (
    <section className="record-draft" aria-label="임시저장한 기록">
      <strong>{confirm ? '임시저장한 내용을 지울까요?' : draft.stale ? '원본 기록이 변경됐어요' : '작성하던 기록이 있어요'}</strong>
      <p>{saved} · 이 기기{count > 0 ? ' · 사진 ' + count + '장' : ''}</p>
      {draft.stale && <p>다른 수정 내용을 보호하기 위해 이전 임시저장본은 불러올 수 없어요.</p>}
      {confirm && <p>이 기기에 임시저장한 내용만 삭제해요. 삭제하면 되돌릴 수 없어요.</p>}
      <div>
        {confirm ? <>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(false)}>돌아가기</button>
          <button type="button" className="secondary-button danger" disabled={busy} onClick={draft.discard}>삭제 확인</button>
        </> : <>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(true)}>임시저장 삭제</button>
          {!draft.stale && <button type="button" className="primary-button" disabled={busy} onClick={onResume}>이어쓰기</button>}
        </>}
      </div>
    </section>
  );
}

export default function RecordModal({ userId, categoryId, record, initialData = null, investmentRecords = [], fieldSuggestions = {}, onClose, onSave, onImportWorkout }) {
  const category = CATEGORY_MAP[categoryId];
  const draft = useRecordDraft(userId, category, record, initialData);
  const positionTrade = categoryId === 'investment' && !record && Boolean(initialData?.recordType);
  const [form, setForm] = useState(() => buildInitialForm(category, record, initialData));
  const formRef = useRef(form);
  const draftId = useRef(crypto.randomUUID());
  const savingRef = useRef(false);
  const mounted = useRef(false);
  const processingRef = useRef('');
  const [processing, setProcessing] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importingWorkout, setImportingWorkout] = useState(false);
  const [symbolSearching, setSymbolSearching] = useState(false);
  const [symbolResults, setSymbolResults] = useState([]);
  const [symbolMessage, setSymbolMessage] = useState('');
  const [formRevision, setFormRevision] = useState(0);
  const lastSymbolLookupRef = useRef('');
  const receiptInputRef = useRef(null);
  const formBody = useRef(null);
  const [receiptBatch, setReceiptBatch] = useState(null);
  const selectingOrder = Boolean(receiptBatch && !receiptBatch.selected);
  const hasNextOrder = !record && receiptBatch?.selected && receiptBatch.orders.length > 1;
  const receiptLoading = processing === 'receipt';
  const [receiptError, setReceiptError] = useState('');
  const [receiptMessage, setReceiptMessage] = useState('');
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherMessage, setWeatherMessage] = useState('');
  const [locationSearching, setLocationSearching] = useState(false);
  const [locationResults, setLocationResults] = useState([]);
  const [locationMessage, setLocationMessage] = useState('');
  const weatherFetchKeyRef = useRef('');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const nextForm = buildInitialForm(category, record, initialData);
    formRef.current = nextForm;
    setForm(nextForm);
    setFormRevision((revision) => revision + 1);
    setReceiptMessage('');
    setWeatherMessage('');
    setLocationResults([]);
    setLocationMessage('');
    weatherFetchKeyRef.current = '';
  }, [category, record, initialData]);

  const investmentRecordType = categoryId === 'investment' ? getInvestmentRecordType(form) : '';
  const soldInvestment = categoryId === 'investment' ? calcSoldInvestment(form) : null;
  const hospitalNet = categoryId === 'hospital' ? Math.max(0, toNumber(form.medicalCost) - toNumber(form.insuranceRefund)) : 0;

  useEffect(() => {
    if (draft.blocked || categoryId !== 'investment' || positionTrade) return undefined;
    const query = String(form.assetName || form.symbol || '').trim();
    if (query.length < 2) {
      setSymbolResults([]);
      setSymbolMessage('');
      return undefined;
    }

    const shouldSearchByName = Boolean(form.assetName && !form.symbol);
    const shouldSearchBySymbol = Boolean(form.symbol && !form.assetName && String(form.symbol).trim().length >= 4);
    if (!shouldSearchByName && !shouldSearchBySymbol) return undefined;

    const timer = window.setTimeout(() => {
      lookupInvestmentSymbol(query, { silent: true });
    }, 650);

    return () => window.clearTimeout(timer);
  }, [draft.blocked, categoryId, positionTrade, form.assetName, form.symbol]);

  useEffect(() => {
    if (draft.blocked || !isWeatherEnabledCategory(categoryId)) return undefined;
    const date = getWeatherTargetDate(categoryId, form);
    if (!date) return undefined;

    const weather = form.weather || {};
    const latitude = weather.latitude ?? DEFAULT_WEATHER_LOCATION.latitude;
    const longitude = weather.longitude ?? DEFAULT_WEATHER_LOCATION.longitude;
    const locationName = weather.locationName || DEFAULT_WEATHER_LOCATION.name;
    const fetchKey = `${categoryId}-${date}-${latitude}-${longitude}`;

    if (weatherFetchKeyRef.current === fetchKey) return undefined;
    if (
      weather.fetchedAt
      && weather.date === date
      && Number(weather.latitude) === Number(latitude)
      && Number(weather.longitude) === Number(longitude)
    ) {
      weatherFetchKeyRef.current = fetchKey;
      return undefined;
    }

    let cancelled = false;
    weatherFetchKeyRef.current = fetchKey;

    async function loadWeather() {
      setWeatherLoading(true);
      setWeatherMessage('');
      try {
        const nextWeather = await fetchWeatherForDate({ date, latitude, longitude, locationName });
        if (cancelled || !nextWeather) return;
        mergeFormPatch({ weather: { ...nextWeather, date } });
        setWeatherMessage(`${nextWeather.weatherLabel} · 최고 ${nextWeather.temperatureMax ?? '-'}°C`);
      } catch {
        if (!cancelled) setWeatherMessage('날씨를 불러오지 못했습니다.');
      } finally {
        if (!cancelled) setWeatherLoading(false);
      }
    }

    loadWeather();
    return () => {
      cancelled = true;
    };
  }, [
    draft.blocked,
    categoryId,
    form.date,
    form.startDate,
    form.recordType,
    form.weather?.latitude,
    form.weather?.longitude,
  ]);

  function applyDerivedValues(next, fieldId) {
    if (categoryId === 'video' && fieldId === 'title' && typeof next.title === 'object') {
      const type = next.title?.mediaType || next.title?.tmdbMediaType;
      if (type === 'movie') next.mediaType = '영화';
      else if (type === 'tv' && next.mediaType === '영화') next.mediaType = '';
    }
    if (categoryId === 'salary' && next.salaryBasis === '세전') {
      next.netAmount = String(getSalaryNet(next));
    }
    if (categoryId === 'overseasTravel' && fieldId === 'currency'
      && String(next.currency).trim().toUpperCase() !== String(formRef.current.currency || '').trim().toUpperCase()) {
      next.exchangeRate = '';
    }
    if (categoryId === 'hospital' && ['medicalCost', 'insuranceRefund'].includes(fieldId)) {
      next.netMedicalCost = String(Math.max(0, toNumber(next.medicalCost) - toNumber(next.insuranceRefund)));
    }
    if (categoryId === 'investment' && ['recordType', 'avgBuyPrice', 'quantity', 'currentPrice', 'buyAmount', 'currentAmount', 'soldQuantity', 'sellPrice', 'feeTax'].includes(fieldId)) {
      const type = getInvestmentRecordType(next);
      if (type === 'buy') {
        const buyAmount = toNumber(next.avgBuyPrice) * toNumber(next.quantity);
        const currentAmount = toNumber(next.currentPrice) * toNumber(next.quantity);
        next.buyAmount = buyAmount > 0 ? String(buyAmount) : '';
        next.currentAmount = currentAmount > 0 ? String(currentAmount) : '';
        next.profitLoss = currentAmount && buyAmount ? String(currentAmount - buyAmount) : '';
        next.profitLossRate = currentAmount && buyAmount ? String((currentAmount - buyAmount) / buyAmount * 100) : '';
      }
      if (type === 'sell') {
        const sold = calcSoldInvestment(next);
        next.buyAmount = sold.buyTotal > 0 ? String(sold.buyTotal) : next.buyAmount || '';
        next.sellAmount = sold.sellTotal > 0 ? String(sold.sellTotal) : next.sellAmount || '';
        next.realizedProfit = sold.buyTotal > 0 || sold.sellTotal > 0 ? String(sold.profit) : next.realizedProfit || '';
        next.realizedProfitRate = sold.buyTotal > 0 ? String(sold.rate) : '';
      }
    }
    if (categoryId === 'kpass' && ['chargeAmount', 'refundAmount'].includes(fieldId)) {
      const kpass = calcKpass(next);
      next.netCost = String(kpass.netCost);
      next.refundRate = String(kpass.refundRate);
    }
    return next;
  }

  function isFieldVisible(field) {
    if (categoryId === 'dining' && field.id === 'peopleCount') return form.payRelation === '더치페이';
    if (categoryId === 'workout' && field.readOnly) return false;
    if (categoryId === 'video' && isMovieRecord(form) && ['watchPeriod', 'episodeStart', 'episodeEnd'].includes(field.id)) {
      return false;
    }
    if (categoryId === 'investment') {
      if (positionTrade && ['recordType', 'market', 'investmentType', 'assetName', 'symbol'].includes(field.id)) return false;
      if (positionTrade && initialData.recordType === 'sell' && ['date', 'avgBuyPrice'].includes(field.id)) return false;
      const always = ['date', 'recordType', 'investmentType', 'market', 'assetName', 'symbol', 'rating', 'memo'];
      if (always.includes(field.id)) return true;
      const type = getInvestmentRecordType(form);
      if (type === 'buy') {
        return ['avgBuyPrice', 'quantity', 'currentPrice'].includes(field.id);
      }
      if (type === 'watch') {
        return ['currentPrice', 'targetPrice'].includes(field.id);
      }
      if (type === 'sell') {
        return ['sellDate', 'avgBuyPrice', 'soldQuantity', 'sellPrice', 'feeTax', 'buyAmount', 'sellAmount', 'realizedProfit', 'realizedProfitRate'].includes(field.id);
      }
    }
    if (categoryId !== 'annual_leave') return true;
    if (field.id === 'recordType' || field.id === 'memo') return true;
    if (!form.recordType) return false;
    if (form.recordType === 'grant') return ['year', 'grantDays'].includes(field.id);
    if (form.recordType === 'use') return ['date', 'days', 'reason'].includes(field.id);
    return true;
  }

  function prepareFormForSave(currentForm) {
    if (categoryId === 'investment') {
      const type = getInvestmentRecordType(currentForm);
      const next = {
        ...currentForm,
        recordType: type,
        market: currentForm.market || 'KR',
      };
      delete next.availableQuantity;
      if (type === 'buy') {
        const investmentCalc = calcInvestment(next);
        next.buyAmount = String(investmentCalc.buyTotal || '');
        next.currentAmount = String(investmentCalc.currentTotal || '');
        next.profitLoss = investmentCalc.currentPrice ? String(investmentCalc.profit) : '';
        next.profitLossRate = investmentCalc.currentPrice ? String(investmentCalc.rate) : '';
        delete next.targetPrice;
        delete next.sellDate;
        delete next.soldQuantity;
        delete next.sellPrice;
        delete next.sellAmount;
        delete next.feeTax;
        delete next.realizedProfit;
        delete next.realizedProfitRate;
      }
      if (type === 'watch') {
        delete next.avgBuyPrice;
        delete next.quantity;
        delete next.buyAmount;
        delete next.currentAmount;
        delete next.profitLoss;
        delete next.profitLossRate;
        delete next.sellDate;
        delete next.soldQuantity;
        delete next.sellPrice;
        delete next.sellAmount;
        delete next.feeTax;
        delete next.realizedProfit;
        delete next.realizedProfitRate;
      }
      if (type === 'sell') {
        const sold = calcSoldInvestment(next);
        next.sellAmount = String(sold.sellTotal || '');
        next.buyAmount = String(sold.buyTotal || '');
        next.realizedProfit = String(sold.profit || 0);
        next.realizedProfitRate = sold.buyTotal > 0 ? String(sold.rate) : '';
        next.date = next.sellDate || next.date;
        delete next.quantity;
        delete next.currentPrice;
        delete next.currentAmount;
        delete next.targetPrice;
        delete next.profitLoss;
        delete next.profitLossRate;
      }
      return next;
    }
    if (categoryId === 'kpass') {
      const kpass = calcKpass(currentForm);
      return {
        ...currentForm,
        yearMonth: String(currentForm.yearMonth || '').trim(),
        netCost: String(kpass.netCost),
        refundRate: String(kpass.refundRate),
      };
    }
    if (categoryId === 'annual_leave') {
      if (currentForm.recordType === 'grant') {
        const { date, days, reason, ...grantData } = currentForm;
        return grantData;
      }
      if (currentForm.recordType === 'use') {
        const { year, grantDays, ...useData } = currentForm;
        return useData;
      }
    }
    return currentForm;
  }

  function setWeatherField(fieldId, value) {
    const isCoordinateChange = fieldId === 'latitude' || fieldId === 'longitude';
    const nextWeather = {
      ...(formRef.current.weather || {}),
      locationName: formRef.current.weather?.locationName || DEFAULT_WEATHER_LOCATION.name,
      latitude: formRef.current.weather?.latitude ?? DEFAULT_WEATHER_LOCATION.latitude,
      longitude: formRef.current.weather?.longitude ?? DEFAULT_WEATHER_LOCATION.longitude,
      [fieldId]: value,
      ...(isCoordinateChange ? {
        weatherCode: null,
        weatherLabel: '',
        temperatureMax: null,
        temperatureMin: null,
      } : {}),
      fetchedAt: null,
    };
    weatherFetchKeyRef.current = '';
    setField('weather', nextWeather);
  }

  async function searchLocation(query = formRef.current.weather?.locationName) {
    const keyword = String(query || '').trim();
    if (keyword.length < 2) {
      setLocationResults([]);
      setLocationMessage('두 글자 이상 입력해주세요.');
      return;
    }

    setLocationSearching(true);
    setLocationMessage('');
    try {
      const results = await searchWeatherLocation(keyword);
      setLocationResults(results);
      setLocationMessage(results.length > 0 ? '검색 결과를 선택하면 위도/경도가 자동으로 바뀝니다.' : '검색 결과가 없습니다.');
    } catch (err) {
      setLocationResults([]);
      setLocationMessage(err.message || '위치 검색에 실패했습니다.');
    } finally {
      setLocationSearching(false);
    }
  }

  function applyWeatherLocation(location) {
    const nextWeather = {
      ...(formRef.current.weather || {}),
      locationName: location.name,
      latitude: location.latitude,
      longitude: location.longitude,
      weatherCode: null,
      weatherLabel: '',
      temperatureMax: null,
      temperatureMin: null,
      fetchedAt: null,
    };
    setLocationResults([]);
    setLocationMessage('위치가 적용되었습니다.');
    weatherFetchKeyRef.current = '';
    setField('weather', nextWeather);
  }

  function setField(fieldId, value) {
    const next = applyDerivedValues({ ...formRef.current, [fieldId]: value }, fieldId);
    // Keep an untouched, single-day range in step with the main date.
    // A separately selected period stays independent.
    if (fieldId === 'date') {
      const range = category.fields.find(field => field.type === 'dateRange');
      if (range) {
        const previous = formRef.current;
        const start = previous[range.startId] || previous[range.id]?.start;
        const end = previous[range.endId] || previous[range.id]?.end;
        if ((!start || start === previous.date) && !end) {
          next[range.id] = { start: value, end: '' };
          if (previous[range.startId]) next[range.startId] = value;
        }
      }
    }
    if (categoryId === 'dining' && fieldId === 'payRelation' && value !== '더치페이') delete next.diningShare;
    formRef.current = next;
    setForm(next);
    draft.remember(next, draftId.current, receiptBatch);
  }

  function setFieldDraft(fieldId, value) {
    formRef.current = applyDerivedValues({ ...formRef.current, [fieldId]: value }, fieldId);
    draft.remember(formRef.current, draftId.current, receiptBatch);
    if ((fieldId === 'menuItems' && ['delivery', 'dining'].includes(categoryId)) || fieldId === 'localExpenses') setForm(formRef.current);
  }

  function mergeFormPatch(patch, batch = receiptBatch, immediate = false) {
    let next = { ...formRef.current, ...patch };
    Object.keys(patch).forEach((fieldId) => {
      next = applyDerivedValues(next, fieldId);
    });
    formRef.current = next;
    setForm(next);
    if (!patch.weather) draft.remember(next, draftId.current, batch, immediate);
  }

  async function resumeDraft() {
    const saved = draft.pending;
    if (!await draft.resume()) return;
    const next = restoreDraftFields(formRef.current, saved.fields, positionTrade);
    draftId.current = saved.draftId;
    formRef.current = applyDerivedValues(next, 'recordType');
    setForm(formRef.current);
    setReceiptBatch(saved.receiptBatch);
  }

  function changeReceiptBatch(batch) {
    setReceiptBatch(batch);
    draft.remember(formRef.current, draftId.current, batch);
  }

  async function ensureWeatherBeforeSave() {
    if (!isWeatherEnabledCategory(categoryId)) return;
    const date = getWeatherTargetDate(categoryId, formRef.current);
    if (date && weatherMatchesForm(formRef.current, date)) return;

    const weather = formRef.current.weather || {};
    const latitude = weather.latitude ?? DEFAULT_WEATHER_LOCATION.latitude;
    const longitude = weather.longitude ?? DEFAULT_WEATHER_LOCATION.longitude;
    const locationName = weather.locationName || DEFAULT_WEATHER_LOCATION.name;
    formRef.current = { ...formRef.current, weather: { date, latitude, longitude, locationName } };
    if (!date) return;

    setWeatherLoading(true);
    try {
      const nextWeather = await withTimeout(
        fetchWeatherForDate({ date, latitude, longitude, locationName }),
        1800,
      );
      if (!nextWeather) return;
      formRef.current = {
        ...formRef.current,
        weather: { ...nextWeather, date },
      };
      setForm(formRef.current);
    } catch {
      // 날씨는 보조 정보라 실패해도 기록 저장은 계속 진행한다.
    } finally {
      setWeatherLoading(false);
    }
  }

  function applySymbolResult(result) {
    if (!result) return;
    mergeFormPatch({
      symbol: result.symbol || result.code || '',
      assetName: result.name || result.assetName || '',
      market: result.market || formRef.current.market || 'KR',
    });
    setSymbolResults([]);
    setSymbolMessage(result.name && result.symbol ? `${result.name} (${result.symbol}) 적용됨` : '종목 정보가 적용되었습니다.');
  }

  async function lookupInvestmentSymbol(query, options = {}) {
    const keyword = String(query || '').trim();
    if (!keyword || symbolSearching) return;
    if (options.silent && lastSymbolLookupRef.current === keyword) return;
    lastSymbolLookupRef.current = keyword;

    setSymbolSearching(true);
    if (!options.silent) setSymbolMessage('');
    try {
      const results = await searchKisSymbol(keyword);
      setSymbolResults(results);
      if (results.length === 1) {
        applySymbolResult(results[0]);
      } else if (results.length > 1) {
        setSymbolMessage('검색 결과를 선택해주세요.');
      } else if (!options.silent) {
        setSymbolMessage('검색 결과가 없습니다. 종목명 또는 종목코드를 확인해주세요.');
      }
    } catch (err) {
      if (!options.silent) setSymbolMessage(err.message || '종목 검색에 실패했습니다.');
    } finally {
      setSymbolSearching(false);
    }
  }

  async function ensureInvestmentSymbolBeforeSave() {
    if (categoryId !== 'investment') return true;
    const current = formRef.current;
    const type = getInvestmentRecordType(current);
    const assetName = String(current.assetName || '').trim();
    const symbol = String(current.symbol || '').trim();

    if (!assetName && !symbol) {
      setError('종목명이나 종목코드 중 하나는 입력해주세요.');
      return false;
    }

    if (positionTrade || (symbol && assetName)) return true;
    if (type === 'sell' && symbol) return true;
    if (type === 'sell' && assetName && !symbol) return true;

    const keyword = assetName || symbol;
    setSymbolSearching(true);
    setSymbolMessage('');
    try {
      const results = await searchKisSymbol(keyword);
      setSymbolResults(results);
      if (results.length === 1) {
        const result = results[0];
        const next = {
          ...formRef.current,
          symbol: result.symbol || result.code || formRef.current.symbol || '',
          assetName: result.name || result.assetName || formRef.current.assetName || '',
          market: result.market || formRef.current.market || 'KR',
        };
        formRef.current = applyDerivedValues(next, 'symbol');
        setForm(formRef.current);
        setSymbolResults([]);
        setSymbolMessage(`${formRef.current.assetName || formRef.current.symbol} 종목 정보가 적용되었습니다.`);
        return true;
      }
      if (symbol && !assetName) {
        return true;
      }
      if (results.length > 1) {
        setError('검색 결과가 여러 개입니다. 아래 결과에서 종목을 먼저 선택해주세요.');
        setSymbolMessage('검색 결과를 선택해주세요.');
        return false;
      }
      setError('종목 정보를 찾지 못했습니다. 종목명이나 종목코드를 확인해주세요.');
      setSymbolMessage('검색 결과가 없습니다.');
      return false;
    } catch (err) {
      if (symbol && !assetName) return true;
      setError(err.message || '종목 검색에 실패했습니다.');
      return false;
    } finally {
      setSymbolSearching(false);
    }
  }

  function markProcessing(task) {
    // Guard submit synchronously, including Enter or a submit event before React repaints.
    processingRef.current = task;
    setProcessing(task);
  }

  function applyReceiptOrder(order, orders, fresh = false) {
    if (fresh) {
      // Each subsequent order is a new draft. Never carry over a photo, rating or user memo.
      draftId.current = crypto.randomUUID();
      formRef.current = buildInitialForm(category, null);
      setWeatherMessage('');
      setLocationMessage('');
      setLocationResults([]);
    }
    const { fields } = order;
    const current = formRef.current;
    const multiple = fresh || orders.length > 1;
    const batch = multiple ? { orders, selected: order } : null;
    mergeFormPatch({
      store: fields.store || current.store || '',
      date: fields.date || (multiple ? '' : current.date),
      productItems: fields.productItems,
      discountAmount: fields.discountAmount,
      paymentMethod: fields.paymentMethod || current.paymentMethod || '',
      memo: current.memo || fields.memo,
    }, batch, fresh);
    setReceiptBatch(batch);
    setFormRevision(revision => revision + 1);
    setError('');
    setReceiptError('');
    setReceiptMessage(`${fields.date || '주문일 확인 필요'} · ${fields.productItems.length}개 상품 인식`);
    if (multiple) formBody.current?.scrollTo({ top: 0 });
  }

  async function handleReceiptFiles(event) {
    const files = Array.from(event.target.files || []).filter((file) => file.type?.startsWith('image/'));
    event.target.value = '';
    if (!files.length || savingRef.current || processingRef.current) return;
    if (files.length > 5) {
      setReceiptError('영수증은 한 번에 5장까지 인식할 수 있습니다.');
      return;
    }

    markProcessing('receipt');
    setReceiptError('');
    setReceiptMessage('');
    try {
      const result = await analyzeReceipt(files);
      if (!mounted.current) return;
      const orders = getReceiptOrders(result).map(order => ({
        ...order, fields: toGoodlifeFormat(result, order.indexes),
      }));
      if (!orders.length) throw new Error('인식된 상품이 없습니다.');
      if (orders.length === 1) applyReceiptOrder(orders[0], orders);
      else {
        changeReceiptBatch({ orders, selected: null });
        setError('');
        formBody.current?.scrollTo({ top: 0 });
      }
    } catch {
      if (mounted.current) setReceiptError('영수증을 인식하지 못했습니다. 입력 내용은 유지됩니다. 사진을 다시 선택하거나 직접 입력해주세요.');
    } finally {
      if (mounted.current) markProcessing('');
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (draft.blocked || savingRef.current || processingRef.current || importingWorkout || selectingOrder) return;
    setError('');
    const missing = category.fields.find((field) => field.required && isFieldVisible(field) && !formRef.current[field.id]);
    if (missing) {
      setError(`${missing.label} 항목을 입력해주세요.`);
      return;
    }
    if (categoryId === 'dining' && formRef.current.payRelation === '더치페이') {
      const people = Number(formRef.current.peopleCount);
      if (!Number.isInteger(people) || people < 2) {
        setError('더치페이는 본인을 포함해 2명 이상의 인원수를 입력해주세요.');
        return;
      }
      const { diningTotal, personalAmount } = diningPayment(formRef.current);
      if (personalAmount < 0 || personalAmount > diningTotal) {
        setError('내 부담금은 식사 총액 안에서 입력해주세요.');
        return;
      }
    }
    if (categoryId === 'overseasTravel') {
      const { error: costError } = travelCosts(formRef.current);
      if (costError) {
        setError(costError);
        return;
      }
    }
    if (categoryId === 'delivery' && formRef.current.deliveryTotalMode === 'manual' && formRef.current.totalAmount === '') {
      setError('총 결제금액을 입력하거나 자동 계산을 선택해주세요.');
      return;
    }
    if (categoryId === 'kpass' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(formRef.current.yearMonth).trim())) {
      setError('연월은 YYYY-MM 형식으로 입력해주세요. 예: 2026-10');
      return;
    }

    if (categoryId === 'investment') {
      const current = formRef.current;
      const kind = getInvestmentRecordType(current);
      if (kind === 'buy' && (toNumber(current.avgBuyPrice) <= 0 || toNumber(current.quantity) <= 0)) {
        setError('매수단가와 매수수량은 0보다 크게 입력해주세요.');
        return;
      }
      if (kind === 'sell' && (toNumber(current.sellPrice) <= 0 || toNumber(current.feeTax) < 0)) {
        setError('매도가와 수수료를 확인해주세요.');
        return;
      }
      if (current.currentPrice && toNumber(current.currentPrice) <= 0 && kind !== 'sell') {
        setError('현재가를 모르시면 입력칸을 비워주세요.');
        return;
      }
    }
    savingRef.current = true;
    draft.flush();
    setSaving(true);
    try {
      if (categoryId === 'investment' && getInvestmentRecordType(formRef.current) === 'sell') {
        const soldQuantity = toNumber(formRef.current.soldQuantity);
        const availableQuantity = toNumber(formRef.current.availableQuantity);
        if (soldQuantity <= 0) {
          setError('매도수량을 입력해주세요.');
          setSaving(false);
          return;
        }
        if (availableQuantity > 0 && soldQuantity > availableQuantity + 0.0000001) {
          setError(`매도 가능한 수량은 ${availableQuantity.toLocaleString('ko-KR')}주입니다.`);
          setSaving(false);
          return;
        }
      }
      const investmentReady = await ensureInvestmentSymbolBeforeSave();
      if (!investmentReady) {
        setSaving(false);
        return;
      }
      await ensureWeatherBeforeSave();
      await onSave(categoryId, prepareFormForSave(formRef.current), record, draftId.current);
      if (hasNextOrder) {
        const remaining = receiptBatch.orders.filter(order => order !== receiptBatch.selected);
        applyReceiptOrder(remaining[0], remaining, true);
      } else {
        draft.clear();
        if (mounted.current) onClose();
      }
    } catch (err) {
      setError(err.message || '저장에 실패했습니다. 입력 내용은 그대로 유지됩니다.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop record-form-backdrop" role="presentation">
      <form className="record-modal" role="dialog" aria-modal="true" aria-label={`${category.label} 기록`} data-transition-surface="form-surface" style={{ viewTransitionName: 'form-surface' }} onSubmit={submit}>
        <header className="modal-header">
          <CategoryIcon categoryId={categoryId} />
          <div>
            <p className="eyebrow">{record ? '기록 수정' : '새 기록'}
              {draft.status === 'saved' && <span className="record-draft-status"> · 이 기기에 임시저장됨</span>}
            </p>
            <h2>{positionTrade ? (investmentRecordType === 'buy' ? '추가 매수' : '매도') : category.label}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="닫기" disabled={saving}><X size={22} aria-hidden="true" /></button>
        </header>

        <div className="record-form-body" ref={formBody}>
        {draft.pending && <DraftPrompt draft={draft} onResume={resumeDraft} />}
        {draft.status === 'unavailable' && <p className="form-error" role="alert">이 기기에 임시저장할 수 없어요. 닫기 전에 기록을 저장해주세요.</p>}
        <fieldset disabled={draft.blocked || saving || receiptLoading}>
        {receiptBatch && <section className="receipt-orders" aria-label="영수증 주문일">
          {selectingOrder ? <>
            <strong>적용할 주문일을 선택하세요</strong>
            <p>{record ? '선택한 주문으로 이 기록의 날짜와 상품을 바꿉니다.' : '선택한 날짜부터 상품을 확인하고 날짜별로 따로 저장합니다.'}</p>
            {receiptBatch.orders.map((order, index) => (
              <button type="button" key={order.indexes[0]} className="receipt-order" disabled={Boolean(processing)}
                onClick={() => applyReceiptOrder(order, receiptBatch.orders)}>
                <span>{order.date || `날짜 미확인 · 묶음 ${index + 1}`}<small>{order.fields.productItems[0].name}{order.itemCount > 1 ? ` 외 ${order.itemCount - 1}개` : ''}</small></span>
                <strong>{formatMoney(order.amount)}</strong>
              </button>
            ))}
            <button type="button" className="receipt-dismiss" onClick={() => changeReceiptBatch(null)}>선택하지 않고 직접 입력</button>
          </> : <>
            <strong role="status">{receiptBatch.selected.date || '주문일을 입력하세요'} · {receiptBatch.selected.itemCount}개 상품</strong>
            <p>{record ? '선택한 주문만 이 기록에 반영합니다.' : hasNextOrder ? `현재 주문 저장 후 ${receiptBatch.orders.length - 1}건이 남습니다. 다음 주문은 별도로 저장하세요.` : '이전 주문을 저장했습니다. 마지막 주문을 확인하세요.'}</p>
            {receiptBatch.orders.length > 1 && <button type="button" className="receipt-dismiss" disabled={Boolean(processing)}
              onClick={() => changeReceiptBatch({ ...receiptBatch, selected: null })}>주문일 다시 선택</button>}
          </>}
        </section>}
        {positionTrade && (
          <div className="trade-symbol">
            <strong>{form.assetName || form.symbol}</strong>
            <small>{[form.symbol, form.market === 'US' ? '미국 · USD' : '국내 · 원'].filter(Boolean).join(' · ')}</small>
            {investmentRecordType === 'sell' && <small>보유 {form.availableQuantity}주 · 평단가 {formatInvestmentValue(form.avgBuyPrice, form.market, true)}</small>}
          </div>
        )}
        {categoryId === 'workout' && !record && <TcxImportPanel onImport={onImportWorkout} onComplete={onClose} onBusyChange={setImportingWorkout} disabled={saving} />}
        <div className="field-grid" key={draftId.current}>
          {category.fields.map((field) => {
            if (categoryId === 'salary' && field.id === 'bonusAmount' && !form.bonus) return null;
            if (!isFieldVisible(field)) return null;
            if (categoryId === 'overseasTravel' && field.id === 'krwAmount') {
              return <TravelTotalField key={field.id} form={form} label={field.label} onChange={mergeFormPatch} />;
            }
            if (categoryId === 'delivery' && field.id === 'totalAmount') {
              return <DeliveryTotalField key={field.id} form={form} label={field.label}
                onChange={totalAmount => mergeFormPatch({ totalAmount, deliveryTotalMode: 'manual' })}
                onReset={() => mergeFormPatch({ deliveryTotalMode: 'auto' })} />;
            }
            const fieldKey = categoryId === 'shopping' && field.id === 'productItems' ? `${field.id}-${formRevision}` : field.id;
            const fieldLabel = categoryId === 'video' && field.id === 'date' && isMovieRecord(form) ? '시청일'
              : field.id === 'avgBuyPrice' && investmentRecordType === 'sell' ? '평단가' : field.label;
            const input = (
              <div className="field" key={fieldKey}>
                <span>{fieldLabel}{field.required && <b> *</b>}</span>
                <FieldInput
                  field={categoryId === 'salary' && field.id === 'netAmount' && form.salaryBasis === '세전' ? { ...field, readOnly: true } : field}
                  value={field.type === 'dateRange' ? { start: form[field.startId] || form[field.id]?.start || '', end: form[field.endId] || form[field.id]?.end || '' } : form[field.id]}
                  onChange={(value) => {
                    if (field.type === 'dateRange') {
                      setField(field.id, value);
                      setField(field.startId, value.start || '');
                      setField(field.endId, value.end || '');
                      return;
                    }
                    setField(field.id, value);
                  }}
                  onDraftChange={(value) => setFieldDraft(field.id, value)}
                  onPhotoBusyChange={busy => markProcessing(busy ? 'photo' : '')}
                  currency={field.id === 'localExpenses' ? form.currency : undefined}
                  suggestions={fieldSuggestions[field.id] || []}
                />
                {categoryId === 'investment' && field.id === 'quantity' && (
                  <BuyPreview records={investmentRecords} form={form} record={record} />
                )}
              </div>
            );
            if (categoryId === 'dining' && field.id === (form.payRelation === '더치페이' ? 'peopleCount' : 'menuItems')) {
              return <div className="dining-group" key={fieldKey}>{input}
                <DiningSettlement form={form} onChange={value => setField('diningShare', value)} />
              </div>;
            }
            return !field.required && (field.id === 'memo' || field.type === 'photos')
              ? <details className="optional-record-field" key={fieldKey}><summary>{field.label}</summary>{input}</details>
              : input;
          })}
        </div>

        {isWeatherEnabledCategory(categoryId) && getWeatherTargetDate(categoryId, form) && (
          <aside className="weather-box">
            <div>
              <strong>날씨 자동 기록</strong>
              <span>
                {weatherLoading
                  ? '날씨 불러오는 중...'
                  : form.weather
                    ? `${form.weather.locationName || DEFAULT_WEATHER_LOCATION.name} · ${form.weather.weatherLabel || '날씨 정보'} · 최고 ${form.weather.temperatureMax ?? '-'}°C / 최저 ${form.weather.temperatureMin ?? '-'}°C`
                    : weatherMessage || '경기도 구리시 인창동 기준으로 저장됩니다.'}
              </span>
              {weatherMessage && !weatherLoading && <p>{weatherMessage}</p>}
            </div>
            <details>
              <summary>위치 수정</summary>
              <div className="weather-location-grid">
                <div className="weather-location-search">
                  <input
                    type="text"
                    value={form.weather?.locationName ?? DEFAULT_WEATHER_LOCATION.name}
                    onChange={(event) => setWeatherField('locationName', event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        searchLocation(event.currentTarget.value);
                      }
                    }}
                    placeholder="예: 강릉 주문진"
                  />
                  <button type="button" className="secondary-button compact" onClick={() => searchLocation()} disabled={locationSearching}>
                    {locationSearching ? '검색 중' : '검색'}
                  </button>
                </div>
                {locationMessage && <p>{locationMessage}</p>}
                {locationResults.length > 0 && (
                  <div className="weather-location-results">
                    {locationResults.map((item) => (
                      <button type="button" key={`${item.name}-${item.latitude}-${item.longitude}`} onClick={() => applyWeatherLocation(item)}>
                        <strong>{item.name}</strong>
                        <span>{item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}</span>
                      </button>
                    ))}
                  </div>
                )}
                <details className="weather-coordinate-details">
                  <summary>위도/경도 직접 입력</summary>
                  <div>
                    <input
                      type="number"
                      step="0.0001"
                      value={form.weather?.latitude ?? DEFAULT_WEATHER_LOCATION.latitude}
                      onChange={(event) => setWeatherField('latitude', event.target.value)}
                      placeholder="위도"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      value={form.weather?.longitude ?? DEFAULT_WEATHER_LOCATION.longitude}
                      onChange={(event) => setWeatherField('longitude', event.target.value)}
                      placeholder="경도"
                    />
                  </div>
                </details>
              </div>
            </details>
          </aside>
        )}

        {categoryId === 'shopping' && !receiptBatch && (
          <aside className="receipt-ocr-box">
            <input
              ref={receiptInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              disabled={Boolean(processing)}
              onChange={handleReceiptFiles}
            />
            <div>
              <strong>영수증 자동 인식</strong>
              <span>영수증 사진이나 쇼핑 캡처를 읽어 상품명, 단가, 수량, 할인을 채웁니다.</span>
              {receiptMessage && <p role="status">{receiptMessage}</p>}
              {receiptError && <p className="form-error" role="alert">{receiptError}</p>}
            </div>
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => receiptInputRef.current?.click()}
              disabled={Boolean(processing)}
            >
              {receiptLoading ? '인식 중...' : '영수증 선택'}
            </button>
          </aside>
        )}

        {categoryId === 'investment' && !positionTrade && (
          <aside className="investment-symbol-helper">
            <div>
              <strong>종목 자동검색</strong>
              <span>종목명 또는 종목코드를 입력하면 자동으로 연결합니다.</span>
            </div>
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => lookupInvestmentSymbol(form.assetName || form.symbol)}
              disabled={symbolSearching || !(form.assetName || form.symbol)}
            >
              {symbolSearching ? '검색 중...' : '종목 검색'}
            </button>
            {symbolMessage && <p>{symbolMessage}</p>}
            {symbolResults.length > 1 && (
              <div className="investment-symbol-results">
                {symbolResults.slice(0, 5).map((item) => (
                  <button
                    type="button"
                    key={`${item.symbol}-${item.name}`}
                    onClick={() => applySymbolResult(item)}
                  >
                    <strong>{item.name || item.assetName}</strong>
                    <span>{item.symbol || item.code}</span>
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}

        {categoryId === 'investment' && investmentRecordType === 'sell' && (soldInvestment.buyTotal > 0 || soldInvestment.sellTotal > 0) && (
          <aside className={`calc-box investment-mood ${soldInvestment.profit > 0 ? 'is-positive' : soldInvestment.profit < 0 ? 'is-negative' : 'is-neutral'}`}>
            <span>매도 계산</span>
            <strong className={soldInvestment.profit >= 0 ? 'profit-plus' : 'profit-minus'}>
              {soldInvestment.rate.toFixed(2)}% · {formatInvestmentValue(soldInvestment.profit, form.market)}
            </strong>
          </aside>
        )}

        {categoryId === 'hospital' && toNumber(form.medicalCost) > 0 && (
          <aside className="calc-box hospital-calc">
            <span>실제 부담</span>
            <strong>{formatMoney(hospitalNet)}</strong>
          </aside>
        )}

        </fieldset>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}

        <footer className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>취소</button>
          <button type="submit" className="primary-button" aria-live="polite" disabled={draft.blocked || saving || Boolean(processing) || importingWorkout || selectingOrder}>
            {saving ? '저장 중' : receiptLoading ? '영수증 인식 중' : processing === 'photo' ? '사진 압축 중'
              : selectingOrder ? '주문일 선택 필요' : hasNextOrder ? '저장 후 다음 주문' : '저장'}
          </button>
        </footer>
      </form>
    </div>
  );
}
