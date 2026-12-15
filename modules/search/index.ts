// Module barrel: app routes consume search through here (never ./repository
// directly — see eslint app/** layering). Mirrors the bounties barrel pattern.
export { searchThreads, searchMessages, searchUsers } from './repository';
export type { SearchThreadResult, SearchMessageResult, SearchUserResult } from './types';
