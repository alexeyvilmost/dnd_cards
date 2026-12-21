import {useState} from 'react';
import {RotateCcw} from 'lucide-react';
import {useNavigate} from 'react-router-dom';
import {roguelikeApi, type RoguelikeRun} from '../roguelike/api';
import {newRequestId} from '../api/requestId';
import SheetActionLine from '../components/SheetActionLine';
import {useSiteSettings} from '../settings';

// Only keep an unacknowledged operation ID across reloads in this tab.
function pendingStart(key: string) {
  try { return sessionStorage.getItem(key) || ''; } catch { return ''; }
}

export default function UrvinRepeatStart({run, busy, onBusy}: {run: RoguelikeRun; busy: boolean; onBusy: (busy: boolean) => void}) {
  const navigate = useNavigate();
  const settings = useSiteSettings();
  const key = `urvin-repeat:${run.user_id}:${run.id}`;
  const [command, setCommand] = useState(() => pendingStart(key));
  const [error, setError] = useState('');
  if (!run.can_repeat_start || run.mode !== 'urvin' || run.status === 'active' || !run.journey || run.journey.challenge_code) return null;
  const aura = run.journey.aura;
  const clearPending = () => {
    try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
    setCommand('');
    setError('');
  };
  const start = async () => {
    if (!command || busy) return;
    onBusy(true);
    setError('');
    try { sessionStorage.setItem(key, command); } catch { /* The same command remains in component state. */ }
    try {
      const id = await roguelikeApi.repeatStart(run.id, command);
      clearPending();
      navigate(`/roguelike/${id}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось начать забег. Повторите запрос.');
    } finally { onBusy(false); }
  };
  if (!command) return <button type="button" className="roguelike-secondary" disabled={busy}
    onClick={() => setCommand(newRequestId())}><RotateCcw size={15} aria-hidden="true"/>Повторить старт</button>;
  return <section className="run-start-confirm" aria-label="Повтор стартовой сборки">
    <p>Герои начнут с 1-го уровня, с прежним снаряжением и на той же сложности.
      Маршрут будет новым. Опыт и добыча останутся в прежнем забеге.</p>
    <div className="run-ending-aura">
      <span>Стартовая аура</span>
      <SheetActionLine effectRef={aura} name={aura.name} imageUrl={aura.image_url}
        description={aura.description} variant={settings.entityDisplay.effects} iconShape="round" onActivate={()=>{}}/>
    </div>
    {error && <p className="roguelike-error" role="alert">{error}</p>}
    <div className="run-entry-actions">
      <button type="button" className="roguelike-primary" disabled={busy} onClick={() => void start()}>
        {error || pendingStart(key) === command ? 'Повторить запрос' : 'Начать заново'}
      </button>
      <button type="button" className="roguelike-secondary" disabled={busy} onClick={clearPending}>Отмена</button>
    </div>
  </section>;
}
