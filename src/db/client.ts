import type { Repositories } from '../types.ts';
import { createClaimsRepository } from './claims.ts';
import { createEphemeralRepository } from './ephemeral.ts';
import { createGiftsRepository } from './gifts.ts';
import { createSessionsRepository } from './sessions.ts';
import { createSettingsRepository } from './settings.ts';

export { createClaimsRepository } from './claims.ts';
export { createEphemeralRepository } from './ephemeral.ts';
export { createGiftsRepository } from './gifts.ts';
export { createSessionsRepository } from './sessions.ts';
export { createSettingsRepository } from './settings.ts';

export function createRepositories(db: D1Database): Repositories {
  return {
    settings: createSettingsRepository(db),
    sessions: createSessionsRepository(db),
    gifts: createGiftsRepository(db),
    claims: createClaimsRepository(db),
    ephemeral: createEphemeralRepository(db),
  };
}
