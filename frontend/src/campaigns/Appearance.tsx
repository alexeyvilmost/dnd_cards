import { useState, type CSSProperties } from 'react';
import { Anchor, BookOpen, Castle, Church, Coins, Compass, Crown, DoorOpen, Eye, Feather, FileText, Flag, Flame, Gem, Heart, Home, KeyRound, Map, MapPin, Moon, Mountain, Shield, Skull, Star, Sun, Swords, Tent, TreePine, UserRound, Waves, Wine, Archive, type LucideIcon } from 'lucide-react';
import catalog from './appearanceCatalog.json';
import Modal from './Modal';

const icons: Record<string, LucideIcon> = { pin: MapPin, scroll: FileText, book: BookOpen, map: Map, compass: Compass, castle: Castle, home: Home, church: Church, trees: TreePine, mountain: Mountain, waves: Waves, tent: Tent, skull: Skull, swords: Swords, shield: Shield, chest: Archive, gem: Gem, coins: Coins, flame: Flame, star: Star, moon: Moon, sun: Sun, eye: Eye, key: KeyRound, flag: Flag, anchor: Anchor, wine: Wine, person: UserRound, crown: Crown, heart: Heart, feather: Feather, door: DoorOpen };
export function CampaignIcon({ name, fallback = FileText, size = 18 }: { name?: string | null; fallback?: LucideIcon; size?: number }) {
  const Icon = (name && icons[name]) || fallback;
  return <Icon size={size} aria-hidden="true" />;
}
export function appearanceStyle(color?: string): CSSProperties {
  const selected = catalog.colors[color as keyof typeof catalog.colors] || catalog.colors.sand;
  return { '--campaign-marker-fill': selected.fill } as CSSProperties;
}
export function IconPicker({ value, onChange }: { value?: string | null; onChange: (icon: string | null) => void }) {
  const [query, setQuery] = useState('');
  return <fieldset className="campaign-appearance-field"><legend>Иконка</legend>
    <label className="campaign-icon-search">Найти значок<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Крепость, лес, персонаж…" /></label>
    <div className="campaign-icon-grid"><button type="button" aria-label="Иконка по умолчанию" aria-pressed={!value} onClick={() => onChange(null)}><FileText size={20} /><span>Обычная</span></button>{Object.entries(catalog.icons).filter(([, label]) => label.toLowerCase().includes(query.toLowerCase())).map(([icon, label]) => <button type="button" key={icon} aria-label={`Иконка: ${label}`} aria-pressed={value === icon} onClick={() => onChange(icon)}><CampaignIcon name={icon} size={20} /><span>{label}</span></button>)}</div>
  </fieldset>;
}
export function ColorPicker({ value, onChange }: { value?: string; onChange: (color: string) => void }) {
  return <fieldset className="campaign-appearance-field"><legend>Цвет</legend><div className="campaign-color-grid">{Object.entries(catalog.colors).map(([color, item]) => <button type="button" key={color} aria-label={`Цвет: ${item.label}`} aria-pressed={(value || 'sand') === color} style={appearanceStyle(color)} onClick={() => onChange(color)}><i aria-hidden="true" /><span>{item.label}</span></button>)}</div></fieldset>;
}
export function AppearanceDialog({ title, icon, color, onIcon, onColor, onClose }: { title: string; icon?: string | null; color?: string; onIcon: (icon: string | null) => void; onColor?: (color: string) => void; onClose: () => void }) {
  return <Modal title={title} onClose={onClose}>{onColor && <ColorPicker value={color} onChange={onColor} />}<IconPicker value={icon} onChange={onIcon} /><footer><button className="campaign-primary" onClick={onClose}>Готово</button></footer></Modal>;
}
