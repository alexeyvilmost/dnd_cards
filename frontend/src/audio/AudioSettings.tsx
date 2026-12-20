import {setSetting,useSiteSettings} from '../settings';
import {soundPlayer} from './player';
import {AUDIO_AVAILABLE} from './availability';
export default function AudioSettings(){
 const settings=useSiteSettings();
 if(!AUDIO_AVAILABLE)return <p role="status">Звук временно отключён на время доработки. Ваши настройки громкости сохранены.</p>;
 return <div className="audio-settings">
  <label className="settings-panel-check"><input type="checkbox" checked={settings.audioEnabled} onChange={e=>setSetting('audioEnabled',e.target.checked)}/><span>Включить звук<small>Звук запускается после первого нажатия и приостанавливается в скрытой вкладке. Чтобы включить музыку, увеличьте её громкость.</small></span></label>
  {([['audioMaster','Общая громкость'],['audioMusic','Фоновая музыка'],['audioEffects','Эффекты и кубики']] as const).map(([key,label])=><label className="audio-volume" key={key}><span>{label} <output>{Math.round(settings[key]*100)}%</output></span><input type="range" aria-label={label} min="0" max="100" value={Math.round(settings[key]*100)} disabled={!settings.audioEnabled} onChange={e=>setSetting(key,Number(e.target.value)/100)}/></label>)}
  <button type="button" disabled={!settings.audioEnabled} onClick={()=>{soundPlayer.unlock();soundPlayer.playDefault('diceRoll');}}>Проверить звук кубиков</button>
  <p>Чтобы отключить только музыку или эффекты, установите громкость нужного канала на 0%.</p>
 </div>;
}
