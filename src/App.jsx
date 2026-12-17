import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import AuthScreen from './components/AuthScreen';
import AuthRecovery from './components/AuthRecovery';
import CategoryPicker from './components/CategoryPicker';
import SearchModal from './components/SearchModal';
import { RecordPhotoProvider } from './hooks/useRecordPhoto.jsx';
import Dashboard from './components/Dashboard';
import CategoryBrowser from './components/CategoryBrowser';
import { CalendarDays, House, LayoutGrid, Plus, Settings } from 'lucide-react';
import { isReminderDay, recordDateSeed } from './utils/calendarDates';
import { EVENT_CATEGORY } from './utils/personalEvents';
import { takeCalendarResult } from './services/calendarReturn';
import { KpassMonthModal } from './components/KpassRecords';
import { WorkoutMonthModal } from './components/WorkoutRecords';
import { CATEGORIES, CATEGORY_MAP } from './data/categoryDefinitions';
import { useAppSettings } from './hooks/useAppSettings';
import { useAuth } from './hooks/useAuth';
import { useRecords } from './hooks/useRecords';
import { useCalendarSync } from './hooks/useCalendarSync';
import { useTft } from './hooks/useTft';
import { runTactileTransition } from './utils/tactileTransition';
import { getInvestmentAssetKey, planInvestmentChange, recordDate, todayIso, validateInvestmentLedger } from './utils/recordUtils';
import { MIKAN_URL } from './lib/externalLinks';

const EMPTY_FILTERS = { query: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minRating: '' };
const APP_HISTORY_KEY = 'goodlifeNavigation';
// A mobile connection can drop after the home screen has loaded, or an older
// tab can request a file from a previous deployment. Keep navigation usable.
function lazyScreen(load) {
  return lazy(() => load().catch(() => ({ default: ScreenUnavailable })));
}

function ScreenUnavailable() {
  return <div className="sync-error" role="alert">
    화면을 불러오지 못했습니다. 연결을 확인하고 새로고침해주세요.
    <button type="button" onClick={() => window.history.back()}>뒤로</button>
    <button type="button" onClick={() => window.location.reload()}>새로고침</button>
  </div>;
}

const CategoryView = lazyScreen(() => import('./components/CategoryView'));
const RecordTimeline = lazyScreen(() => import('./components/RecordTimeline'));
const CalendarScreen = lazyScreen(() => import('./components/CalendarScreen'));
const TftScreen = lazyScreen(() => import('./components/TftScreen'));
const UpcomingEvents = lazyScreen(() => import('./components/UpcomingEvents'));
const SettingsScreen = lazyScreen(() => import('./components/SettingsScreen'));
const RecordDetailModal = lazyScreen(() => import('./components/RecordDetailModal'));
const RecordModal = lazyScreen(() => import('./components/RecordModal'));
const EnglishTutor = lazy(() => import('./components/EnglishTutor'));
const JapaneseTutor = lazy(() => import('./components/JapaneseTutor'));

const REMINDER_DEFINITIONS = [
  {
    id: 'salary',
    categoryId: 'salary',
    icon: '💰',
    title: '오늘은 월급날이에요',
    body: '월급 기록을 등록하시겠습니까?',
    actionLabel: '월급 등록',
    makeInitialData: (today) => ({ date: today, salaryBasis: '세후' }),
  },
  {
    id: 'savings',
    categoryId: 'savings',
    icon: '🏦',
    title: '오늘은 적금 납입일이에요',
    body: '적금 기록을 등록하시겠습니까?',
    actionLabel: '적금 등록',
    makeInitialData: (today) => ({ date: today }),
  },
  {
    id: 'subscription',
    categoryId: 'subscription',
    icon: '🔁',
    title: '오늘은 구독료 확인일이에요',
    body: '구독료 기록을 등록하시겠습니까?',
    actionLabel: '구독료 등록',
    makeInitialData: (today, day) => ({ date: today, billingDay: String(day), active: true }),
  },
];

function reminderDismissKey(reminderId, date) {
  return `${reminderId}-${date}`;
}

function ReminderPrompt({ reminder, onRegister, onDismiss }) {
  if (!reminder) return null;
  return (
    <section className="daily-reminder-banner">
      <div>
        <span>{reminder.icon}</span>
        <div>
          <strong>{reminder.title}</strong>
          <p>{reminder.body}</p>
        </div>
      </div>
      <div className="daily-reminder-actions">
        <button type="button" className="primary-button compact" onClick={onRegister}>{reminder.actionLabel}</button>
        <button type="button" className="secondary-button compact" onClick={onDismiss}>오늘은 안 보기</button>
      </div>
    </section>
  );
}

export default function App() {
  const auth = useAuth();
  if (auth.loading) return <div className="loading-screen" role="status">불러오는 중</div>;
  if (auth.recoveryError && !auth.session) return <AuthRecovery error={auth.recoveryError} />;
  if (!auth.session) {
    return <AuthScreen configured={auth.configured} onSignIn={auth.signIn} onSignUp={auth.signUp} />;
  }
  return <RecordPhotoProvider key={auth.userId} userId={auth.userId}><Journal auth={auth} /></RecordPhotoProvider>;
}

function Journal({ auth }) {
  const { settings, saveSettings, loading: settingsLoading, error: settingsError, saving, saveError, reloadSettings } = useAppSettings(auth.userId);
  const [navigationId] = useState(() => crypto.randomUUID());
  const active = useRef(false);
  const formSeeds = useRef(new Map());
  const { records, events = [], recovery, localRevision, ready: recordsReady = true, loading: recordsLoading, error: recordsError, saveRecord, deleteRecord, importWorkout, backfillMissingWeather, exportRecords, reloadRecords } = useRecords(auth.userId);
  const [view, setView] = useState('home');
  const [focusCalendar, setFocusCalendar] = useState(false);
  const tft = useTft(auth.userId, view);
  const calendarSync = useCalendarSync({
    userId: auth.userId, revision: localRevision + ':' + tft.revision, onChanged: reloadRecords, calendarOpen: view === 'calendar',
  });
  const [calendarLinkResult, setCalendarLinkResult] = useState(null);
  const [today, setToday] = useState(todayIso);
  const summaryReady = recordsReady && !settingsLoading && !settingsError;
  const [selectedDate, setSelectedDate] = useState(null);
  const calendarDate = selectedDate || today;
  const [eventEditor, setEventEditor] = useState(null);
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const eventsRef = useRef(events);
  useLayoutEffect(() => { eventsRef.current = events; }, [events]);
  const [activeCategory, setActiveCategory] = useState(null);
  const [modalCategory, setModalCategory] = useState(null);
  const [editingRecord, setEditingRecord] = useState(null);
  const [modalInitialData, setModalInitialData] = useState(null);
  const [viewingRecord, setViewingRecord] = useState(null);
  const [viewingKpassMonth, setViewingKpassMonth] = useState(null);
  const [viewingWorkoutMonth, setViewingWorkoutMonth] = useState(null);
  const [showPicker, setShowPicker] = useState(false);
  const [categoryBrowser, setCategoryBrowser] = useState(null);
  const [timelineFilter, setTimelineFilter] = useState('');
  const browsingHistory = ['timeline', 'category', 'tft'].includes(view);
  const [searchOpen, setSearchOpen] = useState(false);
  // Keep personal search terms out of URLs and history entries, including on account changes.
  const searchFilters = useRef(new Map());
  const searchCategory = view === 'timeline' ? timelineFilter : activeCategory;
  const scope = searchCategory || (view === 'timeline' ? 'timeline' : 'home');
  const filters = searchFilters.current.get(scope) || EMPTY_FILTERS;
  const searchRecords = useMemo(() => searchOpen && searchCategory
    ? records.filter(row => row.category_id === searchCategory) : records, [searchOpen, searchCategory, records]);
  const recordsRef = useRef(records);

  useEffect(() => {
    let timer;
    function refreshDay() {
      setToday(todayIso());
      const midnight = new Date();
      midnight.setHours(24, 0, 0, 50);
      clearTimeout(timer);
      timer = setTimeout(refreshDay, midnight.getTime() - Date.now());
    }
    refreshDay();
    document.addEventListener('visibilitychange', refreshDay);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshDay);
    };
  }, []);

  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  function applyNavigationState(navigationState) {
    const nextView = ['home', 'calendar', 'timeline', 'category', 'settings', 'tft', 'tutor', 'japanese-tutor'].includes(navigationState?.view)
      ? navigationState.view
      : 'home';
    const nextLayer = navigationState?.layer || '';
    const targetRecord = navigationState?.recordId
      ? recordsRef.current.find((record) => record.id === navigationState.recordId) || null
      : null;

    setView(nextView);
    setFocusCalendar(nextView === 'settings' && nextLayer === 'calendar-sync');
    if (nextView !== 'settings') setCalendarLinkResult(null);
    setUpcomingOpen(nextView === 'home' && nextLayer === 'upcoming');
    const event = eventsRef.current.find(item => item.id === navigationState?.recordId);
    setEventEditor(nextView === 'calendar' && nextLayer === 'event' && (!navigationState.recordId || event)
      ? { event, draftId: event?.id || crypto.randomUUID() } : null);
    setActiveCategory(nextView === 'category' ? navigationState?.activeCategory || null : null);
    setSearchOpen(nextLayer === 'search' || Boolean(navigationState?.fromSearch));
    setShowPicker(nextLayer === 'picker');
    setCategoryBrowser(nextLayer === 'categories' ? navigationState.categoryMode || 'all' : null);
    setViewingRecord(nextLayer === 'record' ? targetRecord : null);
    setViewingKpassMonth(nextLayer === 'kpass-month' ? navigationState?.kpassMonth || null : null);
    setViewingWorkoutMonth(nextLayer === 'workout-month' ? navigationState?.workoutMonth || null : null);
    setModalCategory(nextLayer === 'form' && (!navigationState.recordId || targetRecord) ? navigationState?.modalCategory || null : null);
    setEditingRecord(nextLayer === 'form' ? targetRecord : null);
    setModalInitialData(nextLayer === 'form' ? formSeeds.current.get(navigationState.seedId) || null : null);
  }

  function setNavigationState(navigationState, { replace = false } = {}) {
    if (!active.current) return;
    // Keep prefilled fields (including holdings and purchase prices) out of browser history.
    const seedId = navigationState.initialData ? crypto.randomUUID() : null;
    if (seedId) formSeeds.current.set(seedId, navigationState.initialData);
    const nextState = {
      [APP_HISTORY_KEY]: navigationId,
      view: navigationState.view || 'home',
      activeCategory: navigationState.activeCategory || null,
      layer: navigationState.layer || '',
      modalCategory: navigationState.modalCategory || null,
      recordId: navigationState.recordId || null,
      fromSearch: Boolean(navigationState.fromSearch),
      seedId,
      kpassMonth: navigationState.kpassMonth || null,
      workoutMonth: navigationState.workoutMonth || null,
      categoryMode: navigationState.categoryMode || null,
    };
    const method = replace ? 'replaceState' : 'pushState';
    window.history[method](nextState, '', window.location.href);
    applyNavigationState(nextState);
  }

  function currentBaseNavigation() {
    return {
      view,
      activeCategory: view === 'category' ? activeCategory : null,
    };
  }

  function navigateBack(fallback = { view: 'home' }) {
    if (!active.current) return;
    const currentState = window.history.state;
    if (currentState?.[APP_HISTORY_KEY] === navigationId && (currentState.layer || currentState.view !== 'home')) {
      window.history.back();
      return;
    }
    setNavigationState(fallback, { replace: true });
  }

  function navigateToView(nextView) {
    if (view === nextView && !categoryBrowser && !showPicker && !viewingRecord && !viewingKpassMonth && !viewingWorkoutMonth && !modalCategory) return;
    setNavigationState({ view: nextView }, { replace: Boolean(categoryBrowser) });
  }

  function openToday() {
    setSelectedDate(null);
    navigateToView('calendar');
  }

  async function writeEvent(data) {
    const entry = window.history.state;
    const { event, draftId } = eventEditor;
    if (data) await saveRecord(EVENT_CATEGORY, data, event, draftId);
    else await deleteRecord(event);
    if (!active.current || entry !== window.history.state) return;
    if (data && (calendarDate < data.date || calendarDate > data.endDate)) setSelectedDate(data.date);
    navigateBack(currentBaseNavigation());
  }

  function browseCategories(mode = 'all') {
    setNavigationState({ ...currentBaseNavigation(), layer: 'categories', categoryMode: mode });
  }

  function manageCategories() {
    const key = `goodlife-settings-sections-${auth.userId || 'guest'}`;
    try {
      const saved = JSON.parse(window.localStorage.getItem(key) || '{}');
      window.localStorage.setItem(key, JSON.stringify({ ...saved, categories: true }));
    } catch { /* Settings retains its defaults when local storage is unavailable. */ }
    navigateToView('settings');
  }

  useLayoutEffect(() => {
    active.current = true;
    const homeState = {
      [APP_HISTORY_KEY]: navigationId,
      view: 'home',
    };
    window.history.replaceState(homeState, '', window.location.href);

    const calendarResult = takeCalendarResult(auth.userId);
    if (calendarResult) {
      setCalendarLinkResult(calendarResult);
      setNavigationState({ view: 'settings' });
    }

    function handlePopState(event) {
      if (event.state?.[APP_HISTORY_KEY] !== navigationId) {
        window.history.replaceState(homeState, '', window.location.href);
        applyNavigationState(homeState);
        return;
      }
      applyNavigationState(event.state);
    }

    window.addEventListener('popstate', handlePopState);
    return () => {
      active.current = false;
      formSeeds.current.clear();
      window.removeEventListener('popstate', handlePopState);
    };
  }, [navigationId]);

  const normalizedSettings = useMemo(() => {
    const allIds = CATEGORIES.map((category) => category.id);
    const ordered = [...settings.category_order, ...allIds.filter((id) => !settings.category_order.includes(id))];
    return { ...settings, category_order: ordered };
  }, [settings]);

  const dueReminder = useMemo(() => {
    const reminderSettings = normalizedSettings.reminder_settings || {};
    const dismissed = reminderSettings.dismissed || {};
    return REMINDER_DEFINITIONS.find((reminder) => {
      const config = reminderSettings[reminder.id] || {};
      if (!config.enabled || !isReminderDay(config.day, today)) return false;
      if (dismissed[reminderDismissKey(reminder.id, today)]) return false;
      return !records.some((record) => record.category_id === reminder.categoryId && record.occurred_on === today);
    });
  }, [normalizedSettings.reminder_settings, records, today]);

  const workMealRestaurantSuggestions = useMemo(() => {
    const restaurantStats = new Map();

    records.forEach((record) => {
      if (record.category_id !== 'workMeal') return;
      const restaurant = String(record.data?.restaurant || '').trim();
      if (!restaurant) return;

      const key = restaurant.toLocaleLowerCase('ko-KR');
      const usedAt = record.updated_at || record.created_at || record.occurred_on || '';
      const previous = restaurantStats.get(key) || { name: restaurant, count: 0, usedAt: '' };
      restaurantStats.set(key, {
        name: previous.name,
        count: previous.count + 1,
        usedAt: usedAt > previous.usedAt ? usedAt : previous.usedAt,
      });
    });

    return [...restaurantStats.values()]
      .sort((left, right) => right.count - left.count || right.usedAt.localeCompare(left.usedAt))
      .map((item) => item.name)
      .slice(0, 30);
  }, [records]);

  function openAdd(categoryId, initialData = null, sourceElement = null) {
    const commit = () => {
      if (categoryId) {
        setNavigationState({
          ...currentBaseNavigation(),
          layer: 'form',
          modalCategory: categoryId,
          initialData,
        }, { replace: showPicker });
      } else {
        setNavigationState({ ...currentBaseNavigation(), layer: 'picker' });
      }
    };

    return runTactileTransition(
      sourceElement,
      categoryId ? 'form-surface' : 'picker-surface',
      commit,
    );
  }

  function openCategory(categoryId, sourceElement) {
    return runTactileTransition(sourceElement, 'category-surface', () => {
      setNavigationState({ view: 'category', activeCategory: categoryId }, { replace: Boolean(categoryBrowser) });
    });
  }

  function openSearch() {
    setNavigationState({ ...currentBaseNavigation(), layer: 'search' });
  }

  function openRecord(record, sourceElement) {
    return runTactileTransition(sourceElement, 'record-surface', () => {
      setNavigationState({
        ...currentBaseNavigation(),
        layer: 'record',
        fromSearch: searchOpen,
        recordId: record.id,
      });
    });
  }

  function openEdit(record) {
    setNavigationState({
      ...currentBaseNavigation(),
      layer: 'form',
      fromSearch: searchOpen,
      modalCategory: record.category_id,
      recordId: record.id,
    });
  }

  async function dismissReminder(reminder) {
    try {
      await saveSettings(current => ({
        ...current,
        reminder_settings: {
          ...current.reminder_settings,
          dismissed: { ...current.reminder_settings?.dismissed, [reminderDismissKey(reminder.id, today)]: true },
        },
      }));
      return active.current;
    } catch {
      return false;
    }
  }

  async function registerFromReminder(reminder) {
    const day = normalizedSettings.reminder_settings[reminder.id].day;
    if (await dismissReminder(reminder)) openAdd(reminder.categoryId, reminder.makeInitialData(today, day));
  }

  async function updateRecordData(id, data) {
    const existingRecord = recordsRef.current.find((record) => record.id === id);
    if (!existingRecord) throw new Error('업데이트할 기록을 찾을 수 없습니다.');
    await saveRecord(
      existingRecord.category_id,
      {
        ...existingRecord.data,
        ...data,
        date: data.date || existingRecord.data?.date || existingRecord.occurred_on,
      },
      existingRecord,
    );
  }

  async function saveRecordWithRules(categoryId, formData, existingRecord = null, draftId = null) {
    if (categoryId === 'annual_leave' && formData.recordType === 'grant') {
      const year = String(formData.year || new Date().getFullYear());
      const existingGrant = (recordsReady ? records : await exportRecords()).find((record) => (
        record.category_id === 'annual_leave'
        && record.id !== existingRecord?.id
        && record.data?.recordType === 'grant'
        && String(record.data?.year) === year
      ));
      await saveRecord(categoryId, formData, existingRecord || existingGrant || null, draftId);
      return;
    }

    if (categoryId === 'investment') {
      const ledgerRecords = await exportRecords();
      planInvestmentChange(ledgerRecords, formData, existingRecord, draftId);
    }

    await saveRecord(categoryId, formData, existingRecord, draftId);
  }

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    document.querySelector('.app-shell > .screen')?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [view, activeCategory]);

  async function confirmDelete(record) {
    if (!window.confirm('이 기록을 휴지통으로 옮길까요? 설정의 내 데이터에서 복구할 수 있어요.')) return;
    try {
      if (record.category_id === 'investment') {
        const current = await exportRecords();
        validateInvestmentLedger(current.filter((item) => item.id !== record.id), new Set([getInvestmentAssetKey(record.data)]));
      }
      await deleteRecord(record);
    } catch (err) {
      if (!active.current) return;
      window.alert(err.message || '삭제하지 못했습니다. 다시 시도해주세요.');
      if (err.code !== 'RECORD_CONFLICT') return;
    }
    // Close this detail on success or conflict only if the user is still viewing it.
    const current = window.history.state;
    if (current?.layer === 'record' && current.recordId === record.id) {
      navigateBack(currentBaseNavigation());
    }
  }

  return (
    <div className={`app-shell journal-ui ${viewingRecord ? 'has-pushed-detail' : ''}`}>
      {view === 'home' && (
        <Dashboard
          profile={auth.profile}
          today={today}
          onOpenCalendar={openToday}
          onUpcoming={() => setNavigationState({ view: 'home', layer: 'upcoming' })}
          hasTodayEvent={events.some(({ data }) => data?.date <= today && (data.endDate || data.date) >= today)
            || records.some(row => row.category_id === 'meeting' && recordDate(row) === today)}
          homePriority={normalizedSettings.finance_modes?.__home_priority}
          records={records}
          settings={normalizedSettings}
          filters={filters}
          onSearch={openSearch}
          recordsReady={summaryReady}
          onOpenCategory={openCategory}
          onAdd={openAdd}
          onOpenRecord={openRecord}
          onEdit={openEdit}
          onDelete={confirmDelete}
          onBrowseCategories={browseCategories}
          onManageCategories={manageCategories}
          onOpenTutor={() => navigateToView('tutor')}
          japaneseTutorUrl={MIKAN_URL}
        />
      )}

      {upcomingOpen && (
        <Suspense fallback={<div className="sync-indicator" role="status">일정 확인 중…</div>}>
          <UpcomingEvents records={records} events={events} settings={normalizedSettings} today={today}
            ready={summaryReady}
            onClose={() => navigateBack(currentBaseNavigation())}
            onSelect={date => {
              setSelectedDate(date);
              setNavigationState({ view: 'calendar' }, { replace: true });
            }} />
        </Suspense>
      )}

      {view === 'home' && summaryReady && dueReminder && (
        <ReminderPrompt
          reminder={dueReminder}
          onRegister={() => registerFromReminder(dueReminder)}
          onDismiss={() => dismissReminder(dueReminder)}
        />
      )}

      {view === 'calendar' && (
        <Suspense fallback={<main className="screen" role="status">캘린더 불러오는 중…</main>}>
          <CalendarScreen
            tftDays={tft.days} onOpenTft={() => navigateToView('tft')}
            calendarSync={calendarSync} onSyncSettings={() => setNavigationState({ view: 'settings', layer: 'calendar-sync' })}
            date={calendarDate} today={today} onSelect={setSelectedDate}
            records={records} events={events} settings={normalizedSettings}
            ready={summaryReady}
            onOpen={openRecord} onEdit={openEdit} onDelete={confirmDelete}
            onAdd={source => openAdd(null, null, source)}
            onRegister={categoryId => openAdd(categoryId, {
              ...recordDateSeed(categoryId, calendarDate),
              ...(categoryId === 'subscription' ? { billingDay: String(normalizedSettings.reminder_settings.subscription.day) } : {}),
            })}
            editor={eventEditor}
            onEvent={event => setNavigationState({ view: 'calendar', layer: 'event', recordId: event?.id })}
            onSaveEvent={writeEvent}
            onClose={() => navigateBack(currentBaseNavigation())}
          />
        </Suspense>
      )}

      {view === 'timeline' && (
        <Suspense fallback={<main className="screen" role="status">기록 불러오는 중…</main>}>
          <RecordTimeline records={records} ready={summaryReady} settings={normalizedSettings}
            filter={timelineFilter} onFilter={setTimelineFilter} onBrowse={() => browseCategories('all')}
            onSearch={openSearch} onOpenCategory={openCategory} onBack={() => navigateBack()}
            onOpen={openRecord} onEdit={openEdit} onDelete={confirmDelete} />
        </Suspense>
      )}

      {view === 'category' && activeCategory && (
        <Suspense fallback={<div className="sync-indicator" role="status">화면 준비 중…</div>}>
          <CategoryView
            key={`${auth.userId}:${activeCategory}`}
            onImportWorkout={importWorkout}
            categoryId={activeCategory}
            onSearch={openSearch}
            filters={filters}
            recordsReady={recordsReady}
            records={records}
            onBack={() => navigateBack({ view: 'home' })}
            onAdd={openAdd}
            onOpenRecord={openRecord}
            onEdit={openEdit}
            onDelete={confirmDelete}
            onUpdateRecord={updateRecordData}
            onOpenKpassMonth={(month) => setNavigationState({ ...currentBaseNavigation(), layer: 'kpass-month', kpassMonth: month })}
            onOpenWorkoutMonth={(month) => setNavigationState({ ...currentBaseNavigation(), layer: 'workout-month', workoutMonth: month })}
            quotesPaused={Boolean(modalCategory || viewingRecord || categoryBrowser || searchOpen)}
          />
        </Suspense>
      )}

      {view === 'settings' && (
        <Suspense fallback={<div className="sync-indicator" role="status">화면 준비 중…</div>}>
          <SettingsScreen
            calendarSync={calendarSync} focusCalendar={focusCalendar}
            userId={auth.userId}
            calendarLinkResult={calendarLinkResult}
            onDismissCalendarResult={() => setCalendarLinkResult(null)}
            events={events}
            profile={auth.profile}
            settings={normalizedSettings}
            records={records}
            isOwner={auth.isOwner}
            settingsLoading={settingsLoading}
            settingsError={settingsError}
            saving={saving}
            saveError={saveError}
            onSaveSettings={saveSettings}
            onUpdateProfile={auth.updateProfile}
            onSignOut={auth.signOut}
            onBack={() => navigateBack({ view: 'home' })}
            onBackfillWeather={backfillMissingWeather}
            onExportRecords={exportRecords}
            recovery={recovery}
            recordsReady={recordsReady}
          />
        </Suspense>
      )}

      {view === 'tft' && (
        <Suspense fallback={<main className="screen" role="status">롤체 전적 불러오는 중…</main>}>
          <TftScreen tft={tft} onBack={() => navigateBack({ view: 'home' })} />
        </Suspense>
      )}
      {view === 'tutor' && (
        <Suspense fallback={<main className="screen" role="status">영어 튜터 불러오는 중…</main>}>
          <EnglishTutor key={auth.userId} userId={auth.userId} onBack={() => navigateBack({ view: 'home' })} />
        </Suspense>
      )}
      {view === 'japanese-tutor' && (
        <Suspense fallback={<main className="screen"><p className="empty-text">일본어 튜터 불러오는 중…</p></main>}>
          <JapaneseTutor key={auth.userId} userId={auth.userId} onBack={() => navigateBack({ view: 'home' })} />
        </Suspense>
      )}

      {recordsLoading && <div className="sync-indicator">동기화 중</div>}
      {recordsError && <div className="sync-error" role="alert">{recordsError}<button type="button" onClick={reloadRecords}>다시 불러오기</button></div>}
      {!recordsError && settingsError && <div className="sync-error" role="alert">{settingsError}<button type="button" onClick={reloadSettings}>다시 불러오기</button></div>}
      {view !== 'settings' && !recordsError && !settingsError && saveError && <div className="sync-error" role="alert">{saveError}<button type="button" onClick={reloadSettings}>다시 확인</button></div>}

      {!['tutor', 'japanese-tutor'].includes(view) && <nav className="bottom-nav" aria-label="하단 내비게이션">
        <button type="button" aria-current={view === 'home' ? 'page' : undefined} className={view === 'home' ? 'is-active' : ''} onClick={() => navigateToView('home')}>
          <House size={23} fill={view === 'home' ? 'currentColor' : 'none'} aria-hidden="true" />
          <span>홈</span>
        </button>
        <button type="button" aria-current={view === 'calendar' ? 'page' : undefined} className={view === 'calendar' ? 'is-active' : ''} onClick={() => navigateToView('calendar')}>
          <CalendarDays size={23} aria-hidden="true" /><span>캘린더</span>
        </button>
        <button type="button" className="quick-add-nav" aria-label="빠른 추가" aria-haspopup="dialog" aria-expanded={showPicker}
          onClick={event => openAdd(null, null, event.currentTarget)}>
          <Plus size={42} aria-hidden="true" />
        </button>
        <button type="button" aria-current={browsingHistory ? 'page' : undefined} className={browsingHistory ? 'is-active' : ''}
          onClick={() => {
            setTimelineFilter('');
            if (view === 'timeline') document.querySelector('.record-timeline')?.scrollTo({ top: 0 });
            navigateToView('timeline');
          }}>
          <LayoutGrid size={23} aria-hidden="true" /><span>카테고리</span>
        </button>
        <button type="button" aria-current={view === 'settings' ? 'page' : undefined} className={view === 'settings' ? 'is-active' : ''} onClick={() => navigateToView('settings')}>
          <Settings size={23} aria-hidden="true" />
          <span>설정</span>
        </button>
      </nav>}

      {categoryBrowser && <CategoryBrowser mode={categoryBrowser} settings={normalizedSettings} records={records} recordsReady={recordsReady}
        onClose={() => navigateBack(currentBaseNavigation())} onOpenCategory={openCategory} onManage={manageCategories}
        onOpenTft={() => navigateToView('tft')} onOpenTutor={() => navigateToView('tutor')} japaneseTutorUrl={MIKAN_URL} />}

      {searchOpen && (
        <SearchModal
          key={scope}
          title={searchCategory ? CATEGORY_MAP[searchCategory].label + ' 검색' : '전체 기록 검색'}
          records={searchRecords}
          recordsReady={recordsReady}
          initialFilters={filters}
          onFiltersChange={value => searchFilters.current.set(scope, value)}
          covered={Boolean(viewingRecord || modalCategory)}
          onClose={() => navigateBack(currentBaseNavigation())}
          onOpen={openRecord}
          onEdit={openEdit}
          onDelete={confirmDelete}
        />
      )}

      {showPicker && (
        <CategoryPicker
          records={records}
          settings={normalizedSettings}
          onClose={() => navigateBack(currentBaseNavigation())}
          onSelect={(categoryId, sourceElement) => openAdd(categoryId, view === 'calendar' ? recordDateSeed(categoryId, calendarDate) : null, sourceElement)}
        />
      )}

      {viewingKpassMonth && (
        <KpassMonthModal
          records={records}
          month={viewingKpassMonth}
          onClose={() => navigateBack(currentBaseNavigation())}
          onOpenRecord={openRecord}
        />
      )}

      {viewingWorkoutMonth && (
        <WorkoutMonthModal
          records={records}
          month={viewingWorkoutMonth}
          onClose={() => navigateBack(currentBaseNavigation())}
          onOpenRecord={openRecord}
        />
      )}

      {viewingRecord && (
        <Suspense fallback={<div className="sync-indicator" role="status">화면 준비 중…</div>}>
          <RecordDetailModal
            record={viewingRecord}
            onClose={() => navigateBack(currentBaseNavigation())}
            onEdit={openEdit}
            onDelete={confirmDelete}
          />
        </Suspense>
      )}

      {modalCategory && (
        <Suspense fallback={<div className="sync-indicator" role="status">화면 준비 중…</div>}>
          <RecordModal
            key={`${auth.userId}:${modalCategory}:${editingRecord?.id || 'new'}`}
            userId={auth.userId}
            onImportWorkout={importWorkout}
            categoryId={modalCategory}
            record={editingRecord}
            initialData={modalInitialData}
            investmentRecords={modalCategory === 'investment' ? records : undefined}
            fieldSuggestions={modalCategory === 'workMeal' ? { restaurant: workMealRestaurantSuggestions } : {}}
            onClose={() => navigateBack(currentBaseNavigation())}
            onSave={saveRecordWithRules}
          />
        </Suspense>
      )}
    </div>
  );
}
