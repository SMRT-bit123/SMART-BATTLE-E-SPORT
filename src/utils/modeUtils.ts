import { GameMode, Tournament } from '../types';

/**
 * Normalizes a mode ID (e.g. 'freefire_cs_headshot' -> 'cs_headshot')
 */
export function normalizeModeId(rawModeId?: string | null): string {
  if (!rawModeId) return '';
  return rawModeId
    .toLowerCase()
    .trim()
    .replace(/^(freefire|bgmi|codm|pubg)_/, '');
}

/**
 * Builds canonical Firestore document ID for a mode (e.g., 'freefire_cs_headshot')
 */
export function getCanonicalModeDocId(mode: Pick<GameMode, 'id' | 'docId' | 'gameId'>): string {
  if (mode.docId) return mode.docId;
  const gamePrefix = (mode.gameId || 'freefire').toLowerCase().trim();
  const cleanId = normalizeModeId(mode.id);
  return `${gamePrefix}_${cleanId}`;
}

/**
 * Resolves a dynamic GameMode from a live list fetched from Firestore `gameModes`.
 */
export function findDynamicMode(
  modes: GameMode[],
  modeIdOrDocId?: string | null,
  modeDocId?: string | null
): GameMode | undefined {
  if (!modes.length) return undefined;

  if (modeDocId) {
    const docLower = modeDocId.toLowerCase().trim();
    const byDoc = modes.find((m) => getCanonicalModeDocId(m).toLowerCase() === docLower || (m.docId || '').toLowerCase().trim() === docLower);
    if (byDoc) return byDoc;
  }

  if (!modeIdOrDocId) return undefined;
  const rawLower = modeIdOrDocId.toLowerCase().trim();
  const cleanId = normalizeModeId(modeIdOrDocId);
  return modes.find((m) => {
    const mDocId = (m.docId || '').toLowerCase().trim();
    const mId = (m.id || '').toLowerCase().trim();
    return (
      mDocId === rawLower ||
      getCanonicalModeDocId(m).toLowerCase() === rawLower ||
      mId === rawLower ||
      normalizeModeId(m.id) === cleanId
    );
  });
}

/**
 * Gets the human-readable display title for a game mode ID using the live dynamic modes list.
 */
export function getGameModeTitle(
  modeId?: string | null,
  dynamicModes: GameMode[] = [],
  fallbackTitle?: string | null
): string {
  if (modeId && dynamicModes.length > 0) {
    const found = findDynamicMode(dynamicModes, modeId);
    if (found?.title) return found.title;
  }
  if (fallbackTitle && fallbackTitle.trim()) return fallbackTitle.trim();
  if (!modeId) return 'Unassigned Mode';

  const cleanId = normalizeModeId(modeId);
  return cleanId
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Filters a list of GameMode documents to only currently active Home Screen modes.
 */
export function filterActiveHomeModes(modes: GameMode[]): GameMode[] {
  return modes
    .filter((m) => {
      if (m.isActive === false) return false;
      const cleanId = normalizeModeId(m.id || m.docId);
      const titleUpper = (m.title || '').trim().toUpperCase();
      if (cleanId === 'cs_squad' || titleUpper === 'CS SQUAD') return false;
      return Boolean(m.id && m.title);
    })
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}

/**
 * Determines whether a tournament match belongs to a specified game mode.
 * Works for BOTH canonical modes and newly created dynamic Admin modes.
 */
export function matchBelongsToMode(
  match: Partial<Tournament> | null | undefined,
  targetModeId?: string | null,
  targetModeTitle?: string | null,
  targetModeCategory?: string | null
): boolean {
  if (!match || !targetModeId) return false;

  const rawTarget = targetModeId.toLowerCase().trim();
  const modeId = normalizeModeId(targetModeId);
  const rawMatchModeId = (match.modeId || '').toLowerCase().trim();
  const matchModeId = normalizeModeId(match.modeId);
  const matchCat = normalizeModeId(match.category);
  const matchSection = (match.section || '').toLowerCase().trim();
  const matchMode = (match.mode || '').toLowerCase().trim();
  const matchTitle = (match.title || '').toLowerCase().trim();

  // 1. Exact ID or docId match (highest priority)
  if (rawMatchModeId && (rawMatchModeId === rawTarget || matchModeId === modeId)) {
    return true;
  }
  if (matchCat && matchCat === modeId) {
    return true;
  }

  // If the match explicitly specifies a different modeId, do not misclassify it into another mode
  if (matchModeId && matchModeId !== modeId) {
    return false;
  }

  // 2. Live mode title / category matching (supports any newly created custom mode)
  const targetTitleL = (targetModeTitle || '').toLowerCase().trim();
  const targetCatL = (targetModeCategory || '').toLowerCase().trim();

  if (targetTitleL) {
    if (
      matchMode === targetTitleL ||
      matchSection === targetTitleL ||
      matchTitle.includes(targetTitleL)
    ) {
      return true;
    }
  }

  // 3. Specific canonical Free Fire Mode rules for legacy matches missing modeId
  if (modeId === 'cs_headshot' || modeId.includes('headshot')) {
    return (
      matchSection.includes('headshot') ||
      matchMode.includes('headshot') ||
      matchTitle.includes('headshot') ||
      matchCat.includes('headshot')
    );
  }

  if (modeId === 'free_match') {
    return (
      matchSection.includes('free') ||
      matchMode.includes('free') ||
      matchTitle.includes('free') ||
      match.entryFee === 0
    );
  }

  if (modeId === 'br_solo') {
    return (
      (matchSection.includes('battle') || !matchSection || matchSection === 'general') &&
      (matchMode === 'solo' || matchTitle.includes('solo'))
    );
  }

  if (modeId === 'br_duo') {
    return (
      (matchSection.includes('battle') || !matchSection || matchSection === 'general') &&
      (matchMode === 'duo' || matchTitle.includes('duo'))
    );
  }

  if (modeId === 'br_squad') {
    return (
      (matchSection.includes('battle') || !matchSection || matchSection === 'general') &&
      (matchMode === 'squad' || matchTitle.includes('squad'))
    );
  }

  if (modeId === 'cs_solo') {
    return matchSection.includes('clash') && (matchMode === 'solo' || matchTitle.includes('solo'));
  }

  if (modeId === 'cs_duo') {
    return matchSection.includes('clash') && (matchMode === 'duo' || matchTitle.includes('duo'));
  }

  if (modeId === 'lone_wolf_solo') {
    return matchSection.includes('lone') && (matchMode === 'solo' || matchTitle.includes('solo'));
  }

  if (modeId === 'lone_wolf_duo') {
    return matchSection.includes('lone') && (matchMode === 'duo' || matchTitle.includes('duo'));
  }

  // 4. Custom dynamic mode matching by normalized slug or specific category
  const modeKeywords = modeId.replace(/[_-]/g, ' ').trim();
  if (modeKeywords.length >= 3) {
    const combined = `${matchTitle} ${matchSection} ${matchMode}`.replace(/[_-]/g, ' ');
    if (combined.includes(modeKeywords)) return true;
  }

  if (
    targetCatL &&
    !['battle royale', 'clash squad', 'lone wolf', 'arena', 'battleground', 'esports'].includes(targetCatL) &&
    matchSection === targetCatL
  ) {
    return true;
  }

  return false;
}
