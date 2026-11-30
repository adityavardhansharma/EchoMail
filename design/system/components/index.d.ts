import type * as React from 'react';

type IconName = string; // one of window.EchoMail.icons
type Tone = 'accent' | 'newsletter' | 'receipt' | 'alias' | 'success' | 'warning' | 'danger' | 'neutral' | 'outline';
type Keys = string[]; // e.g. ['Ctrl', 'K'] or ['G', 'then', 'I']
interface Option { value: string; label: string; icon?: IconName; avatar?: string; hint?: string }

export interface IconProps { name: IconName; size?: number; filled?: boolean; strokeWidth?: number; label?: string; className?: string }
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { variant?: 'primary' | 'secondary' | 'ghost' | 'soft' | 'danger'; size?: 'sm' | 'md' | 'lg'; icon?: IconName; iconRight?: IconName; kbd?: string | Keys; loading?: boolean; block?: boolean }
export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { icon: IconName; label: string; size?: 'xs' | 'sm' | 'md'; active?: boolean; filled?: boolean; tone?: 'star' }
export interface KbdProps { children?: React.ReactNode; keys?: Keys }
export interface BadgeProps { tone?: Tone; dot?: boolean; icon?: IconName; children?: React.ReactNode }
export interface AvatarProps { name: string; size?: number; tone?: Exclude<Tone, 'danger' | 'outline'>; icon?: IconName; online?: boolean }
export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> { label?: string; hint?: string; error?: string; icon?: IconName; kbd?: Keys; trailing?: React.ReactNode; size?: 'sm' | 'md'; variant?: 'ghost'; mono?: boolean; focused?: boolean }
export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> { label?: string; hint?: string; error?: string }
export interface SelectProps { options: Option[]; value?: string; defaultValue?: string; onChange?: (v: string) => void; label?: string; hint?: string; prefix?: string; size?: 'sm' | 'md'; variant?: 'ghost'; open?: boolean; up?: boolean; placeholder?: string; menuWidth?: number; style?: React.CSSProperties }
export interface CheckboxProps { label?: React.ReactNode; description?: string; checked?: boolean; defaultChecked?: boolean; onChange?: (v: boolean) => void }
export interface RadioGroupProps { name?: string; options: (Option & { description?: string })[]; value?: string; defaultValue?: string; onChange?: (v: string) => void }
export interface SwitchProps { label?: string; description?: string; checked?: boolean; defaultChecked?: boolean; onChange?: (v: boolean) => void; ariaLabel?: string }
export interface SegmentedControlProps { options: Option[]; value?: string; defaultValue?: string; onChange?: (v: string) => void; block?: boolean }
export interface TabsProps { items: { value: string; label: string; icon?: IconName; count?: number | string; tone?: string }[]; value?: string; defaultValue?: string; onChange?: (v: string) => void; right?: React.ReactNode }
export interface PillsProps extends TabsProps {}
export interface TitleBarProps { syncing?: boolean; searchLabel?: string; onSearch?: () => void }
export interface SidebarProps { active?: string; compact?: boolean; quotaUsed?: number; onNavigate?: (key: string) => void }
export interface AppShellProps { active?: string; sidebar?: boolean; syncing?: boolean; mode?: string; echo?: EchoLineProps; overlay?: React.ReactNode; children?: React.ReactNode }
export interface EchoLineProps { mode?: string; message?: React.ReactNode; undo?: boolean; keys?: [Keys, string][]; live?: boolean; liveLabel?: string }
export interface ShapeProps { kind: 'people' | 'newsletter' | 'record' | 'update'; read?: boolean; label?: string }
export interface NewInboxSheetProps { name: string; company?: string; address: string; domain: string; domainCount?: string; addressCount?: string; sharedProvider?: boolean; value?: 'domain' | 'address'; defaultValue?: 'domain' | 'address'; onChange?: (v: 'domain' | 'address') => void }
export interface PaneHeaderProps { title: string; subtitle?: string; icon?: IconName; border?: boolean; children?: React.ReactNode }
export interface MailRowProps { from: string; subject: React.ReactNode; snippet: React.ReactNode; time: string; unread?: boolean; count?: number; attachments?: number; starred?: boolean; badges?: { tone?: Tone; label: string; icon?: IconName }[]; layout?: 'stacked' | 'line'; selected?: boolean; focused?: boolean; showActions?: boolean; tone?: string; index?: number; onClick?: () => void }
export interface SectionHeaderProps { label: string; count: number; icon?: IconName; tone?: string; collapsed?: boolean; summary?: string; action?: string; actionIcon?: IconName }
export interface MessageCardProps { from: string; email?: string; to?: string; time: string; body?: string[] | React.ReactNode; attachments?: AttachmentChipProps[]; starred?: boolean; trackers?: number; via?: string; collapsed?: boolean; snippet?: string; children?: React.ReactNode }
export interface AttachmentChipProps { name: string; size: string; kind?: string; download?: boolean }
export interface RecipientChipProps { name?: string; email?: string; alias?: boolean; removable?: boolean }
export interface ComposerProps { title?: string; from?: string; to?: string[]; subject?: string; body?: string[]; inline?: boolean; signature?: boolean; sendMenuOpen?: boolean; savedLabel?: string }
export interface MenuItem { label?: string; icon?: IconName; avatar?: string; kbd?: Keys; hint?: string; active?: boolean; danger?: boolean; checked?: boolean; type?: 'separator' | 'label'; onSelect?: () => void }
export interface MenuProps { items: MenuItem[]; width?: number; checkable?: boolean; onSelect?: (item: MenuItem) => void }
export interface TooltipProps { label: string; kbd?: Keys }
export interface DialogProps { title: string; description?: string; icon?: IconName; iconTone?: string; children?: React.ReactNode; footer?: React.ReactNode; width?: number; inline?: boolean }
export interface ToastProps { message: React.ReactNode; icon?: IconName; action?: string; actionKbd?: Keys; onAction?: () => void; kbd?: Keys; dismissible?: boolean; countdown?: boolean }
export interface CommandPaletteProps { query?: string; groups: { label: string; items: { icon?: IconName; avatar?: string; label: string; hint?: string; kbd?: Keys; active?: boolean }[] }[]; inline?: boolean }
export interface BannerProps { tone?: 'info' | 'warning' | 'danger' | 'success' | 'alias'; title?: string; icon?: IconName; action?: React.ReactNode; children?: React.ReactNode }
export interface ProgressProps { value: number; tone?: 'warning' | 'danger'; size?: 'sm' | 'md' }
export interface QuotaMeterProps { used?: number; limit?: number; plan?: string; resetsIn?: string; label?: string }
export interface SkeletonProps { width?: number | string; height?: number; radius?: number }
export interface EmptyStateProps { title: string; text?: string; icon?: IconName; rings?: boolean; action?: React.ReactNode }
export interface CardProps { title?: string; description?: string; icon?: IconName; actions?: React.ReactNode; footer?: React.ReactNode; raised?: boolean; selectable?: boolean; selected?: boolean; flush?: boolean; children?: React.ReactNode; style?: React.CSSProperties }
export interface StatTileProps { label: string; value: string; delta?: string; trend?: 'up' | 'down'; icon?: IconName }
export interface TableColumn<R> { key: string; label: string; width?: number; align?: 'right'; num?: boolean; muted?: boolean; render?: (row: R) => React.ReactNode }
export interface TableProps<R = Record<string, unknown>> { columns: TableColumn<R>[]; rows: R[] }
export interface ScreenerCardProps { name: string; email: string; subject: string; snippet: string; count?: number; category?: 'people' | 'feed' | 'records'; focused?: boolean }
export interface CalendarCardProps { title: string; time: string; location?: string; month?: string; day?: string; weekday?: string; response?: 'yes' | 'maybe' | 'no' }
export interface FeedItemProps { sender: string; title: string; excerpt: string; time: string; readTime: string; art?: boolean }
export interface TriageBarProps { active?: 'reply' | 'done' | 'later' | 'snooze' | 'aside' }
export interface NoteCardProps { author: string; time: string; children?: React.ReactNode }
export interface DropzoneProps { title?: string; text?: string; icon?: IconName; over?: boolean; action?: React.ReactNode }
export interface StepsProps { steps: string[]; current: number }

export declare function Icon(p: IconProps): React.ReactElement;
export declare function Button(p: ButtonProps): React.ReactElement;
export declare function IconButton(p: IconButtonProps): React.ReactElement;
export declare function Kbd(p: KbdProps): React.ReactElement;
export declare function Badge(p: BadgeProps): React.ReactElement;
export declare function Avatar(p: AvatarProps): React.ReactElement;
export declare function Input(p: InputProps): React.ReactElement;
export declare function Textarea(p: TextareaProps): React.ReactElement;
export declare function Select(p: SelectProps): React.ReactElement;
export declare function Checkbox(p: CheckboxProps): React.ReactElement;
export declare function RadioGroup(p: RadioGroupProps): React.ReactElement;
export declare function Switch(p: SwitchProps): React.ReactElement;
export declare function SegmentedControl(p: SegmentedControlProps): React.ReactElement;
export declare function Tabs(p: TabsProps): React.ReactElement;
export declare function Pills(p: PillsProps): React.ReactElement;
export declare function TitleBar(p: TitleBarProps): React.ReactElement;
export declare function Sidebar(p: SidebarProps): React.ReactElement;
export declare function AppShell(p: AppShellProps): React.ReactElement;
export declare function PaneHeader(p: PaneHeaderProps): React.ReactElement;
export declare function MailRow(p: MailRowProps): React.ReactElement;
export declare function SectionHeader(p: SectionHeaderProps): React.ReactElement;
export declare function MessageCard(p: MessageCardProps): React.ReactElement;
export declare function AttachmentChip(p: AttachmentChipProps): React.ReactElement;
export declare function RecipientChip(p: RecipientChipProps): React.ReactElement;
export declare function Composer(p: ComposerProps): React.ReactElement;
export declare function Menu(p: MenuProps): React.ReactElement;
export declare function Tooltip(p: TooltipProps): React.ReactElement;
export declare function Dialog(p: DialogProps): React.ReactElement;
export declare function Toast(p: ToastProps): React.ReactElement;
export declare function CommandPalette(p: CommandPaletteProps): React.ReactElement;
export declare function Banner(p: BannerProps): React.ReactElement;
export declare function Progress(p: ProgressProps): React.ReactElement;
export declare function QuotaMeter(p: QuotaMeterProps): React.ReactElement;
export declare function Skeleton(p: SkeletonProps): React.ReactElement;
export declare function EmptyState(p: EmptyStateProps): React.ReactElement;
export declare function Card(p: CardProps): React.ReactElement;
export declare function StatTile(p: StatTileProps): React.ReactElement;
export declare function Table<R>(p: TableProps<R>): React.ReactElement;
export declare function ScreenerCard(p: ScreenerCardProps): React.ReactElement;
export declare function CalendarCard(p: CalendarCardProps): React.ReactElement;
export declare function FeedItem(p: FeedItemProps): React.ReactElement;
export declare function TriageBar(p: TriageBarProps): React.ReactElement;
export declare function NoteCard(p: NoteCardProps): React.ReactElement;
export declare function Dropzone(p: DropzoneProps): React.ReactElement;
export declare function Steps(p: StepsProps): React.ReactElement;
export declare function EchoLine(p: EchoLineProps): React.ReactElement;
export declare function Shape(p: ShapeProps): React.ReactElement;
export declare function NewInboxSheet(p: NewInboxSheetProps): React.ReactElement;

declare global {
  interface Window {
    EchoMail: {
      Icon: typeof Icon; Button: typeof Button; IconButton: typeof IconButton; Kbd: typeof Kbd; Badge: typeof Badge; Avatar: typeof Avatar;
      Input: typeof Input; Textarea: typeof Textarea; Select: typeof Select; Checkbox: typeof Checkbox; RadioGroup: typeof RadioGroup; Switch: typeof Switch;
      SegmentedControl: typeof SegmentedControl; Tabs: typeof Tabs; Pills: typeof Pills; TitleBar: typeof TitleBar; Sidebar: typeof Sidebar; AppShell: typeof AppShell; PaneHeader: typeof PaneHeader;
      MailRow: typeof MailRow; SectionHeader: typeof SectionHeader; MessageCard: typeof MessageCard; AttachmentChip: typeof AttachmentChip; RecipientChip: typeof RecipientChip; Composer: typeof Composer;
      Menu: typeof Menu; Tooltip: typeof Tooltip; Dialog: typeof Dialog; Toast: typeof Toast; CommandPalette: typeof CommandPalette; Banner: typeof Banner; Progress: typeof Progress; QuotaMeter: typeof QuotaMeter;
      Skeleton: typeof Skeleton; EmptyState: typeof EmptyState; Card: typeof Card; StatTile: typeof StatTile; Table: typeof Table; ScreenerCard: typeof ScreenerCard; CalendarCard: typeof CalendarCard;
      FeedItem: typeof FeedItem; TriageBar: typeof TriageBar; NoteCard: typeof NoteCard; Dropzone: typeof Dropzone; Steps: typeof Steps;
      EchoLine: typeof EchoLine; Shape: typeof Shape; NewInboxSheet: typeof NewInboxSheet;
      icons: string[]; sample: { mail: MailRowProps[] }; screens: Record<string, () => React.ReactElement>;
    };
  }
}
