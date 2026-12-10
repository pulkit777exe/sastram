'use client';

import { createContext, use } from 'react';
import { useSearchConversation } from './use-search-conversation';

type SearchConversation = ReturnType<typeof useSearchConversation>;
type Action = 'setQuery' | 'run' | 'newSearch' | 'selectSession' | 'abort' | 'regenerate' | 'retryLast';
type SearchContextValue = {
  state: Omit<SearchConversation, Action> & { isChatActive: boolean };
  actions: Pick<SearchConversation, Action>;
};

const SearchContext = createContext<SearchContextValue | null>(null);

export function SearchProvider({
  children,
  initialQuery = '',
}: {
  children: React.ReactNode;
  initialQuery?: string;
}) {
  const { setQuery, run, newSearch, selectSession, abort, regenerate, retryLast, ...state } =
    useSearchConversation(initialQuery);
  const isChatActive = state.messages.length > 0 || state.streamingMessage !== null;

  return (
    <SearchContext.Provider
      value={{
        state: { ...state, isChatActive },
        actions: { setQuery, run, newSearch, selectSession, abort, regenerate, retryLast },
      }}
    >
      {children}
    </SearchContext.Provider>
  );
}

export function useSearch() {
  const context = use(SearchContext);
  if (!context) throw new Error('useSearch must be used within SearchProvider');
  return context;
}
