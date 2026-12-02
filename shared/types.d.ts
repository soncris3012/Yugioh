export type MatchMode = 'bot' | 'private' | 'ranked';
export type DuelPhase = 'draw' | 'standby' | 'main1' | 'battle' | 'main2' | 'end';
export type WinnerState = 0 | 1 | 'draw' | null;

export type GameAction =
  | { type: 'phase'; phase: DuelPhase }
  | { type: 'summon'; uid: number; tributes?: number[]; slot?: number; set?: boolean }
  | { type: 'set_spell'; uid: number; slot?: number }
  | { type: 'spell'; uid?: number; stzSlot?: number; target?: number }
  | { type: 'position'; slot: number }
  | { type: 'attack'; from: number; to: number | null }
  | { type: 'discard'; uid: number }
  | { type: 'surrender' };

export interface HiddenCardSlot {
  hidden: true;
  faceDown?: boolean;
}

export interface VisibleCardSlot {
  uid: number;
  id: number;
}

export type ClientMonsterZone =
  | null
  | { hidden: true; position: 'set'; attacked: boolean }
  | {
      uid: number;
      id: number;
      position: 'attack' | 'defense' | 'set';
      placedTurn: number;
      changedTurn: number;
      attacked: boolean;
    };

export type ClientSpellTrapZone =
  | null
  | { hidden: true; faceDown: true }
  | { uid: number; id: number; faceDown: boolean; setTurn: number };

export interface PlayerMeta {
  id: string | null;
  label: string;
  name: string;
  sideTag: string;
  deckName: string;
  avatarUrl?: string | null;
  elo: number;
  isBot: boolean;
}

export interface ClientPlayerView {
  meta: PlayerMeta;
  lp: number;
  handCount: number;
  hand: Array<VisibleCardSlot | HiddenCardSlot>;
  deckCount: number;
  extraCount: number;
  extra?: VisibleCardSlot[];
  field: [ClientMonsterZone, ClientMonsterZone, ClientMonsterZone, ClientMonsterZone, ClientMonsterZone];
  stz: [ClientSpellTrapZone, ClientSpellTrapZone, ClientSpellTrapZone, ClientSpellTrapZone, ClientSpellTrapZone];
  fieldSpell: VisibleCardSlot | null;
  grave: VisibleCardSlot[];
  banish: Array<VisibleCardSlot | HiddenCardSlot>;
  normalUsed: boolean;
}

export interface ClientGameState {
  viewerIndex: 0 | 1;
  turn: number;
  active: 0 | 1;
  phase: DuelPhase;
  winner: WinnerState;
  log: string[];
  players: [ClientPlayerView, ClientPlayerView];
}

export interface RoomParticipant {
  userId: string;
  username: string;
  avatarUrl?: string | null;
  elo: number;
  deckId?: string | null;
  ready: boolean;
  connected: boolean;
}

export interface RoomInfo {
  roomCode: string;
  mode: 'private' | 'ranked';
  status: 'waiting' | 'ready' | 'playing' | 'finished';
  players: RoomParticipant[];
  createdAt: number;
}

export interface ClientToServerEvents {
  create_room: (payload: { deckId?: string | null }) => void;
  join_room: (payload: { roomCode: string; deckId?: string | null }) => void;
  set_ready: (payload: { roomCode: string; ready: boolean; deckId?: string | null }) => void;
  start_match: (payload: { roomCode: string }) => void;
  find_match: (payload: { deckId?: string | null }) => void;
  cancel_match: () => void;
  game_action: (payload: { roomCode: string; action: GameAction }) => void;
  reconnect_room: (payload: { roomCode: string }) => void;
  leave_room: (payload: { roomCode: string }) => void;
}

export interface ServerToClientEvents {
  room_updated: (room: RoomInfo) => void;
  match_found: (payload: { roomCode: string; mode: 'ranked'; opponent: RoomParticipant }) => void;
  match_started: (payload: { roomCode: string; state: ClientGameState }) => void;
  state_update: (payload: { roomCode: string; state: ClientGameState; lastAction?: GameAction | null }) => void;
  turn_timer: (payload: { roomCode: string; active: 0 | 1; secondsLeft: number }) => void;
  opponent_disconnected: (payload: { roomCode: string; graceSeconds: number }) => void;
  match_error: (payload: { message: string; code?: string }) => void;
  match_ended: (payload: { roomCode: string; winner: WinnerState; eloDelta?: number }) => void;
}

export interface TransportUpdateEvent {
  state: ClientGameState;
  prevSnapshot: unknown;
  action: GameAction | null;
  source: 'init' | 'player' | 'bot' | 'remote' | 'sync';
  error?: string;
}

export interface IGameTransport {
  readonly mode: MatchMode;
  start(config: { deck: number[]; extraDeck?: number[]; deckName?: string }): Promise<ClientGameState> | ClientGameState;
  dispatch(action: GameAction): Promise<{ ok: boolean; state: ClientGameState; error?: string }> | { ok: boolean; state: ClientGameState; error?: string };
  subscribe(listener: (event: TransportUpdateEvent) => void): () => void;
  getState(): ClientGameState | null;
  destroy(): void;
}
