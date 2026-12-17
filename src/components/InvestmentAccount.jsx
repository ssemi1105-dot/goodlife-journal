import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ProgressiveRows from './ui/ProgressiveRows';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { buildInvestmentLedger, formatInvestmentValue, getInvestmentRecordType, todayIso, toNumber } from '../utils/recordUtils';
import { fetchKisPrice } from '../services/kisApiClient';
import RecordCard from './RecordCard';
import InvestmentMoodImage, { getInvestmentMood } from './ui/InvestmentMoodImage';
import './investment.css';

function useQuotes({ records, onPriceUpdate, paused = false }) {
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [refreshMessage, setRefreshMessage] = useState('자동 갱신 대기 중');
  const refreshRunningRef = useRef(false);
  const recordsRef = useRef(records);
  const onPriceUpdateRef = useRef(onPriceUpdate);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    recordsRef.current = records;
    onPriceUpdateRef.current = onPriceUpdate;
  }, [onPriceUpdate, records]);

  const hasQuoteValue = (value) => value !== null && value !== undefined && value !== '';

  const handleRefresh = useCallback(async ({ silent = false } = {}) => {
    if (refreshRunningRef.current || pausedRef.current || document.hidden) return;
    const updatePrice = onPriceUpdateRef.current;
    const currentRecords = recordsRef.current;

    if (!updatePrice) {
      setRefreshMessage('현재가 저장 함수가 연결되지 않았습니다.');
      return;
    }

    const ledger = buildInvestmentLedger(currentRecords);
    const investmentRecords = [...ledger.positions.flatMap(position => position.buyRecords), ...ledger.watchRecords]
      .filter(record => record.data?.symbol);
    if (investmentRecords.length === 0) {
      setRefreshMessage('종목코드가 입력된 항목이 없습니다.');
      return;
    }
    const quoteGroups = [...investmentRecords.reduce((groups, record) => {
      const key = `${record.data?.market || 'KR'}:${String(record.data?.symbol || '').trim().toUpperCase()}`;
      groups.set(key, [...(groups.get(key) || []), record]);
      return groups;
    }, new Map()).values()];

    refreshRunningRef.current = true;
    setLoading(true);
    if (!silent) setRefreshMessage('현재가 조회 중...');
    let successCount = 0;
    const failedSymbols = [];

    try {
      for (const groupRecords of quoteGroups) {
        if (pausedRef.current || document.hidden) return;
        const seedRecord = groupRecords[0];
        const { symbol, market } = seedRecord.data;
        try {
          const result = await fetchKisPrice({ symbol, market: market || 'KR' });
          const currentPrice = toNumber(result?.currentPrice);
          if (!currentPrice) throw new Error('현재가 응답이 비어 있습니다.');
          const quotePatch = {
            currentPrice,
            ...(hasQuoteValue(result?.previousClose) ? { previousClose: toNumber(result.previousClose) } : {}),
            ...(hasQuoteValue(result?.priceChange) ? { priceChange: toNumber(result.priceChange) } : {}),
            ...(hasQuoteValue(result?.priceChangeRate) ? { priceChangeRate: toNumber(result.priceChangeRate) } : {}),
            priceFetchedAt: result.fetchedAt || new Date().toISOString(),
          };

          for (const record of groupRecords) {
            if (pausedRef.current || document.hidden) return;
            if (!recordsRef.current.some(item => item.id === record.id && item.updated_at === record.updated_at)) continue;
            const recordType = getInvestmentRecordType(record.data || {});
            const safeQuantity = toNumber(record.data?.quantity);
            const buyAmount = recordType === 'buy' ? toNumber(record.data?.avgBuyPrice) * safeQuantity : 0;
            const currentAmount = recordType === 'buy' ? currentPrice * safeQuantity : 0;
            const profitLoss = currentAmount - buyAmount;
            const profitLossRate = buyAmount > 0 ? (profitLoss / buyAmount) * 100 : 0;
            const previousPrice = toNumber(record.data?.currentPrice);
            const quoteChanged = Object.entries(quotePatch)
              .filter(([key]) => key !== 'priceFetchedAt')
              .some(([key, value]) => record.data?.[key] !== value);
            if (previousPrice !== currentPrice || toNumber(record.data?.currentAmount) !== currentAmount || quoteChanged) {
              await updatePrice(record.id, {
                ...quotePatch,
                ...(recordType === 'buy' ? { currentAmount, profitLoss, profitLossRate } : {}),
              });
            }
          }
          successCount += 1;
        } catch {
          failedSymbols.push(symbol);
        }
      }

      const updatedAt = new Date().toLocaleTimeString('ko-KR');
      if (successCount) setLastUpdated(updatedAt);
      if (failedSymbols.length > 0) {
        setRefreshMessage(`${successCount}개 종목 확인, ${failedSymbols.length}개 실패`);
      } else {
        setRefreshMessage('');
      }
    } finally {
      setLoading(false);
      refreshRunningRef.current = false;
    }
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    handleRefresh({ silent: true });
    const timer = window.setInterval(() => {
      handleRefresh({ silent: true });
    }, 5000);

    return () => {
      pausedRef.current = true;
      window.clearInterval(timer);
    };
  }, [handleRefresh]);

  return { loading, lastUpdated, refreshMessage, handleRefresh };
}

function marketOf(data) {
  return String(data?.market || 'KR').trim().toUpperCase();
}

const shares = count => toNumber(count).toLocaleString('ko-KR', { maximumFractionDigits: 6 }) + '주';
const sign = value => value > 0 ? '+' : '';
const tone = value => value > 0 ? 'stock-up' : value < 0 ? 'stock-down' : '';

function Profit({ value, basis, market }) {
  if (value == null || !basis) return <span className="stock-pnl">시세 확인 필요</span>;
  const rate = value / basis * 100;
  return <span className={`stock-pnl ${tone(value)}`}>
    <strong>{sign(value)}{formatInvestmentValue(value, market)}</strong>
    <span>{sign(rate)}{rate.toFixed(2)}%</span>
  </span>;
}

function Position({ position, onAdd }) {
  const { assetName, market, symbol, currentPrice, quantity, investmentType } = position;
  const money = (value, unit) => formatInvestmentValue(value, market, unit);
  function addTrade(recordType) {
    const date = todayIso();
    const common = { date, recordType, investmentType, market, symbol, assetName };
    onAdd('investment', recordType === 'buy'
      ? { ...common, currentPrice: currentPrice || '' }
      : { ...common, sellDate: date, avgBuyPrice: position.avgBuyPrice, soldQuantity: quantity,
        sellPrice: currentPrice || '', availableQuantity: quantity });
  }

  return <article className="investment-position-card">
    <header className="stock-name">
      <div><h3>{assetName}</h3><small>{[symbol, investmentType].filter(Boolean).join(' · ')}</small></div>
      <span>{shares(quantity)}</span>
    </header>
    <div className="stock-value">
      <strong>{currentPrice ? money(position.currentTotal) : '평가 대기'}</strong>
      <Profit value={currentPrice ? position.profit : null} basis={position.buyTotal} market={market} />
    </div>
    <dl className="stock-costs">
      <div><dt>평단가</dt><dd>{money(position.avgBuyPrice, true)}</dd></div>
      <div><dt>현재가</dt><dd>{currentPrice ? money(currentPrice, true) : '미확인'}</dd></div>
      <div><dt>매입금액</dt><dd>{money(position.buyTotal)}</dd></div>
    </dl>
    <div className="trade-buttons">
      <button type="button" onClick={() => addTrade('buy')}>추가 매수</button>
      <button type="button" onClick={() => addTrade('sell')}>매도</button>
    </div>
  </article>;
}

function Trade({ record, onOpen }) {
  const data = record.data;
  const sell = getInvestmentRecordType(data) === 'sell';
  const quantity = sell ? data.soldQuantity || data.quantity : data.quantity;
  const price = sell ? data.sellPrice : data.avgBuyPrice || data.buyPrice;
  const amount = toNumber(price) * toNumber(quantity) || toNumber(sell ? data.sellAmount : data.buyAmount);
  return <button className="record-card stock-trade" type="button" onClick={event => onOpen(record, event.currentTarget)}>
    <span className={sell ? 'stock-down' : 'stock-up'}>{sell ? '매도' : '매수'}</span>
    <span><strong>{data.assetName || data.symbol}</strong><small>{record.occurred_on}</small></span>
    <span><strong>{formatInvestmentValue(amount, data.market)}</strong>
      <small>{shares(quantity)}{price ? ' × ' + formatInvestmentValue(price, data.market, true) : ''}</small>
    </span>
    <ChevronRight aria-hidden="true" size={16} />
  </button>;
}

export default function InvestmentAccount({ records, onPriceUpdate, paused, onAdd, onOpenRecord, onEdit, onDelete }) {
  const { loading, lastUpdated, refreshMessage, handleRefresh } = useQuotes({ records, onPriceUpdate, paused });
  const [tab, setTab] = useState('holdings');
  const [selectedMarket, setMarket] = useState('KR');
  const markets = [...new Set(records.map(record => marketOf(record.data)))].sort();
  const market = markets.includes(selectedMarket) ? selectedMarket : markets[0] || 'KR';
  const ledger = useMemo(() => buildInvestmentLedger(records.filter(record => marketOf(record.data) === market)), [records, market]);
  const { positions, transactions, watchRecords } = ledger;
  const cost = positions.reduce((total, item) => total + item.buyTotal, 0);
  const complete = positions.every(item => item.currentPrice > 0);
  const value = positions.reduce((total, item) => total + item.currentTotal, 0);
  const rate = complete && cost ? (value - cost) / cost * 100 : 0;
  const mood = getInvestmentMood(rate);
  const valuation = complete ? formatInvestmentValue(value, market) : '시세 확인 필요';
  const tabs = [['holdings', '보유종목', positions.length], ['trades', '거래내역', transactions.length], ['watch', '관심종목', watchRecords.length]];
  const empty = { holdings: '보유 중인 종목이 없습니다.', trades: '매수·매도 기록이 없습니다.', watch: '관심종목이 없습니다.' };
  return <section className="stock-account" aria-label="투자계좌">
    {markets.length > 1 && <div className="stock-markets">
      {markets.map(id => <button key={id} type="button" aria-pressed={market === id} onClick={() => setMarket(id)}>
        {id === 'KR' ? '국내' : id === 'US' ? '미국' : id}
      </button>)}
    </div>}
    <section className={`stock-summary ${complete ? tone(value - cost) : ''}`}>
      <header>
        <h2>{market === 'KR' ? '국내' : market === 'US' ? '미국' : market} 평가금액</h2>
        <button type="button" onClick={() => handleRefresh()} disabled={loading || !records.length} aria-label="현재가 새로고침">
          {lastUpdated || '현재가 갱신'} <RefreshCw size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="stock-valuation">
        <div>
          <strong style={{ '--digits': valuation.length }}>{valuation}</strong>
          {positions.length > 0 && complete && <Profit value={value - cost} basis={cost} market={market} />}
        </div>
        <InvestmentMoodImage key={mood.key} rate={rate} background />
      </div>
      <dl>
        <div><dt>매입금액</dt><dd>{formatInvestmentValue(cost, market)}</dd></div>
        <div><dt>보유종목</dt><dd>{positions.length}개</dd></div>
      </dl>
      {records.length > 0 && refreshMessage && <small role="status">{refreshMessage}</small>}
    </section>
    <div className="stock-tabs">
      {tabs.map(([id, label, count]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
        {label} <span>{count}</span>
      </button>)}
    </div>
    {tab === 'holdings' && <ProgressiveRows key={market} rows={positions}>
      {item => <Position key={item.key} position={item} onAdd={onAdd} />}
    </ProgressiveRows>}
    {tab !== 'holdings' && <div className="record-list investment-record-list">
      <ProgressiveRows key={market + tab} rows={tab === 'trades' ? transactions : watchRecords}>
        {row => tab === 'trades'
          ? <Trade key={row.id} record={row} onOpen={onOpenRecord} />
          : <RecordCard key={row.id} record={row} onOpen={onOpenRecord} onEdit={onEdit} onDelete={onDelete} showCategory={false} />}
      </ProgressiveRows>
    </div>}
    {!tabs.find(([id]) => id === tab)[2] && <p className="stock-empty">{empty[tab]}</p>}
  </section>;
}
