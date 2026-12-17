import { useEffect, useMemo, useState } from 'react';
import { CATEGORIES, FINANCE_MODES } from '../data/categoryDefinitions';
import { APP_VERSION } from '../lib/appVersion';
import { useSharing } from '../hooks/useSharing';
import AdminUserList from './AdminUserList';
import DataExportPanel from './DataExportPanel';
import RecoveryPanel from './RecoveryPanel';
import AuthDiagnosticsActions from './AuthDiagnosticsActions';
import GoogleCalendarConnection from './GoogleCalendarConnection';
import MuseTokens from './MuseTokens';
import { calendarResult } from '../services/googleCalendar';
import ShareSettingsPanel from './ShareSettingsPanel';
import CompactToggle from './ui/CompactToggle';
import { ArrowLeft, Bell, ChevronDown, ChevronRight, Database, LayoutGrid, ShieldCheck, UserRound, Users } from 'lucide-react';
import CategoryIcon from './ui/CategoryIcon';

const DEFAULT_SECTION_OPEN = {
  profile: true,
  sharing: false,
  categories: false,
  data: false,
  integrations: false,
  admin: false,
};

function getSectionStorageKey(userId) {
  return `goodlife-settings-sections-${userId || 'guest'}`;
}

function loadSectionState(userId) {
  if (typeof window === 'undefined') return DEFAULT_SECTION_OPEN;
  try {
    const saved = JSON.parse(window.localStorage.getItem(getSectionStorageKey(userId)) || '{}');
    return { ...DEFAULT_SECTION_OPEN, ...saved };
  } catch {
    return DEFAULT_SECTION_OPEN;
  }
}

function SettingsSection({ sectionId, eyebrow, title, summary, open, onToggle, action, className = '', children }) {
  const Icon = { profile: UserRound, sharing: Users, categories: LayoutGrid, data: Database, integrations: Bell, admin: ShieldCheck }[sectionId] || LayoutGrid;
  return (
    <section className={`settings-panel collapsible-settings-section ${className} ${open ? 'is-open' : 'is-collapsed'}`}>
      <div className="settings-section-header">
        <button type="button" className="settings-section-toggle" onClick={() => onToggle(sectionId)} aria-expanded={open}>
          <span className={`settings-section-symbol is-${sectionId}`} aria-hidden="true"><Icon size={21} /></span>
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h2>{title}</h2>
          </div>
          {summary && <small>{summary}</small>}
          {open ? <ChevronDown className="settings-section-arrow" size={17} aria-hidden="true" /> : <ChevronRight className="settings-section-arrow" size={17} aria-hidden="true" />}
        </button>
      </div>
      {open && <div className="settings-section-body">{action && <div className="settings-section-action">{action}</div>}{children}</div>}
    </section>
  );
}

export default function SettingsScreen({
  userId,
  profile,
  settings,
  records = [],
  events = [],
  calendarLinkResult,
  calendarSync,
  focusCalendar,
  onDismissCalendarResult,
  recordsReady = true,
  isOwner = false,
  settingsLoading = false,
  settingsError = '',
  saving = false,
  saveError = '',
  onSaveSettings,
  onUpdateProfile,
  onSignOut,
  onBack,
  onBackfillWeather,
  onExportRecords,
  recovery,
}) {
  const [selectedCategoryId, setSelectedCategoryId] = useState(null);
  const [profileName, setProfileName] = useState(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [weatherBackfill, setWeatherBackfill] = useState({ running: false, message: '' });
  const [openSections, setOpenSections] = useState(() => loadSectionState(userId));
  const linkResult = useMemo(() => calendarResult(calendarLinkResult), [calendarLinkResult]);
  const sharing = useSharing(userId);

  const settingsBlocked = settingsLoading || Boolean(settingsError);

  useEffect(() => {
    setOpenSections(loadSectionState(userId));
  }, [userId]);

  useEffect(() => {
    if (linkResult || focusCalendar) setOpenSections(previous => ({ ...previous, integrations: true }));
  }, [linkResult, focusCalendar]);

  const countByCategory = useMemo(() => {
    const counts = Object.create(null);
    for (const row of records) counts[row.category_id] = (counts[row.category_id] || 0) + 1;
    return counts;
  }, [records]);

  const displayedCategoryOrder = settings.sort_by_record_count
    ? [...settings.category_order].sort((a, b) => {
      const orderIndex = Object.fromEntries(settings.category_order.map((id, index) => [id, index]));
      return (countByCategory[b] || 0) - (countByCategory[a] || 0) || orderIndex[a] - orderIndex[b];
    })
    : settings.category_order;

  async function saveChange(update) {
    if (settingsBlocked) return;
    try {
      await onSaveSettings(update);
    } catch {
      // The settings hook rolls back failed writes and exposes the error in the active screen.
    }
  }

  function toggleSortByRecordCount(enabled) {
    saveChange(current => ({
      ...current,
      sort_by_record_count: enabled,
      category_order: enabled ? [...settings.category_order].sort((a, b) => (countByCategory[b] || 0) - (countByCategory[a] || 0)) : current.category_order,
    }));
  }

  function toggleHidden(categoryId) {
    saveChange(current => ({
      ...current,
      hidden_categories: current.hidden_categories.includes(categoryId)
        ? current.hidden_categories.filter(id => id !== categoryId)
        : [...current.hidden_categories, categoryId],
    }));
    setSelectedCategoryId(null);
  }

  function setFinanceMode(categoryId, mode) {
    saveChange(current => ({
      ...current,
      finance_modes: { ...current.finance_modes, [categoryId]: mode },
    }));
    setSelectedCategoryId(null);
  }

  function toggleFavorite(categoryId, checked) {
    saveChange(current => {
      const rest = current.favorite_categories.filter(id => id !== categoryId);
      return { ...current, favorite_categories: checked ? [...rest, categoryId] : rest };
    });
  }

  async function setCategorySharing(categoryId, checked) {
    try {
      await sharing.setCategoryShared(categoryId, checked);
    } catch {
      // Keep the dialog open for the hook's retry action.
    }
  }

  const name = profileName ?? profile?.display_name ?? '';
  async function saveProfileName() {
    const nextName = name.trim() || '사용자';
    setProfileSaving(true);
    setProfileError('');
    try {
      await onUpdateProfile({ display_name: nextName });
      setProfileName(null);
    } catch {
      setProfileError('이름을 저장하지 못했습니다. 다시 시도해주세요.');
    } finally {
      setProfileSaving(false);
    }
  }

  async function signOut() {
    try {
      await onSignOut();
    } catch {
      setProfileError('로그아웃하지 못했습니다. 연결을 확인하고 다시 시도해주세요.');
    }
  }

  async function handleBackfillWeather() {
    if (!onBackfillWeather || weatherBackfill.running) return;
    if (!window.confirm('날씨가 비어 있는 기존 기록에 날씨를 저장할까요?')) return;

    setWeatherBackfill({ running: true, message: '누락된 날씨를 확인하는 중...' });
    try {
      const result = await onBackfillWeather((progress) => {
        setWeatherBackfill({
          running: true,
          message: `날씨 저장 중 ${progress.done}/${progress.total}개 · 성공 ${progress.updated}개 · 실패 ${progress.failed}개`,
        });
      });
      setWeatherBackfill({
        running: false,
        message: `완료: ${result.updated}개 저장, ${result.failed}개 실패`,
      });
    } catch (error) {
      setWeatherBackfill({
        running: false,
        message: error.message || '날씨 저장에 실패했습니다.',
      });
    }
  }

  function updateReminderSetting(key, patch) {
    saveChange(current => ({
      ...current,
      reminder_settings: {
        ...current.reminder_settings,
        [key]: { ...current.reminder_settings?.[key], ...patch },
      },
    }));
  }

  function toggleSettingsSection(sectionId) {
    setOpenSections((current) => {
      const next = { ...current, [sectionId]: !current[sectionId] };
      try {
        window.localStorage.setItem(getSectionStorageKey(userId), JSON.stringify(next));
      } catch { /* Opening the panel still works without local storage. */ }
      return next;
    });
  }

  const selectedCategory = CATEGORIES.find((category) => category.id === selectedCategoryId);
  const selectedHidden = selectedCategory ? settings.hidden_categories.includes(selectedCategory.id) : false;
  const selectedShared = sharing.sharedCount === 1;
  const sharingSummary = sharing.shareLoading ? '확인 중' : !sharing.shareReady ? '확인 필요'
    : selectedShared ? '영상 비교 켜짐' : '영상 비교 꺼짐';
  const selectedFavorite = selectedCategory ? Boolean(settings.favorite_categories?.includes(selectedCategory.id)) : false;

  return (
    <main className="screen settings-screen">
      <header className="sub-header modern-sub-header">
        <button className="icon-button" onClick={onBack} aria-label="뒤로"><ArrowLeft size={21} /></button>
        <div>
          <p className="eyebrow">Settings</p>
          <h1>설정</h1>
        </div>
        {settingsLoading || saving ? <small role="status">{settingsLoading ? '불러오는 중' : '저장 중'}</small> : <small className="settings-version">v{APP_VERSION}</small>}
      </header>
      {saveError && !selectedCategory && <p className="form-error" role="alert">{saveError}</p>}

      <section className="settings-panel home-priority">
        <h2>홈에서 먼저 볼 정보</h2>
        <div role="group" aria-label="홈에서 먼저 볼 정보">
          {[['records', '생활 기록'], ['expense', '지출']].map(([key, label]) =>
            <button key={key} type="button" disabled={settingsBlocked}
              aria-pressed={(settings.finance_modes.__home_priority === 'expense' ? 'expense' : 'records') === key}
              onClick={() => saveChange(current => ({ finance_modes: { ...current.finance_modes, __home_priority: key } }))}>
              {label}
            </button>)}
        </div>
      </section>

      <SettingsSection
        sectionId="profile"
        eyebrow="Profile"
        title="내 프로필"
        summary={profile?.role || 'member'}
        open={Boolean(openSections.profile)}
        onToggle={toggleSettingsSection}
        className="profile-panel"
      >
        <label className="field compact-field">
          <span>이름</span>
          <input
            value={name}
            disabled={profileSaving}
            onChange={(event) => setProfileName(event.target.value)}
            autoComplete="name"
            placeholder="표시 이름"
          />
        </label>
        <div className="settings-actions-row">
          <button className="primary-button compact" type="button" onClick={saveProfileName} disabled={profileSaving}>
            {profileSaving ? '저장 중' : '저장'}
          </button>
          <button className="secondary-button compact" type="button" onClick={signOut}>로그아웃</button>
        </div>
        {profileError && <p role="alert" className="form-error">{profileError}</p>}
      </SettingsSection>

      <SettingsSection
        sectionId="sharing"
        eyebrow="Sharing"
        title="친구/공유"
        summary={sharingSummary}
        open={Boolean(openSections.sharing)}
        onToggle={toggleSettingsSection}
        className="share-settings-panel"
      >
        <ShareSettingsPanel sharing={sharing} embedded />
      </SettingsSection>

      <SettingsSection
        sectionId="categories"
        eyebrow="Categories"
        title="카테고리 설정"
        summary={`${CATEGORIES.length}개 카테고리`}
        open={Boolean(openSections.categories)}
        onToggle={toggleSettingsSection}
        action={(
          <CompactToggle
            checked={Boolean(settings.sort_by_record_count)}
            disabled={settingsBlocked || !recordsReady}
            onChange={toggleSortByRecordCount}
            label="기록순"
          />
        )}
      >

        <div className="category-settings-list compact-category-list">
          {displayedCategoryOrder.map((categoryId) => {
            const category = CATEGORIES.find((item) => item.id === categoryId);
            if (!category) return null;
            const hidden = settings.hidden_categories.includes(category.id);
            return (
              <button
                type="button"
                className={hidden ? 'category-setting-card is-hidden' : 'category-setting-card'}
                key={category.id}
                disabled={settingsBlocked}
                onClick={() => setSelectedCategoryId(category.id)}
              >
                <div className="category-setting-head">
                  <CategoryIcon categoryId={category.id} />
                  <div>
                    <strong>{category.label}</strong>
                    <small>
                      {recordsReady ? (countByCategory[category.id] || 0) + '개' : '집계 중'} · {hidden ? '숨김' : '표시'} · {FINANCE_MODES[settings.finance_modes[category.id] || 'excluded']}
                      {settings.favorite_categories?.includes(category.id) ? ' · 즐겨찾기' : ''}
                      {sharing.supportsSharing?.(category.id) ? ` · ${sharingSummary}` : ''}
                    </small>
                  </div>
                </div>
                <span className="row-chevron">›</span>
              </button>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection
        sectionId="data"
        eyebrow="My Data"
        title="내 데이터"
        summary={recordsReady ? records.length + '개 기록' + (events.length ? ' · 일정 ' + events.length + '개' : '') : '집계 중'}
        open={Boolean(openSections.data)}
        onToggle={toggleSettingsSection}
        className="data-settings-panel"
      >
        {!recordsReady ? <p className="muted">전체 기록을 확인한 뒤 내보내기와 복구를 사용할 수 있어요.</p>
          : settingsBlocked ? <p className="muted">설정을 불러온 후 내보낼 수 있습니다.</p>
          : <DataExportPanel userId={userId} records={records} eventCount={events.length} profile={profile} settings={settings} onExportRecords={onExportRecords} />}
        {recordsReady && recovery && <RecoveryPanel key={userId} userId={userId} recovery={recovery} />}
        <AuthDiagnosticsActions />
      </SettingsSection>

      <SettingsSection
        sectionId="integrations"
        eyebrow="Integrations"
        title="알림/연동"
        summary="캘린더 · Muse"
        open={Boolean(openSections.integrations)}
        onToggle={toggleSettingsSection}
        className="integration-panel"
      >
        {calendarSync && <GoogleCalendarConnection key={userId} result={linkResult} onDismissResult={onDismissCalendarResult}
          calendarSync={calendarSync} focusCalendar={focusCalendar} />}
        {userId && <MuseTokens key={'muse-' + userId} userId={userId} />}
        <fieldset className="reminder-settings" disabled={settingsBlocked}>
        <p className="muted">지정한 날짜가 없는 달에는 그달 마지막 날에 알려드려요.</p>
        <div className="settings-row reminder-setting-row">
          <div>
            <strong>월급 등록 알림</strong>
            <span>지정한 날짜에 앱을 켜면 월급 기록을 바로 등록할 수 있게 알려줍니다.</span>
          </div>
          <div className="reminder-controls">
            <input
              type="number"
              min="1"
              max="31"
              inputMode="numeric"
              value={settings.reminder_settings?.salary?.day || ''}
              onChange={(event) => updateReminderSetting('salary', { day: event.target.value })}
              placeholder="일"
              aria-label="월급일"
            />
            <CompactToggle
              checked={Boolean(settings.reminder_settings?.salary?.enabled)}
              onChange={(checked) => updateReminderSetting('salary', { enabled: checked })}
              label={settings.reminder_settings?.salary?.enabled ? 'ON' : 'OFF'}
            />
          </div>
        </div>
        <div className="settings-row reminder-setting-row">
          <div>
            <strong>적금 등록 알림</strong>
            <span>지정한 날짜에 적금 납입 기록을 빠르게 추가할 수 있게 알려줍니다.</span>
          </div>
          <div className="reminder-controls">
            <input
              type="number"
              min="1"
              max="31"
              inputMode="numeric"
              value={settings.reminder_settings?.savings?.day || ''}
              onChange={(event) => updateReminderSetting('savings', { day: event.target.value })}
              placeholder="일"
              aria-label="적금일"
            />
            <CompactToggle
              checked={Boolean(settings.reminder_settings?.savings?.enabled)}
              onChange={(checked) => updateReminderSetting('savings', { enabled: checked })}
              label={settings.reminder_settings?.savings?.enabled ? 'ON' : 'OFF'}
            />
          </div>
        </div>
        <div className="settings-row reminder-setting-row">
          <div>
            <strong>구독료 등록 알림</strong>
            <span>지정한 날짜에 구독료 기록을 빠르게 추가할 수 있게 알려줍니다.</span>
          </div>
          <div className="reminder-controls">
            <input
              type="number"
              min="1"
              max="31"
              inputMode="numeric"
              value={settings.reminder_settings?.subscription?.day || ''}
              onChange={(event) => updateReminderSetting('subscription', { day: event.target.value })}
              placeholder="일"
              aria-label="구독료일"
            />
            <CompactToggle
              checked={Boolean(settings.reminder_settings?.subscription?.enabled)}
              onChange={(checked) => updateReminderSetting('subscription', { enabled: checked })}
              label={settings.reminder_settings?.subscription?.enabled ? 'ON' : 'OFF'}
            />
          </div>
        </div>
        </fieldset>
        <div className="settings-row">
          <div>
            <strong>한국투자 API</strong>
            <span>키와 토큰은 브라우저가 아니라 Supabase Edge Function secret으로만 다루도록 준비되어 있습니다.</span>
          </div>
        </div>
        <div className="settings-row">
          <div>
            <strong>누락된 날씨 채우기</strong>
            <span>기존 기록 중 날씨가 없는 항목만 찾아서 저장합니다. 이미 저장된 날씨는 다시 불러오지 않습니다.</span>
            {weatherBackfill.message && <small>{weatherBackfill.message}</small>}
          </div>
          <button
            type="button"
            className="secondary-button compact"
            onClick={handleBackfillWeather}
            disabled={!recordsReady || weatherBackfill.running}
          >
            {weatherBackfill.running ? '실행 중' : '실행'}
          </button>
        </div>
      </SettingsSection>

      {isOwner && (
        <SettingsSection
          sectionId="admin"
          eyebrow="Admin"
          title="회원관리"
          summary="관리자 전용"
          open={Boolean(openSections.admin)}
          onToggle={toggleSettingsSection}
          className="admin-panel"
        >
          <AdminUserList key={userId} enabled={isOwner} embedded />
        </SettingsSection>
      )}

      {selectedCategory && (
        <div className="modal-backdrop">
          <section className="category-option-modal bottom-sheet" role="dialog" aria-modal="true" aria-label={selectedCategory.label}>
            <header className="modal-header">
              <div className="category-setting-head">
                <CategoryIcon categoryId={selectedCategory.id} />
                <div>
                  <p className="eyebrow">Category</p>
                  <h2>{selectedCategory.label}</h2>
                </div>
              </div>
              <button type="button" className="icon-button" onClick={() => setSelectedCategoryId(null)} aria-label="닫기">×</button>
            </header>

            <div className="category-option-group">
              <CompactToggle
                checked={selectedFavorite}
                onChange={(checked) => toggleFavorite(selectedCategory.id, checked)}
                label={selectedFavorite ? '즐겨찾기 등록됨' : '즐겨찾기에 추가'}
              />
              <p className="muted compact-help">
                홈의 즐겨찾기에서 이 카테고리로 바로 이동할 수 있습니다.
              </p>
            </div>

            <div className="category-option-group">
              <CompactToggle
                checked={!selectedHidden}
                onChange={() => toggleHidden(selectedCategory.id)}
                label={selectedHidden ? '홈에서 숨김' : '홈에 표시'}
              />
            </div>

            <div className="category-option-group">
              <span>메인 집계</span>
              <div className="option-segment-grid">
                {Object.entries(FINANCE_MODES).map(([mode, label]) => (
                  <button
                    type="button"
                    key={mode}
                    className={(settings.finance_modes[selectedCategory.id] || 'excluded') === mode ? 'is-selected' : ''}
                    onClick={() => setFinanceMode(selectedCategory.id, mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {saveError && <p className="form-error" role="alert">{saveError}</p>}
            {sharing.supportsSharing?.(selectedCategory.id) && (
              <div className="category-option-group video-comparison">
                {sharing.shareReady ? (
                  <CompactToggle
                    checked={selectedShared}
                    onChange={(checked) => setCategorySharing(selectedCategory.id, checked)}
                    disabled={sharing.shareSaving}
                    label={sharing.shareSaving ? '저장 중' : '영상 친구 비교'}
                  />
                ) : sharing.shareError ? (
                  <div>
                    <p className="form-error" role="alert">{sharing.shareError}</p>
                    <button type="button" className="secondary-button compact" onClick={sharing.reloadShareSettings}>다시 확인</button>
                  </div>
                ) : <span role="status">영상 비교 설정 확인 중</span>}
                <p className="muted compact-help">
                  같은 작품을 본 친구와 서로 비교를 켜면 내 표시 이름, 평점, 시청 기간과 후기 또는 메모 앞 140자가 보입니다.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
