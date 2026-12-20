import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import AudioDirector from './audio/AudioDirector';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import { DiceDialogProvider } from './contexts/DiceDialogContext';
import { ChoiceDialogProvider } from './contexts/ChoiceDialogContext';
import { ReactionPromptProvider } from './contexts/ReactionPromptContext';
import { PinModeProvider } from './hooks/usePinMode';
import { EntityDetailProvider } from './components/EntityDetailProvider';
import { CharacterFormulaRoot } from './contexts/CharacterFormulaContext';
import Layout from './components/Layout';
import { QuickSearch } from './components/navigation/QuickSearch';
import AuthenticatedSectionGate from './components/AuthenticatedSectionGate';
import ProtectedRoute from './components/ProtectedRoute';
import ContentEditorGate from './components/ContentEditorGate';
import NotFound from './pages/NotFound';
import MobileSuggestion from './mobile/MobileSuggestion';
import CharacterV3AccessNotice from './components/CharacterV3AccessNotice';
import { campaignsEnabled, discoverCampaigns } from './campaigns/availability';

// Ленивая загрузка страниц (code-splitting по роутам) — уменьшает основной чанк.
const Settings = lazy(() => import('./pages/Settings'));
const CampaignsPage = lazy(() => import('./campaigns/CampaignsPage'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const CardLibrary = lazy(() => import('./pages/CardLibrary'));
const HandoutLibrary = lazy(() => import('./handouts/HandoutLibrary'));
const HandoutBuilder = lazy(() => import('./handouts/HandoutBuilder'));
const HomePage = lazy(() => import('./pages/HomePage'));
const CardCreator = lazy(() => import('./pages/CardCreator'));
const CardExport = lazy(() => import('./pages/CardExport'));
const WeaponTemplates = lazy(() => import('./pages/WeaponTemplates'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const Groups = lazy(() => import('./pages/Groups'));
const CreateGroup = lazy(() => import('./pages/CreateGroup'));
const JoinGroup = lazy(() => import('./pages/JoinGroup'));
const GroupDetail = lazy(() => import('./pages/GroupDetail'));
const Inventory = lazy(() => import('./pages/Inventory'));
const CreateInventory = lazy(() => import('./pages/CreateInventory'));
const InventoryDetail = lazy(() => import('./pages/InventoryDetail'));
const AddItemToInventory = lazy(() => import('./pages/AddItemToInventory'));
const CharacterForge = lazy(() => import('./pages/CharacterForge'));
const CharacterSheetMVP = lazy(() => import('./pages/CharacterSheetMVP'));
const PaperSheetEntry = lazy(() => import('./pages/PaperSheetEntry'));
const PaperCharacterForge = lazy(() => import('./pages/PaperCharacterForge'));
const CharactersForgeList = lazy(() => import('./pages/CharactersForgeList'));
const InitiativeTracker = lazy(() => import('./pages/InitiativeTracker'));
const CardTypeSelection = lazy(() => import('./pages/CardTypeSelection'));
const WeaponSelection = lazy(() => import('./pages/WeaponSelection'));
const EquipmentSelection = lazy(() => import('./pages/EquipmentSelection'));
const PotionSelection = lazy(() => import('./pages/PotionSelection'));
const IngredientSelection = lazy(() => import('./pages/IngredientSelection'));
const TrinketSelection = lazy(() => import('./pages/TrinketSelection'));
const ShopNew = lazy(() => import('./pages/ShopNew'));
const ShopDetail = lazy(() => import('./pages/ShopDetail'));
const ActionCreator = lazy(() => import('./pages/ActionCreator'));
const EffectCreator = lazy(() => import('./pages/EffectCreator'));
const PassiveCreator = lazy(() => import('./pages/PassiveCreator'));
const SpellCreator = lazy(() => import('./pages/SpellCreator'));
const EntityPage = lazy(() => import('./pages/EntityPage'));
const FeatCreator = lazy(() => import('./pages/FeatCreator'));
const BackgroundCreator = lazy(() => import('./pages/BackgroundCreator'));
const RaceCreator = lazy(() => import('./pages/RaceCreator'));
const ClassCreator = lazy(() => import('./pages/ClassCreator'));
const ResourceCreator = lazy(() => import('./pages/ResourceCreator'));
const VariableCreator = lazy(() => import('./pages/VariableCreator'));
const ConceptCreator = lazy(() => import('./pages/ConceptCreator'));
const ImageStudio = lazy(() => import('./pages/ImageStudio'));
const EncounterList = lazy(() => import('./pages/EncounterList'));
const EncounterBoard = lazy(() => import('./pages/EncounterBoard'));
const MobileCharactersPage = lazy(() => import('./mobile/MobileCharactersPage'));
const MobileCharacterSheet = lazy(() => import('./mobile/MobileCharacterSheet'));
const MobileCharacterWizard = lazy(() => import('./mobile/MobileCharacterWizard'));
const MobileEntityCatalog = lazy(() => import('./mobile/MobileEntityCatalog'));
const RulesLab = lazy(() => import('./pages/RulesLab'));
const MonsterLibrary = lazy(() => import('./pages/MonsterLibrary'));
const MonsterCreator = lazy(() => import('./pages/MonsterCreator'));
const SoloCombatPage = lazy(() => import('./pages/SoloCombatPage'));
const CombatLabPage = lazy(() => import('./pages/CombatLabPage'));
const RoguelikePage = lazy(() => import('./pages/RoguelikePage'));
const RulesAuthorityBoundary = lazy(() => import('./components/RulesAuthorityBoundary'));

const isRulesLabPath = (path: string) => path === '/rules-lab' || path.startsWith('/rules-lab/');

function AppContent() {
  const location = useLocation();
  const isRulesLab = isRulesLabPath(location.pathname);
  const isPaperSheet = /^\/paper-sheet(?:\/[^/]+(?:\/(?:forge|level-up))?)?\/?$/.test(location.pathname);
  // Acceptance lab deliberately has no API/auth dependency or application-wide providers.
  if (isRulesLab) {
    return (
      <ErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<div style={{ padding: '60px 24px', textAlign: 'center', color: '#a59886' }}>Загрузка…</div>}>
          <Routes>
            <Route path="/rules-lab/:scenarioId?" element={<RulesLab />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    );
  }

  // The paper editor has its own document storage, independent of game-rule authority.
  // Reuse the catalog's previews and detail host without bootstrapping game rules.
  if (isPaperSheet) {
    return (
        <ErrorBoundary resetKey={location.pathname}>
          <CharacterFormulaRoot>
            <PinModeProvider>
              <EntityDetailProvider readOnly>
                <ChoiceDialogProvider>
                  <Suspense fallback={<div style={{ padding: '60px 24px', textAlign: 'center' }}>Загрузка листа…</div>}>
                    <Routes>
                      <Route path="/paper-sheet/create" element={<Layout><PaperCharacterForge /></Layout>} />
                      <Route path="/paper-sheet/:id/forge" element={<Layout><PaperCharacterForge /></Layout>} />
                      <Route path="/paper-sheet/:id/level-up" element={<Layout><PaperCharacterForge levelUp /></Layout>} />
                      <Route path="/paper-sheet/:id?" element={<Layout><PaperSheetEntry /></Layout>} />
                    </Routes>
                  </Suspense>
                </ChoiceDialogProvider>
              </EntityDetailProvider>
            </PinModeProvider>
          </CharacterFormulaRoot>
        </ErrorBoundary>
    );
  }

  const withRulesAuthority = (children: ReactNode) => (
    <RulesAuthorityBoundary>{children}</RulesAuthorityBoundary>
  );

  return (
    <>
      <ToastProvider>
        <CharacterV3AccessNotice />
        <CharacterFormulaRoot>
        <DiceDialogProvider>
        <ChoiceDialogProvider>
        <ReactionPromptProvider>
        <PinModeProvider>
        <EntityDetailProvider>
        <ErrorBoundary resetKey={location.pathname}>
        <Suspense fallback={<div style={{ padding: '60px 24px', textAlign: 'center', color: '#a59886' }}>Загрузка…</div>}>
        <MobileSuggestion />
        <Routes>
        {/* Публичные маршруты */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/account" element={<ProtectedRoute><Layout><AccountPage /></Layout></ProtectedRoute>} />

        {/* CharacterV3 хранит личные листы/журналы и требует валидную сессию. */}
        <Route path="/character-forge" element={<ProtectedRoute>{withRulesAuthority(<CharacterForge />)}</ProtectedRoute>} />
        <Route path="/character-forge/:id" element={<ProtectedRoute>{withRulesAuthority(<CharacterForge />)}</ProtectedRoute>} />
        <Route path="/characters-forge" element={location.search && new URLSearchParams(location.search).get('tab') === 'paper'
          ? <Layout><CharactersForgeList /></Layout>
          : <AuthenticatedSectionGate section="characters"><Layout><CharactersForgeList /></Layout></AuthenticatedSectionGate>} />
        <Route path="/spell/:id" element={<Layout><EntityPage fixedType="spells" /></Layout>} />
        <Route path="/entity/:type/:id" element={<Layout><EntityPage /></Layout>} />
        <Route path="/characters-v3/:id" element={<ProtectedRoute>{withRulesAuthority(<Layout workspace><CharacterSheetMVP /></Layout>)}</ProtectedRoute>} />
        <Route path="/characters-v3/:id/combat" element={<ProtectedRoute>{withRulesAuthority(<Layout workspace><SoloCombatPage /></Layout>)}</ProtectedRoute>} />
        <Route path="/combat-lab/:id?" element={<ProtectedRoute>{withRulesAuthority(<Layout workspace><CombatLabPage /></Layout>)}</ProtectedRoute>} />
        <Route path="/roguelike" element={<AuthenticatedSectionGate section="runs">{withRulesAuthority(<Layout><RoguelikePage /></Layout>)}</AuthenticatedSectionGate>} />
        <Route path="/roguelike/:id" element={<AuthenticatedSectionGate section="runs">{withRulesAuthority(<Layout><RoguelikePage /></Layout>)}</AuthenticatedSectionGate>} />

        {/* Отдельный мобильный интерфейс игрока */}
        <Route path="/m" element={<Navigate to="/m/characters" replace />} />
        <Route path="/m/characters" element={<ProtectedRoute><MobileCharactersPage /></ProtectedRoute>} />
        <Route path="/m/characters/new" element={<ProtectedRoute>{withRulesAuthority(<MobileCharacterWizard />)}</ProtectedRoute>} />
        <Route path="/m/characters/:id" element={<ProtectedRoute>{withRulesAuthority(<MobileCharacterSheet />)}</ProtectedRoute>} />
        <Route path="/m/characters/:id/edit" element={<ProtectedRoute>{withRulesAuthority(<MobileCharacterWizard />)}</ProtectedRoute>} />
        <Route path="/m/characters/:id/level-up" element={<ProtectedRoute>{withRulesAuthority(<MobileCharacterWizard />)}</ProtectedRoute>} />
        <Route path="/m/characters/:id/add" element={<ProtectedRoute>{withRulesAuthority(<MobileEntityCatalog />)}</ProtectedRoute>} />
        <Route path="/m/characters/:id/add/:type" element={<ProtectedRoute>{withRulesAuthority(<MobileEntityCatalog />)}</ProtectedRoute>} />

        {/* Защищенные маршруты */}
        <Route path="/" element={<HomePage />} />
        <Route path="/library" element={<Layout><CardLibrary /></Layout>} />
        <Route path="/handouts" element={<Layout><HandoutLibrary /></Layout>} />
        <Route path="/handouts/new" element={<Layout><HandoutBuilder /></Layout>} />
        <Route path="/handouts/:id" element={<Layout><HandoutBuilder /></Layout>} />
        {campaignsEnabled() && <>
          <Route path="/campaigns" element={<Layout workspace><CampaignsPage /></Layout>} />
          <Route path="/campaigns/share/:token?" element={<Layout workspace><CampaignsPage /></Layout>} />
          <Route path="/campaigns/:campaignId" element={<ProtectedRoute><Layout workspace><CampaignsPage /></Layout></ProtectedRoute>} />
        </>}
        <Route path="/encounters" element={
          <ProtectedRoute>
            <Layout>
              <EncounterList />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/encounter/:id" element={
          <ProtectedRoute>
            {withRulesAuthority(<Layout><EncounterBoard /></Layout>)}
          </ProtectedRoute>
        } />
        <Route path="/create" element={
          <ProtectedRoute>
            <Layout>
              <CardTypeSelection />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/card-creator" element={
          <ProtectedRoute>
            <Layout>
              <CardCreator />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/edit/:id" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="cards"><CardCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/export" element={
          <ProtectedRoute>
            <Layout>
              <CardExport />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/templates" element={
          <ProtectedRoute>
            <Layout>
              <WeaponTemplates />
            </Layout>
          </ProtectedRoute>
        } />
        
        {/* Card creation routes */}
        <Route path="/card-creator/weapon" element={
          <ProtectedRoute>
            <Layout>
              <WeaponSelection />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/card-creator/equipment" element={
          <ProtectedRoute>
            <Layout>
              <EquipmentSelection />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/card-creator/potion" element={
          <ProtectedRoute>
            <Layout>
              <PotionSelection />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/card-creator/ingredient" element={
          <ProtectedRoute>
            <Layout>
              <IngredientSelection />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/card-creator/trinket" element={
          <ProtectedRoute>
            <Layout>
              <TrinketSelection />
            </Layout>
          </ProtectedRoute>
        } />
        
        {/* Group routes */}
        <Route path="/groups" element={
          <ProtectedRoute>
            <Layout>
              <Groups />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/groups/create" element={
          <ProtectedRoute>
            <Layout>
              <CreateGroup />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/groups/join" element={
          <ProtectedRoute>
            <Layout>
              <JoinGroup />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/groups/:id" element={
          <ProtectedRoute>
            <Layout>
              <GroupDetail />
            </Layout>
          </ProtectedRoute>
        } />
        
        {/* Inventory routes */}
        <Route path="/inventory" element={
          <ProtectedRoute>
            <Layout>
              <Inventory />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/inventory/create" element={
          <ProtectedRoute>
            <Layout>
              <CreateInventory />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/inventory/:id" element={
          <ProtectedRoute>
            <Layout>
              <InventoryDetail />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/inventory/:id/add-item" element={
          <ProtectedRoute>
            <Layout>
              <AddItemToInventory />
            </Layout>
          </ProtectedRoute>
        } />
        
        {/* Актуальные персонажи V3: список и создание через Forge. */}
        <Route path="/characters-v3" element={<Navigate to="/characters-forge" replace />} />
        <Route path="/characters-v3/create" element={<Navigate to="/character-forge" replace />} />
        <Route path="/characters-v3/:id/edit" element={<ProtectedRoute>{withRulesAuthority(<CharacterForge />)}</ProtectedRoute>} />
        
        {/* Настройки сайта */}
        <Route path="/settings" element={
          <Layout>
            <Settings />
          </Layout>
        } />

        <Route path="/initiative" element={
          <ProtectedRoute>
            {withRulesAuthority(<Layout><InitiativeTracker /></Layout>)}
          </ProtectedRoute>
        } />

        <Route path="/monsters" element={
          <Layout><MonsterLibrary /></Layout>
        } />
        <Route path="/monster-forge" element={
          <ProtectedRoute><ContentEditorGate kind="monsters"><Layout><MonsterCreator /></Layout></ContentEditorGate></ProtectedRoute>
        } />
        <Route path="/monster-forge/:id" element={
          <ProtectedRoute><ContentEditorGate kind="monsters"><Layout><MonsterCreator /></Layout></ContentEditorGate></ProtectedRoute>
        } />

        {/* Shop routes */}
        <Route path="/shop/new" element={
          <ProtectedRoute>
            <Layout>
              <ShopNew />
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/shop/:slug" element={
          <ProtectedRoute>
            <Layout>
              <ShopDetail />
            </Layout>
          </ProtectedRoute>
        } />

        {/* Action routes */}
        <Route path="/action-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="actions"><ActionCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/resource-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="resources"><ResourceCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/variable-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="variables"><VariableCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        <Route path="/concept-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="concepts"><ConceptCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        {/* Effect routes */}
        <Route path="/passive-creator" element={<ProtectedRoute><ContentEditorGate kind="passives"><Layout><PassiveCreator/></Layout></ContentEditorGate></ProtectedRoute>}/>
        <Route path="/effect-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="effects"><EffectCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        {/* Image generation studio */}
        <Route path="/image-generator" element={
          <ProtectedRoute>
            <Layout>
              <ImageStudio />
            </Layout>
          </ProtectedRoute>
        } />

        {/* Spell routes */}
        <Route path="/spell-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="spells"><SpellCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        {/* Feat routes */}
        <Route path="/feat-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="feats"><FeatCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        {/* Background routes */}
        <Route path="/background-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="backgrounds"><BackgroundCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/race-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="races"><RaceCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />
        <Route path="/class-creator" element={
          <ProtectedRoute>
            <Layout>
              <ContentEditorGate kind="classes"><ClassCreator /></ContentEditorGate>
            </Layout>
          </ProtectedRoute>
        } />

        {/* Любой неизвестный URL — страница «не найдено» (иначе белый экран) */}
        <Route path="*" element={<NotFound />} />
      </Routes>
        </Suspense>
        </ErrorBoundary>
        </EntityDetailProvider>
        </PinModeProvider>
        </ReactionPromptProvider>
        </ChoiceDialogProvider>
        </DiceDialogProvider>
        </CharacterFormulaRoot>
      </ToastProvider>
    </>
  );
}

function App() {
  const {pathname} = useLocation();
  const [discovered, setDiscovered] = useState(() => document.documentElement.dataset.campaigns !== 'detect');
  useEffect(() => {
    if (discovered || isRulesLabPath(pathname)) return;
    let active = true;
    void discoverCampaigns().then(() => { if (active) setDiscovered(true); });
    return () => {active = false;};
  }, [discovered, pathname]);
  if (isRulesLabPath(pathname)) return <AppContent/>;
  if (!discovered && /^\/campaigns(?:\/|$)/.test(pathname)) return <main role="status">Открываем кампанию…</main>;
  // Keep one director mounted across the normal and paper-sheet branches.
  // The isolated rules lab still unmounts it and stops any previous theme.
  return <AuthProvider><AudioDirector/><QuickSearch/><AppContent/></AuthProvider>;
}

export default App;
