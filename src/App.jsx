import React, { useState, useMemo, useEffect, useRef } from 'react';
import Header from './components/Header';
import { consumeBackPop } from './hooks/useBackClose';
import NavTabs from './components/NavTabs';
import FilterBar from './components/FilterBar';
import GameList from './components/GameList';
import PlaceholderPage from './components/PlaceholderPage';
import ConsumePage from './components/pages/ConsumePage';
import FoodPage from './components/pages/FoodPage';
import EnvironmentPage from './components/pages/EnvironmentPage';
import AgricolaScoreCalculator from './components/pages/AgricolaScoreCalculator';
import HelperMenuPage from './components/pages/HelperMenuPage';
import ChessClockPage from './components/pages/ChessClockPage';
import UniversalScorerPage from './components/pages/UniversalScorerPage';
import ScoreSheetPage from './components/pages/ScoreSheetPage';
import HourglassPage from './components/pages/HourglassPage';
import ServiceBellPage from './components/pages/ServiceBellPage';
import CheeseThiefPage from './components/pages/CheeseThiefPage';
import BladesAndRosePage from './components/pages/BladesAndRosePage';
import VoiceNarrationHubPage from './components/pages/VoiceNarrationHubPage';
import StarPlayerPage from './components/pages/StarPlayerPage';
import BsKingPage from './components/pages/BsKingPage';
import RentRulesPage from './components/pages/RentRulesPage';
import MemberPage from './components/pages/MemberPage';
import BookingPage from './components/pages/BookingPage';
import BookingAdminPage from './components/pages/BookingAdminPage';
import ScoringHubPage from './components/pages/ScoringHubPage';
import SevenWondersPage from './components/pages/SevenWondersPage';
import WingspanPage from './components/pages/WingspanPage';
import TerraformingMarsPage from './components/pages/TerraformingMarsPage';
import WyrmspanPage from './components/pages/WyrmspanPage';
import AkropolisPage from './components/pages/AkropolisPage';
import ConcordiaPage from './components/pages/ConcordiaPage';
import useGoogleSheet from './hooks/useGoogleSheet';
import useMemberGames from './hooks/useMemberGames';
import useActiveRentals from './hooks/useActiveRentals';
import EventBoardPage from './components/pages/EventBoardPage';
import StaffPage from './components/pages/StaffPage';
import useStaffProfile from './hooks/useStaffProfile';
import useSession from './hooks/useSession';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return <div style={{padding: '20px', color: 'red', background: 'white'}}>
        <h1>Something went wrong.</h1>
        <pre>{this.state.error.toString()}</pre>
        <pre>{this.state.error.stack}</pre>
      </div>;
    }
    return this.props.children;
  }
}

export default function App() {
  const { games, loading, error } = useGoogleSheet();
  const [activeTab, setActiveTab] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('tab') || 'home';
  });
  // 登入狀態：身分看 Firebase token 的 role，前端不另存任何身分資料
  const session = useSession();
  const loggedInMember = session.member;

  // 本機開發模式：自動視為已登入，方便測試會員功能
  const isDev = window.location.hostname === 'localhost';
  const effectivelyLoggedIn = isDev || !!loggedInMember;

  // 店員身分沒有會員資料，不查玩過／想玩清單
  const memberKey = loggedInMember && !loggedInMember.isStaffOnly ? loggedInMember.id : null;
  const { memberGames, getStatus, getRecord, toggleStatus, updateRating } = useMemberGames(memberKey);
  const { isRented, error: rentalsError } = useActiveRentals();

  // 店員／管理員身分：決定首頁要不要出現「店員專區」入口
  const { isStaff, isOwner } = useStaffProfile(session);
  const showStaffTab = isStaff || isOwner;

  const [filters, setFilters] = useState({
    searchQuery: '',
    playerCount: '',
    timeRange: '',
    category: '',
    tags: [],
    onlyHot: false,
    onlyTutorial: false,
    playerMode: '',
  });

  const availableCategories = useMemo(() => {
    const baseCats = ['派對', '陣營', '小品', '兒童', '策略', '雙人', '紙筆', '解謎', '抽象', 'RPG'];
    const sheetCats = games.map((g) => g.category).filter((c) => c && c !== '');
    return Array.from(new Set([...baseCats, ...sheetCats]));
  }, [games]);

  const availableTags = useMemo(() => {
    const allTags = games.flatMap((g) => g.tags).filter((t) => t && t !== '');
    return Array.from(new Set(allTags));
  }, [games]);

  const filteredGames = useMemo(() => {
    return games.filter((game) => {
      if (filters.onlyHot && !game.isHot) return false;

      if (filters.searchQuery) {
        const query = filters.searchQuery.toLowerCase();
        const matchName = game.name.toLowerCase().includes(query);
        const matchEnglish = game.englishName.toLowerCase().includes(query);
        if (!matchName && !matchEnglish) return false;
      }

      if (filters.playerCount) {
        const count = Number(filters.playerCount);
        if (game.minPlayers !== null && game.maxPlayers !== null) {
          if (count < game.minPlayers || count > game.maxPlayers) return false;
        }
      }

      if (filters.timeRange) {
        if (game.minTime === null) return false;
        const t = game.minTime;
        switch (filters.timeRange) {
          case '0-15':  if (t > 15) return false; break;
          case '15-30': if (t <= 15 || t > 30) return false; break;
          case '30-60': if (t <= 30 || t > 60) return false; break;
          case '60+':   if (t <= 60) return false; break;
          default: break;
        }
      }

      if (filters.category && game.category !== filters.category) return false;

      if (filters.tags && filters.tags.length > 0) {
        if (!filters.tags.every(tag => game.tags.includes(tag))) return false;
      }

      if (filters.onlyTutorial && !game.youtubeLink) return false;

      if (filters.playerMode && game.playerMode !== filters.playerMode) return false;

      return true;
    }).sort((a, b) => Number(b.isNew) - Number(a.isNew));
  }, [games, filters]);

  const renderContent = () => {
    switch (activeTab) {
      case 'consume':
        return <ConsumePage />;
      case 'food':
        return <FoodPage />;
      case 'rent':
        return <RentRulesPage />;
      case 'gamelist':
        return (
          <>
            <FilterBar
              filters={filters}
              onFilterChange={setFilters}
              availableCategories={availableCategories}
              availableTags={availableTags}
            />
            <GameList
              games={filteredGames}
              loading={loading}
              error={error}
              totalCount={games.length}
              allGames={games}
              memberId={effectivelyLoggedIn ? memberKey : null}
              memberGames={memberGames}
              getStatus={getStatus}
              getRecord={getRecord}
              onToggle={toggleStatus}
              onRate={updateRating}
              isRented={isRented}
              rentalsError={rentalsError}
            />
          </>
        );
      case 'environment':
        return <EnvironmentPage />;
      case 'member':
        return <MemberPage session={session} allGames={games} onNavigate={setActiveTab} />;
      case 'staff':
        return <StaffPage session={session} games={games} gamesLoading={loading} onNavigate={setActiveTab} />;
      case 'booking':
        return <BookingPage session={session} />;
      case 'booking-admin':
        return <BookingAdminPage session={session} onNavigate={setActiveTab} />;
      case 'helper-menu':
        return <HelperMenuPage onSelect={setActiveTab} />;
      case 'helper-agricola':
        return <AgricolaScoreCalculator games={games} />;
      case 'helper-clock':
        return <ChessClockPage />;
      case 'helper-scorer':
        return <UniversalScorerPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-scoresheet':
        return <ScoreSheetPage games={games} />;
      case 'helper-hourglass':
        return <HourglassPage />;
      case 'helper-service-bell':
        return <ServiceBellPage />;
      case 'helper-cheese-thief':
        return <CheeseThiefPage />;
      case 'helper-blades-rose':
        return <BladesAndRosePage />;
      case 'helper-voice-hub':
        return <VoiceNarrationHubPage onSelect={setActiveTab} />;
      case 'helper-scoring-hub':
        return <ScoringHubPage onSelect={setActiveTab} isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} />;
      case 'helper-7wonders':
        return <SevenWondersPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-wingspan':
        return <WingspanPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-terraforming':
        return <TerraformingMarsPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-wyrmspan':
        return <WyrmspanPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-akropolis':
        return <AkropolisPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-concordia':
        return <ConcordiaPage isLoggedIn={effectivelyLoggedIn} onGoToMember={() => setActiveTab('member')} games={games} />;
      case 'helper-star-player':
        return <StarPlayerPage />;
      case 'helper-bs-king':
        return <BsKingPage />;
      case 'event-board':
        return <EventBoardPage games={games} gamesLoading={loading} loggedInMember={loggedInMember} />;

      default:
        return null;
    }
  };

  const handleBack = () => {
    if (activeTab === 'booking-admin') {
      setActiveTab('member');
    } else if (activeTab === 'helper-cheese-thief' || activeTab === 'helper-blades-rose') {
      setActiveTab('helper-voice-hub');
    } else if (activeTab === 'helper-agricola' || activeTab === 'helper-scorer' || activeTab === 'helper-scoresheet' ||
               activeTab === 'helper-7wonders' || activeTab === 'helper-wingspan' || activeTab === 'helper-terraforming' ||
               activeTab === 'helper-wyrmspan' || activeTab === 'helper-akropolis' || activeTab === 'helper-concordia') {
      setActiveTab('helper-scoring-hub');
    } else if (activeTab === 'helper-clock' || activeTab === 'helper-hourglass' || activeTab === 'helper-service-bell' || activeTab === 'helper-voice-hub' || activeTab === 'helper-scoring-hub' || activeTab === 'helper-star-player' || activeTab === 'helper-bs-king') {
      setActiveTab('helper-menu');
    } else {
      setActiveTab('home');
    }
  };

  // 手機返回手勢／實體返回鍵＝跟左上角返回箭頭同一套邏輯。
  // 不在首頁時，瀏覽器紀錄裡固定墊一筆「APP 內頁」，返回時吃掉這筆並往上一層；回到首頁才真的離開。
  const tabRef = useRef(activeTab);
  const backRef = useRef(handleBack);
  tabRef.current = activeTab;
  backRef.current = handleBack;

  useEffect(() => {
    const inApp = window.history.state?.uggApp;
    if (activeTab !== 'home' && !inApp) window.history.pushState({ ...window.history.state, uggApp: true }, '');
    else if (activeTab === 'home' && inApp) window.history.back(); // 用左上箭頭回首頁時，把墊的那筆收掉
  }, [activeTab]);

  useEffect(() => {
    const onPop = () => {
      if (consumeBackPop()) return; // 有彈窗就只關彈窗
      if (tabRef.current !== 'home') backRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const isLineWebView = /Line\//.test(navigator.userAgent)
  const [showPwaTip, setShowPwaTip] = useState(
    () => isLineWebView && !localStorage.getItem('pwa_tip_dismissed')
  )

  function dismissPwaTip() {
    localStorage.setItem('pwa_tip_dismissed', '1')
    setShowPwaTip(false)
  }

  return (
    <div className="min-h-dvh">
      <div className="ambient-bg" aria-hidden="true" />
      <Header
        showBackButton={activeTab !== 'home'}
        onBack={handleBack}
      />
      <ErrorBoundary>
        {activeTab === 'home' ? (
        <div className="pt-4 pb-10">
            <NavTabs activeTab={activeTab} onTabChange={setActiveTab} showStaffTab={showStaffTab} />
          </div>
        ) : (
          renderContent()
        )}
      </ErrorBoundary>
      {showPwaTip && (
        <div className="fixed bottom-4 left-3 right-3 z-50 flex items-center gap-2 bg-stone-800 text-white text-xs rounded-2xl px-4 py-3 shadow-lg">
          <span className="shrink-0">📌</span>
          <span className="flex-1">想要全螢幕體驗？點右上角 <strong>⋮</strong> → 加到主畫面</span>
          <button onClick={dismissPwaTip} className="shrink-0 text-stone-400 hover:text-white transition pl-1 text-base leading-none">✕</button>
        </div>
      )}
    </div>
  );
}
