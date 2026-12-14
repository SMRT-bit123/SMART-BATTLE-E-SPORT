import React, { useMemo } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, Gamepad2, Star } from 'lucide-react';
import { GAMES } from '../constants';
import { GameMode, Page } from '../types';
import SafeImage from '../components/SafeImage';
import { useAppData } from '../context/AppDataContext';
import { getCanonicalModeDocId } from '../utils/modeUtils';

interface GameModesProps {
  onPageChange: (page: Page, id?: string) => void;
}

const MODE_IMAGE_MAP: Record<string, string> = {
  'br_solo': '/images/regenerated_image_1791735926796.jpg',
  'br_duo': '/images/regenerated_image_1791755547255.png',
  'br_squad': '/images/regenerated_image_1791755551692.png',
  'free_match': '/images/regenerated_image_1791756013539.png',
  'cs_headshot': '/images/regenerated_image_1791756005244.png',
  'cs_solo': '/images/regenerated_image_1791755559649.png',
  'cs_duo': '/images/regenerated_image_1791755563719.png',
  'lone_wolf_solo': '/images/regenerated_image_1791735947152.jpg',
  'lone_wolf_duo': '/images/regenerated_image_1791735950149.jpg',
};

const ORDERED_FALLBACK_IMAGES = [
  '/images/regenerated_image_1791735926796.jpg',
  '/images/regenerated_image_1791755547255.png',
  '/images/regenerated_image_1791755551692.png',
  '/images/regenerated_image_1791756013539.png',
  '/images/regenerated_image_1791756005244.png',
  '/images/regenerated_image_1791755559649.png',
  '/images/regenerated_image_1791755563719.png',
  '/images/regenerated_image_1791735950149.jpg',
];

const getModeImage = (mode: GameMode, index: number) => {
  const cleanId = (mode.id || '').replace(/^freefire_/, '');
  if (cleanId === 'free_match') return '/images/regenerated_image_1791756013539.png';
  if (cleanId === 'cs_headshot') return '/images/regenerated_image_1791756005244.png';
  
  if (!mode.image || mode.image.includes('i.ibb.co/v4v8Q5N/freefire.jpg') || mode.image.includes('1791755555487') || mode.image.includes('1791755557083')) {
    if (MODE_IMAGE_MAP[cleanId]) return MODE_IMAGE_MAP[cleanId];
    if (MODE_IMAGE_MAP[mode.id]) return MODE_IMAGE_MAP[mode.id];
  }

  if (mode.image && !mode.image.includes('i.ibb.co/v4v8Q5N/freefire.jpg')) {
    return mode.image.replace('/src/assets/images/', '/images/').replace('src/assets/images/', '/images/');
  }

  if (MODE_IMAGE_MAP[cleanId]) return MODE_IMAGE_MAP[cleanId];
  if (MODE_IMAGE_MAP[mode.id]) return MODE_IMAGE_MAP[mode.id];
  return ORDERED_FALLBACK_IMAGES[index % ORDERED_FALLBACK_IMAGES.length];
};

export default function GameModes({ onPageChange }: GameModesProps) {
  const { gameId } = useParams<{ gameId: string }>();
  const { activeGameModes, modesLoaded } = useAppData();

  const game = GAMES.find((g) => g.id === gameId);

  const modes = useMemo(() => {
    if (!gameId) return activeGameModes;
    return activeGameModes.filter((m) => (m.gameId || 'freefire') === gameId);
  }, [activeGameModes, gameId]);

  const loading = !modesLoaded && modes.length === 0;

  if (!game) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center p-5">
        <div className="text-center opacity-50">
          <Gamepad2 size={48} className="mx-auto mb-4 text-neutral-800" />
          <p className="text-neutral-500 mb-4 font-bold uppercase tracking-widest text-xs">Arena not found</p>
          <button 
            onClick={() => onPageChange(Page.HOME)}
            className="text-purple-500 font-black uppercase tracking-[0.3em] text-[10px]"
          >
            Return to Base
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white pb-32 max-w-lg mx-auto overflow-x-hidden">
      {/* Header Area */}
      <div className="relative pt-8 pb-12 px-6 overflow-hidden">
        {/* Lightweight Background Glow */}
        <div
          className="absolute top-0 left-1/2 -translate-x-1/2 w-full h-64 pointer-events-none"
          style={{ background: 'radial-gradient(circle at 50% 0%, rgba(147, 51, 234, 0.14), transparent 70%)' }}
        />
        
        <div className="relative z-10">
          <div className="flex items-center justify-between mb-8">
            <button
              onClick={() => onPageChange(Page.HOME)}
              className="w-10 h-10 rounded-xl bg-neutral-900 border border-white/5 flex items-center justify-center text-neutral-400 active:scale-90 transition-transform"
            >
              <ChevronLeft size={18} />
            </button>
            
            <div className="text-center">
              <h2 className="text-[10px] font-black uppercase tracking-[0.4em] text-purple-500 mb-1">
                {game ? `${game.title} ARENA`.toUpperCase() : 'GAMING ARENA'}
              </h2>
              <div className="flex items-center justify-center gap-1.5">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
                <span className="text-[8px] font-black uppercase tracking-widest text-emerald-500/80">Servers Optimal</span>
              </div>
            </div>

            <div className="w-10" />
          </div>

          <div className="text-center">
            <h1 className="text-3xl font-black italic uppercase tracking-tighter mb-2">
              Choose Your <span className="text-purple-500">Mode</span>
            </h1>
            <p className="text-[10px] text-neutral-500 uppercase tracking-[0.2em] font-medium leading-relaxed max-w-[200px] mx-auto">
              Select a category to view available tournaments
            </p>
          </div>
        </div>
      </div>

      <div className="px-3">
        {/* Modes Grid - 3 Columns Square Grid */}
        <div className="grid grid-cols-3 gap-2 pb-10">
          {loading ? (
            Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="aspect-square bg-neutral-900 border border-white/5 rounded-2xl animate-pulse" />
            ))
          ) : modes.length === 0 ? (
            <div className="col-span-3 py-20 text-center opacity-30">
              <Star size={40} className="mx-auto mb-4 text-neutral-700" />
              <p className="text-[10px] font-black uppercase tracking-[0.3em]">No Active Categories</p>
            </div>
          ) : (
            modes.map((mode, index) => (
              <div
                key={getCanonicalModeDocId(mode)}
                onClick={() => onPageChange(Page.TOURNAMENTS, `${game.id}?mode=${mode.id}`)}
                className="group relative aspect-square rounded-2xl overflow-hidden border border-white/5 cursor-pointer bg-neutral-900 shadow-xl active:scale-95 transition-transform duration-150"
              >
                <SafeImage 
                  src={getModeImage(mode, index)} 
                  alt={mode.title} 
                  className="absolute inset-0 w-full h-full"
                  imgClassName="transition-transform duration-300 group-hover:scale-105"
                  loading={index < 6 ? 'eager' : 'lazy'}
                  showLoader={false}
                />
                
                <div className="absolute inset-0 border-2 border-purple-500/0 group-hover:border-purple-500/40 rounded-2xl transition-colors duration-200 z-20 pointer-events-none" />
                <div className="absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t from-black via-black/60 to-transparent z-10" />
                
                <div className="absolute inset-x-0 bottom-0 p-2 z-30 text-center">
                  <h3 className="text-[10px] font-black text-white uppercase tracking-tighter leading-tight group-hover:text-purple-400 transition-colors truncate">
                    {mode.title}
                  </h3>
                  <p className="text-[6px] font-bold text-neutral-500 uppercase tracking-widest leading-none mt-0.5 truncate">
                    {mode.subtitle || 'Arena'}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

