import {useEffect, useState} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {charactersV3Api, characterV3ErrorMessage} from '../character/api';
import type {ForgeCharacterPreview} from '../character/types';
import {LaboratoryLevelPicker} from '../components/LaboratoryLevelPanel';
import {LaboratoryAccountCopy} from '../components/LaboratoryReplay';
import {useAuth} from '../contexts/AuthContext';
import {monstersApi} from '../monsters/api';
import type {Monster} from '../monsters/types';
import {hasLaboratorySession} from '../solo-combat/laboratorySession';
import SoloCombatPage from './SoloCombatPage';
import './CharacterForge.css';
import './CharactersRoster.css';

export default function CombatLabPage() {
  const {id} = useParams();
  const navigate = useNavigate();
  const {user}=useAuth();
  const [restoring,setRestoring]=useState(false);
  const [characters, setCharacters] = useState<ForgeCharacterPreview[]>([]);
  const [monsters, setMonsters] = useState<Monster[]>([]);
  const [characterId, setCharacterId] = useState('');
  const [selectedLevel, setSelectedLevel] = useState<number>();
  const [monsterId, setMonsterId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    setReplacing(false);
    setSelectedLevel(undefined);
    if (id || !characterId) return;
    try { setSaved(hasLaboratorySession(characterId)); }
    catch { setError('Браузер не разрешил прочитать локальную сцену.'); }
  }, [characterId, id]);
  useEffect(() => {
    if(id) return;
    let active = true;
    void Promise.all([charactersV3Api.listPreviews(), monstersApi.list({page:1,limit:100})])
      .then(([rows, catalog]) => {
        if(!active) return;
        const owned = rows.filter(row => row.access_mode === 'owner' && row.character_type !== 'dungeon_crawl');
        setCharacters(owned); setMonsters(catalog.monsters);
        setCharacterId(owned[0]?.id ?? ''); setMonsterId(catalog.monsters[0]?.id ?? '');
      }).catch(reason => {if(active)setError(characterV3ErrorMessage(reason,'Не удалось загрузить участников'));})
      .finally(() => {if(active)setLoading(false);});
    return () => {active=false;};
  },[id]);
  if(id) return <SoloCombatPage key={id} laboratory />;
  const start = () => {
    if(!characterId || !monsterId) return;
    try {
      if (hasLaboratorySession(characterId) && !replacing) { setSaved(true); setReplacing(true); return; }
      navigate(`/combat-lab/${characterId}?${monsterId}=${quantity}`, {
        state: {replaceScene: replacing ? characterId : undefined, laboratoryLevel: selectedLevel},
      });
    } catch {setError('Не удалось сохранить тестовую сцену в этом браузере.');}
  };
  return <main className="forge combat-lab-setup"><section className="sheet-scroll">
    <span className="forge-note">ПОЛИГОН</span><h1>Тестовый бой</h1>
    <p>Сцена сохраняется в этом браузере. Чтобы продолжить бой на другом устройстве, сохраните копию в аккаунте и загрузите её для того же героя. Исходные листы останутся без изменений.</p>
    <p>В меню «Сцена» можно добавить участников, настроить карту и инициативу. Нажмите «Запомнить старт», чтобы повторять бой с выбранными настройками.</p>
    {error && <p className="issues" role="alert">{error}</p>}
    {loading ? <p role="status">Загружаем участников…</p> : <>
      {!characters.length ? <p>Сначала <Link to="/character-forge">создайте стандартного персонажа</Link>.</p> :
        <div className="combat-lab-fields">
          <label>Персонаж<select disabled={restoring} aria-label="Персонаж" value={characterId} onChange={event => setCharacterId(event.target.value)}>{characters.map(row => <option key={row.id} value={row.id}>{row.name} · уровень {row.level}</option>)}</select></label>
          <label>Противник<select aria-label="Противник" value={monsterId} onChange={event => setMonsterId(event.target.value)}>{monsters.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>Количество<input aria-label="Количество" type="number" min={1} max={12} value={quantity} onChange={event => setQuantity(Math.max(1,Math.min(12,Number(event.target.value) || 1)))} /></label>
          <LaboratoryLevelPicker level={selectedLevel ?? characters.find(row => row.id === characterId)?.level ?? 1}
            onChange={setSelectedLevel} />
          <div className="combat-lab-actions">
            {replacing && <p role="alert">Новая сцена заменит текущий бой, его начало и предыдущую попытку для этого персонажа.</p>}
            {saved && !replacing && <Link className="forge-btn" to={`/combat-lab/${characterId}`}>Продолжить сохранённую сцену</Link>}
            <button type="button" className={saved && !replacing ? 'forge-btn ghost' : 'forge-btn'} disabled={restoring || !monsterId || !characterId} onClick={start}>
              {replacing ? 'Заменить сцену' : 'Создать тестовую сцену'}
            </button>
            {replacing && <button type="button" className="forge-btn ghost" onClick={() => setReplacing(false)}>Отмена</button>}
          </div>
          {user?.id && characterId && <LaboratoryAccountCopy id={characterId} ownerId={user.id} locked={restoring||replacing}
            canSave={saved} setBusy={setRestoring} onRestore={()=>navigate('/combat-lab/'+characterId)} />}
        </div>}
    </>}
    <Link to="/characters-forge" className="forge-btn ghost">К персонажам</Link>
  </section></main>;
}
