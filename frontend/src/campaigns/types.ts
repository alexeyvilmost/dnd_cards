export type FileKind = 'folder' | 'page' | 'template' | 'map' | 'board' | 'asset' | 'session' | 'treasury';
export const KIND_LABEL: Record<FileKind, string> = { folder: 'Папка', page: 'Страница', template: 'Шаблон', map: 'Карта', board: 'Дашборд', asset: 'Файл', session: 'Сессия', treasury: 'Казна группы' };
export interface Campaign { id: string; name: string; description: string; revision?: number; updated_at?: string }
export interface MapPin { id: string; name: string; icon?: string | null; color?: string; text: string; x: number; y: number; target: string | null; hidden: boolean }
export interface BoardNode { id: string; kind?: 'card' | 'pin'; icon?: string | null; name: string; text: string; x: number; y: number; target: string | null; image: string | null; hidden: boolean; color: string }
export interface BoardEdge { id: string; from: string; to: string; arrow: boolean; label: string }
export interface SessionInfo { phase: 'planned' | 'live' | 'done'; date: string }
export interface SessionLink { id: string; role: 'map' | 'people' | 'places' | 'loot' | 'treasury' | 'material'; shared: boolean }
export interface SessionContent extends SessionInfo {
  markdown: string; links: SessionLink[];
  notes?: string; branches?: string; characters?: string[]; encounters?: string[]; handout_set?: string | null;
}
export interface TreasuryContent {
  coins: Record<'cp' | 'sp' | 'ep' | 'gp' | 'pp', number>;
  items: { id: string; quantity: number }[];
}
export interface FileContent extends Partial<SessionContent>, Partial<TreasuryContent> {
  pins?: MapPin[]; fog?: number[]; nodes?: BoardNode[]; edges?: BoardEdge[];
}
export interface CampaignFile {
  id: string; campaign_id: string; parent_id: string | null; kind: FileKind; name: string; icon?: string | null; hidden: boolean;
  revision: number; content: FileContent; mime?: string; width?: number; height?: number; size?: number; updated_at: string;
}
export type FileSummary = Omit<CampaignFile, 'content'> & { session?: SessionInfo };
export interface CampaignView { campaign: Campaign; files: FileSummary[]; file_id?: string }
export interface RollResult { total: number; dice: { sides: number; result: number }[]; text: string; command_id: string; created_at: string }
export interface SessionRoll extends Pick<RollResult, 'total' | 'dice' | 'created_at'> {
  id: string; shared: boolean; author: 'player' | 'gm'; formula: string;
}
