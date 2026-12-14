export const SEARCH_CACHE_OWNER_EMAIL = 'system@sastram.internal';
export const SEARCH_HISTORY_LIMITS = { message: 2000, total: 10_000 } as const;

export type SearchMode = 'quick' | 'pro' | 'deep' | 'standard' | 'instant' | 'table' | 'advanced';

export interface SearchConfig {
  exaMode: 'agentic' | 'instant' | 'websets';
  tavilyMode: 'search' | 'extract' | 'crawl' | 'research';
  sourceFilter: 'all' | 'technical' | 'reddit-hn' | 'docs';
  /** User-facing mode. Legacy values (standard/instant/table/advanced) remain accepted for compat. */
  searchMode: SearchMode;
}

export interface QueryClassification {
  type: 'factual' | 'opinion' | 'technical' | 'comparison';
  primaryDomain: string;
  suggestedSources: string[];
  searchTerms: string[];
  isControversial: boolean;
}

export type SourceProvider =
  | 'sastram'
  | 'exa'
  | 'tavily'
  | 'hn'
  | 'stackexchange'
  | 'github'
  | 'arxiv'
  | 'wikipedia'
  | 'wikidata'
  | (string & {});

export interface Source {
  id: string;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  text: string;
  publishedDate?: string;
  tier: 1 | 2 | 3 | 4;
  confidence: number;
  isOutdated: boolean;
  provider: SourceProvider;
  /** Human-readable source label for UI badges (e.g. Sastram, Hacker News). */
  sourceLabel?: string;
  /** Human-readable tier label for UI (e.g. Sastram, Web, Community, Academic, Reference). */
  tierLabel?: string;
  /** Whether the source's full text was actually retrieved (vs. only a search-API snippet). Synthesis must only cite sources with contentFetched=true. */
  contentFetched: boolean;
}

/** Per-phase timing + provider metadata captured at write time (harness §10). */
export interface PhaseTimings {
  classifyMs?: number;
  searchMs?: number;
  crossrefMs?: number;
  synthesizeMs?: number;
  provider?: string;
  tokenCostUsd?: number;
}

export interface ConflictInfo {
  detected: boolean;
  description: string;
  sideA: string;
  sideB: string;
}

export type QueryType = 'factual' | 'opinion' | 'technical' | 'comparison';

export interface Citation {
  marker: number;
  sourceId: string;
}

export interface ResearchPlanStep {
  id: string;
  title: string;
  description?: string;
  status?: 'pending' | 'done' | 'skipped';
}

export interface ResearchPlan {
  steps: ResearchPlanStep[];
  summary?: string;
}

export interface ResearchEvidence {
  id: string;
  sourceId: string;
  claim: string;
  excerpt?: string;
  confidence?: number;
}

export interface ResearchGaps {
  gaps: string[];
  suggestions?: string[];
}

export interface SynthesisResult {
  /** Citable prose with inline [n] markers. Single source of truth. */
  text: string;
  confidence?: number;
  queryType: QueryType;
  sourceCount: number;
  conflictData: ConflictInfo;
  processingTimeMs: number;
  cachedAt?: string;
  citations?: Citation[];
  plan?: ResearchPlan;
  evidence?: ResearchEvidence[];
  gaps?: ResearchGaps;
}

export interface AISearchResponse {
  synthesis: SynthesisResult;
  sources: Source[];
  phase: 'classify' | 'search' | 'crossref' | 'synthesize' | 'done';
  error?: string;
  timings?: PhaseTimings;
}

export interface RawSearchResults {
  exaSources: Source[];
  tavilySources: Source[];
  tavilyAnswer?: string;
}

export interface CrossRefResult {
  rankedSources: Source[];
  conflictData: ConflictInfo;
}
