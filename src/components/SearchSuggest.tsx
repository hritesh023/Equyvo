import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, TrendingUp, Clock, Sparkles, Brain, ArrowRight, X, Users, Wand2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import { useAISearch, SearchSuggestion } from '@/lib/ai-search';
import { profilePreviewFrom } from '@/lib/identity';
import api from '@/lib/api';

interface SearchSuggestProps {
  onSearch?: (query: string) => void;
  onClose?: () => void;
  placeholder?: string;
  className?: string;
  showTrending?: boolean;
  maxSuggestions?: number;
  autoFocus?: boolean;
  hideKeyboardShortcuts?: boolean;
}

type SearchPerson = { id: string; username?: string; name?: string; avatar?: string; bio?: string; verified?: boolean; handle?: string };

const normalizeSearchValue = (value: unknown): string => {
  let raw = String(value ?? '').trim();
  try { raw = decodeURIComponent(raw); } catch { /* keep raw */ }
  return raw.replace(/^@+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
};

/**
 * Pick the person a typed query clearly refers to. Exact matches win; a
 * prefix match (e.g. "rish" → "rishi") is accepted so partial names still open
 * the right profile. Arbitrary substring matches are ignored to avoid
 * hijacking content searches. Never returns the signed-in user as a fallback —
 * the server only returns real matching accounts.
 */
const pickPersonMatch = (query: string, people: SearchPerson[]): SearchPerson | null => {
  const q = normalizeSearchValue(query);
  if (q.length < 2 || !Array.isArray(people) || people.length === 0) return null;
  let best: { person: SearchPerson; rank: number } | null = null;
  for (const person of people) {
    if (!person?.id) continue;
    const identities = [person.username, person.name, person.handle]
      .map(normalizeSearchValue)
      .filter(Boolean);
    if (identities.length === 0) continue;
    const exact = identities.some((v) => v === q);
    const prefix = identities.some((v) => v.startsWith(q));
    const rank = exact ? 2 : prefix ? 1 : 0;
    if (rank === 0) continue;
    if (!best || rank > best.rank) best = { person, rank };
  }
  return best?.person || null;
};

const SearchSuggest: React.FC<SearchSuggestProps> = ({
  onSearch,
  onClose,
  placeholder = "Search for content, users, tags...",
  className,
  showTrending = true,
  maxSuggestions = 8,
  autoFocus = false,
  hideKeyboardShortcuts = true
}) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [people, setPeople] = useState<Array<{ id: string; username?: string; name?: string; avatar?: string; bio?: string; verified?: boolean }>>([]);
  const [userAvatarByName, setUserAvatarByName] = useState<Record<string, string>>({});
  // visualViewport.height shrinks when the on-screen keyboard opens (the app
  // uses interactive-widget=overlays-content), so the history list is sized to
  // the space that is actually visible and stays scrollable above the keyboard.
  const [visibleHeight, setVisibleHeight] = useState(() => typeof window === 'undefined' ? 0 : window.innerHeight);
  
  const inputRef = useRef<HTMLInputElement>(null);

  // Windows desktop shortcut (Ctrl+K) asks the search box to take focus.
  useEffect(() => {
    const focusSearch = () => {
      const el = inputRef.current;
      if (!el) return;
      setIsOpen(true);
      el.focus();
      el.select();
    };
    window.addEventListener('equyvo:focus-search', focusSearch);
    return () => window.removeEventListener('equyvo:focus-search', focusSearch);
  }, []);

  const longPressTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const lastTouchAtRef = useRef(0);

  const { suggestions, isLoading, generateSuggestions, saveSearch, deleteSearch } = useAISearch();

  const confirmDeleteSearch = useCallback((suggestion: SearchSuggestion) => {
    const ok = window.confirm(`Delete "${suggestion.label}" from recent searches?`);
    if (ok) {
      deleteSearch(suggestion.label);
      if (!query.trim()) {
        void generateSuggestions('');
      } else {
        void generateSuggestions(query);
      }
    }
  }, [deleteSearch, generateSuggestions, query]);

  const startLongPress = useCallback((suggestion: SearchSuggestion) => {
    lastTouchAtRef.current = Date.now();
    longPressedRef.current = false;
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = window.setTimeout(() => {
      longPressedRef.current = true;
      confirmDeleteSearch(suggestion);
    }, 500);
  }, [confirmDeleteSearch]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  // Keep a name->avatar cache populated from real Equyvo account matches so any
  // suggestion row (AI/content/recent) that is actually a profile renders the
  // profile icon instead of the generic Brain/Sparkles icon.
  useEffect(() => {
    setUserAvatarByName((prev) => {
      const next = { ...prev };
      for (const p of people) {
        const keys = [p.username, p.name].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
        for (const k of keys) if (p.avatar) next[k] = p.avatar;
      }
      return next;
    });
  }, [people]);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Enhanced SEO-friendly search tracking
  const trackSearchEvent = useCallback((searchQuery: string, action: string) => {
    // Google Analytics-like tracking
    if (typeof window !== 'undefined' && 'gtag' in window) {
      (window as any).gtag('event', 'search', {
        search_term: searchQuery,
        action: action,
        category: 'search_engagement'
      });
    }
    
    // Custom analytics
    const searchEvent = {
      query: searchQuery,
      action,
      timestamp: Date.now(),
      userAgent: navigator.userAgent,
      sessionId: sessionStorage.getItem('search_session') || 'unknown'
    };
    
    // Store for analytics (in real app, send to analytics service)
    const events = JSON.parse(localStorage.getItem('search_events') || '[]');
    events.push(searchEvent);
    localStorage.setItem('search_events', JSON.stringify(events.slice(-100))); // Keep last 100 events
  }, []);

  // Generate suggestions with debouncing (content) + real people matches
  useEffect(() => {
    let cancelled = false;
    const timeoutId = setTimeout(() => {
      const q = query.trim();
      if (q) {
        generateSuggestions(q);
        trackSearchEvent(q, 'suggestion_request');
        // Real people matches from the server (bounded, best-effort).
        api.search(q, 5).then(({ data, error }) => {
          if (cancelled || error || !data) return;
          const users = ((data as unknown as { users?: Array<{ id: string; username?: string; name?: string; avatar?: string; bio?: string; verified?: boolean }> }).users) || [];
          setPeople(users.slice(0, 3));
        }).catch(() => {
          if (!cancelled) setPeople([]);
        });
      } else {
        setPeople([]);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [query, generateSuggestions, trackSearchEvent]);

  // Keep the suggestion surface sized to the visual viewport. When the mobile
  // keyboard opens, visualViewport shrinks and the list shrinks with it —
  // older history remains reachable by scrolling instead of being buried
  // underneath the keyboard.
  useEffect(() => {
    const update = () => {
      const vv = (window as any).visualViewport;
      setVisibleHeight(Math.max(240, Math.round(vv?.height || window.innerHeight)));
    };
    update();
    const vv = (window as any).visualViewport;
    if (vv?.addEventListener) {
      vv.addEventListener('resize', update);
      vv.addEventListener('scroll', update);
    }
    window.addEventListener('resize', update);
    return () => {
      if (vv?.removeEventListener) {
        vv.removeEventListener('resize', update);
        vv.removeEventListener('scroll', update);
      }
      window.removeEventListener('resize', update);
    };
  }, []);

  // Google/YouTube style: tapping anywhere outside the field first dismisses
  // the keyboard (blur) while the scrollable history stays on screen. A second
  // tap outside closes the list.
  useEffect(() => {
    const handleOutside = (event: Event) => {
      const target = event.target as Node;
      if (dropdownRef.current?.contains(target)) return;
      if (document.activeElement === inputRef.current) {
        inputRef.current?.blur();
      } else {
        setIsOpen(false);
        setSelectedIndex(-1);
      }
    };
    // pointerdown covers mouse, pen and touch — registering touchstart too
    // would double-fire and close the list on the very first tap.
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, []);

  // Group suggestions by type for better organization
  const groupedSuggestions = suggestions.reduce((groups, suggestion) => {
    if (!groups[suggestion.type]) {
      groups[suggestion.type] = [];
    }
    groups[suggestion.type].push(suggestion);
    return groups;
  }, {} as Record<string, SearchSuggestion[]>);

  // Flat, render-order list for keyboard navigation (guesses first, then
  // AI/content, recent, trending) — arrows/Enter stay aligned with the rows
  // the user actually sees. Declared BEFORE the handlers below: a hook
  // dependency array reads the binding at call time, so a later declaration
  // would be a temporal-dead-zone crash on first render.
  const renderableSuggestions = useMemo(() => {
    const guess = (groupedSuggestions['guess'] || []).slice(0, maxSuggestions);
    const ai = (groupedSuggestions['ai-generated'] || []).slice(0, maxSuggestions);
    const recent = groupedSuggestions['recent'] || [];
    const trending = showTrending ? (groupedSuggestions['trending'] || []).slice(0, 3) : [];
    const out = [...guess, ...ai, ...recent, ...trending];
    return Array.isArray(out) ? out : [];
  }, [suggestions, maxSuggestions, showTrending]);

  const navIndexOf = useCallback(
    (id: string) => renderableSuggestions.findIndex((s) => s.id === id),
    [renderableSuggestions],
  );

  // Keyboard navigation. Enter MUST work even when the suggestion service
  // returns nothing — otherwise typing a query with no matches silently does
  // nothing, which is exactly the bug Google/YouTube-style search cannot have.
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const picked = selectedIndex >= 0 ? renderableSuggestions[selectedIndex] : null;
      if (picked) handleSuggestionClick(picked);
      else void handleSearch();
      return;
    }
    if (e.key === 'Escape') {
      setIsOpen(false);
      setSelectedIndex(-1);
      inputRef.current?.blur();
      return;
    }
    if (!isOpen || renderableSuggestions.length === 0) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setSelectedIndex(prev => (prev + 1) % renderableSuggestions.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setSelectedIndex(prev => prev <= 0 ? renderableSuggestions.length - 1 : prev - 1);
        break;
      case 'Tab':
        // Autocomplete affordance: Tab accepts the top guess inline without
        // navigating, so the user keeps typing from the completed text.
        e.preventDefault();
        setSelectedIndex(-1);
        setQuery(renderableSuggestions[0].label);
        inputRef.current?.focus();
        break;
    }
  // handleSearch / handleSuggestionClick are declared below; referencing them
  // in this dependency array would be a temporal-dead-zone crash on first render.
  }, [isOpen, renderableSuggestions, selectedIndex]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    // Only update state if value actually changed to prevent unnecessary re-renders
    if (value !== query) {
      setQuery(value);
      // Keep the suggestion surface open so recent searches stay visible.
      if (value.trim() || value === '' || value.length > query.length) {
        setIsOpen(true);
        if (value === '') {
          void generateSuggestions('');
        }
      } else {
        setIsOpen(false);
      }
      setSelectedIndex(-1);
    }
  };

  const handleInputFocus = () => {
    // Open the (full-page-style) suggestion surface on focus and ensure the
    // recent-search history is loaded even when the input is empty, mirroring
    // Google/YouTube's recent-search suggestions.
    setIsOpen(true);
    if (!query.trim()) {
      void generateSuggestions(''); // Loads recent searches + defaults
    }
  };

  const handleInputBlur = () => {
    // Dismissing the keyboard must NOT destroy the history list. Google and
    // YouTube keep the recent searches visible and scrollable after blur.
    // The list closes on an outside tap or when a suggestion is chosen.
  };

  // Resolve a typed query to a real account. Uses already-loaded people first,
  // then asks the server (covers fast Enter presses before the debounce fired).
  const resolvePersonMatch = useCallback(async (searchQuery: string): Promise<SearchPerson | null> => {
    const local = pickPersonMatch(searchQuery, people as SearchPerson[]);
    if (local) return local;
    try {
      const { data, error } = await api.search(searchQuery, 8);
      if (error || !data) return null;
      const users = ((data as unknown as { users?: SearchPerson[] }).users || []);
      return pickPersonMatch(searchQuery, users);
    } catch {
      return null;
    }
  }, [people]);

  const handleSearch = useCallback(async () => {
    const searchQuery = query.trim();
    if (!searchQuery) return;
    setIsSearching(true);
    // Dismiss the on-screen keyboard as soon as the search is executed.
    inputRef.current?.blur();
    trackSearchEvent(searchQuery, 'search_executed');
    // Record the search IMMEDIATELY, with the real moment it was submitted.
    // Waiting on the person-lookup network call delayed history and let fast
    // successive searches overwrite each other.
    saveSearch(searchQuery);

    // Resolve a person match best-effort so profile searches can show the
    // account avatar. Keep the original timestamp when enriching the row.
    const personMatch = await resolvePersonMatch(searchQuery);
    if (personMatch?.id) {
      saveSearch(searchQuery, undefined, {
        userId: personMatch.id,
        avatar: personMatch.avatar,
        username: personMatch.username || personMatch.name,
      }, { preserveTimestamp: true });
      setIsSearching(false);
      setIsOpen(false);
      setSelectedIndex(-1);
      onClose?.();
      navigate(`/profile/${encodeURIComponent(personMatch.id)}`, {
        state: { profilePreview: profilePreviewFrom(personMatch) },
      });
      return;
    }

    if (onSearch) {
      onSearch(searchQuery);
    } else {
      // Use React Router's navigate for reliable SPA navigation
      navigate(`/app/search?q=${encodeURIComponent(searchQuery)}`);
    }

    setTimeout(() => {
      setIsSearching(false);
      setIsOpen(false);
    }, 300);
  }, [query, onSearch, onClose, trackSearchEvent, saveSearch, navigate, resolvePersonMatch]);

  const handleSuggestionClick = useCallback((suggestion: SearchSuggestion) => {
    setQuery(suggestion.label);
    setIsOpen(false);
    setSelectedIndex(-1);
    // Hiding the keyboard on selection matches the native search experience.
    inputRef.current?.blur();
    trackSearchEvent(suggestion.label, 'suggestion_clicked');
    // A recent search already has its real timestamp. Re-saving it would forge
    // a new "just now" time and destroy the actual history time.
    saveSearch(
      suggestion.label,
      undefined,
      suggestion.metadata ? { userId: suggestion.metadata.userId, avatar: suggestion.metadata.avatar, username: suggestion.metadata.username } : undefined,
      { preserveTimestamp: suggestion.type === 'recent' },
    );
    
    if (onSearch) {
      onSearch(suggestion.label);
    } else {
      // Use React Router's navigate for reliable SPA navigation
      navigate(`/app/search?q=${encodeURIComponent(suggestion.label)}&category=${encodeURIComponent(suggestion.category)}`);
    }
  }, [onSearch, trackSearchEvent, saveSearch, navigate]);

  const getSuggestionAvatar = (suggestion: SearchSuggestion): string | undefined => {
    if (suggestion.metadata?.avatar) return suggestion.metadata.avatar;
    const key = String(suggestion.label || '').trim().toLowerCase().replace(/^@+/, '');
    if (userAvatarByName[key]) return userAvatarByName[key];
    // People matches from the server (typed query)
    const person = people.find((p) =>
      [p.username, p.name].map((v) => String(v || '').trim().toLowerCase()).includes(key),
    );
    if (person?.avatar) return person.avatar;
    return undefined;
  };

  const getSuggestionIcon = (type: SearchSuggestion['type']) => {
    switch (type) {
      case 'guess': return <Wand2 className="h-4 w-4 text-amber-500" />;
      case 'ai-generated': return <Brain className="h-4 w-4 text-blue-500" />;
      case 'recent': return <Clock className="h-4 w-4 text-green-500" />;
      case 'trending': return <TrendingUp className="h-4 w-4 text-red-500" />;
      case 'personal': return <Sparkles className="h-4 w-4 text-purple-500" />;
      default: return <Sparkles className="h-4 w-4 text-primary" />;
    }
  };

  const getCategoryColor = (category: string) => {
    const colors: Record<string, string> = {
      'Photography': 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
      'Video': 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
      'Music': 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200',
      'Food': 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200',
      'Fitness': 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
      'Travel': 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900 dark:text-cyan-200',
      'Technology': 'bg-slate-100 text-slate-800 dark:bg-slate-900 dark:text-slate-200',
      'Fashion': 'bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200',
      'Art': 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200',
      'Gaming': 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200',
      'Trending': 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
      'Recent': 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
      'Education': 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200',
      'Lifestyle': 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200',
      'Reviews': 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200',
      'Entertainment': 'bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200'
    };
    return colors[category] || 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200';
  }

  /** Typed part dimmed, guessed completion emphasised. */
  const renderGuessLabel = (label: string, typed: string) => {
    const q = typed.trim();
    if (!q) return <span>{label}</span>;
    const lower = label.toLowerCase();
    if (lower.startsWith(q.toLowerCase())) {
      return (
        <>
          <span className="text-muted-foreground">{label.slice(0, typed.length)}</span>
          <span className="font-semibold text-foreground">{label.slice(typed.length)}</span>
        </>
      );
    }
    return <span className="font-medium">{label}</span>;
  };

  return (
    <div ref={dropdownRef} className={cn("relative w-full max-w-2xl", className)}>
      {/* Search Input */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none z-10" />
        
        {isSearching && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            <div className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full"></div>
          </div>
        )}
        
        {query && !isSearching && (
          <Button
            variant="ghost"
            size="sm"
            className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 p-0 hover:bg-muted"
            onClick={() => {
              setQuery('');
              setIsOpen(false);
              inputRef.current?.focus();
            }}
          >
            <X className="h-3 w-3" />
          </Button>
        )}
        
        <Input
          ref={inputRef}
          type="text"
          placeholder={placeholder}
          className="pl-10 pr-12 w-full bg-background/60 backdrop-blur-md border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20 transition-all duration-300 shadow-sm hover:shadow-md hover:bg-background/80"
          value={query}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onBlur={handleInputBlur}
          onKeyDown={handleKeyDown}
          disabled={isSearching}
          autoComplete={undefined}
          spellCheck={undefined}
          autoCorrect={undefined}
          autoFocus={autoFocus}
          // SEO attributes
          role="combobox"
          aria-expanded={isOpen}
          aria-autocomplete="list"
          aria-label="Search input"
        />
      </div>

      {/* Suggestions Dropdown — sized to the VISUAL viewport so the full,
          scrollable history stays above the mobile keyboard. */}
      {isOpen && (
        <div
          // Desktop/tablet: absolutely positioned under the field so the
          // header and page content NEVER get pushed down when the search bar
          // is clicked. Mobile keeps the inline flow (sized to the keyboard).
          className="mt-2 bg-background/95 backdrop-blur-lg border border-border/50 rounded-lg shadow-2xl overflow-hidden md:absolute md:left-0 md:right-0 md:top-full md:z-[70] md:mt-1"
          style={{ maxHeight: Math.max(240, visibleHeight - 140) }}
        >
          <div
            className="overflow-y-auto overscroll-contain"
            style={{ maxHeight: Math.max(240, visibleHeight - 140), WebkitOverflowScrolling: 'touch' }}
          >
            {isLoading ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <div className="animate-spin h-4 w-4 border-2 border-primary border-t-transparent rounded-full mx-auto mb-3"></div>
                <Brain className="h-5 w-5 mx-auto mb-2 text-primary" />
                <p>AI is thinking...</p>
              </div>
            ) : suggestions.length === 0 && people.length === 0 && query ? (
              <div className="py-8 text-center text-sm text-muted-foreground">
                <Search className="h-5 w-5 mx-auto mb-2 text-muted-foreground" />
                <p>No suggestions found for "{query}"</p>
                <p className="text-xs mt-1">Press Enter to search — we will show an honest "No results found" if nothing exists.</p>
              </div>
            ) : (
              <>
                {/* People — real matching Equyvo accounts */}
                {people.length > 0 && (
                  <div className="p-2">
                    <div className="px-3 py-2 text-xs font-medium text-muted-foreground flex items-center gap-2">
                      <Users className="h-3 w-3 text-primary" />
                      People
                    </div>
                    {people.map((p) => (
                      <button
                        key={`person-${p.id}`}
                        onClick={() => {
                          setIsOpen(false);
                          saveSearch(query.trim(), undefined, { userId: p.id, avatar: p.avatar, username: p.username || p.name });
                          onClose?.();
                          // Defer navigation slightly so the dialog closes cleanly
                          // on mobile before the route change (prevents a blank
                          // flash / redirect to home). The profile preview hands
                          // the real name/avatar to the profile header so the
                          // very first frame is real information, never an id.
                          setTimeout(
                            () => navigate(
                              `/profile/${encodeURIComponent(p.id)}`,
                              { state: { profilePreview: profilePreviewFrom(p) } },
                            ),
                            50,
                          );
                        }}
                        className="w-full flex items-center gap-3 p-2.5 text-left hover:bg-accent/60 transition-all duration-200 rounded-md group"
                        role="option"
                        aria-selected={false}
                      >
                        <Avatar className="h-8 w-8 shrink-0">
                          <AvatarImage src={p.avatar || undefined} alt={p.username || p.name || 'User'} />
                          <AvatarFallback className="text-xs">{(p.username || p.name || 'U').charAt(0).toUpperCase()}</AvatarFallback>
                        </Avatar>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm group-hover:text-primary truncate">
                            {p.username || p.name || 'User'}
                            {p.verified && <span className="ml-1 text-primary"></span>}
                          </div>
                          {p.bio && (
                            <div className="text-xs text-muted-foreground truncate">{p.bio}</div>
                          )}
                        </div>
                        <ArrowRight className="h-3 w-3 text-muted-foreground group-hover:text-primary shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
                {/* PREDICTIVE GUESSES — completes / corrects what you're typing
                    using only real Equyvo content. Tab accepts the top guess. */}
                {groupedSuggestions['guess'] && groupedSuggestions['guess'].length > 0 && (
                  <div className="p-2 border-b border-border/30">
                    <div className="px-3 py-2 text-xs font-medium text-muted-foreground flex items-center gap-2">
                      <Wand2 className="h-3 w-3 text-amber-500" />
                      {query.trim().length >= 4 && !groupedSuggestions['ai-generated']?.length
                        ? 'Did you mean'
                        : 'Finish your search'}
                    </div>
                    {groupedSuggestions['guess'].map((suggestion) => (
                      <button
                        key={suggestion.id}
                        onClick={() => handleSuggestionClick(suggestion)}
                        className={cn(
                          "w-full flex items-center justify-between p-3 text-left hover:bg-accent/60 transition-all duration-200 rounded-md",
                          navIndexOf(suggestion.id) >= 0 && selectedIndex === navIndexOf(suggestion.id) && "bg-accent/80"
                        )}
                        role="option"
                        aria-selected={selectedIndex === navIndexOf(suggestion.id)}
                        title="Press Tab to accept, Enter to search"
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          {getSuggestionAvatar(suggestion) ? (
                            <Avatar className="h-7 w-7 shrink-0">
                              <AvatarImage src={getSuggestionAvatar(suggestion)} alt={suggestion.label} />
                              <AvatarFallback className="text-xs">{suggestion.label.charAt(0).toUpperCase()}</AvatarFallback>
                            </Avatar>
                          ) : getSuggestionIcon(suggestion.type)}
                          <div className="flex-1 min-w-0">
                            <div className="text-sm group-hover:text-primary transition-colors duration-200 truncate">
                              {renderGuessLabel(suggestion.label, query)}
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5 group-hover:text-foreground/80 transition-colors duration-200 truncate">
                              {suggestion.description || 'Finish your search'}
                            </div>
                          </div>
                        </div>
                        <ArrowRight className="h-3 w-3 text-muted-foreground group-hover:text-primary shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
                {/* AI-Generated Suggestions */}
                {groupedSuggestions['ai-generated'] && groupedSuggestions['ai-generated'].length > 0 && (
                  <div className="p-2">
                    <div className="px-3 py-2 text-xs font-medium text-muted-foreground flex items-center gap-2">
                      <Brain className="h-3 w-3 text-blue-500" />
                      AI Suggestions
                    </div>
                    {groupedSuggestions['ai-generated'].slice(0, maxSuggestions).map((suggestion, index) => (
                      <button
                        key={suggestion.id}
                        onClick={() => handleSuggestionClick(suggestion)}
                        className={cn(
                          "w-full flex items-center justify-between p-3 text-left hover:bg-accent/60 transition-all duration-200 rounded-md group transform hover:scale-[1.02]",
                          selectedIndex === navIndexOf(suggestion.id) && "bg-accent/80"
                        )}
                        role="option"
                        aria-selected={selectedIndex === navIndexOf(suggestion.id)}
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          {getSuggestionAvatar(suggestion) ? (
                            <Avatar className="h-7 w-7 shrink-0">
                              <AvatarImage src={getSuggestionAvatar(suggestion)} alt={suggestion.label} />
                              <AvatarFallback className="text-xs">{suggestion.label.charAt(0).toUpperCase()}</AvatarFallback>
                            </Avatar>
                          ) : getSuggestionIcon(suggestion.type)}
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-sm group-hover:text-primary transition-colors duration-200 truncate">
                              {suggestion.label}
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5 group-hover:text-foreground/80 transition-colors duration-200 truncate">
                              {suggestion.description}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 ml-2">
                          <Badge className={cn("text-xs shrink-0", getCategoryColor(suggestion.category))}>
                            {suggestion.category}
                          </Badge>
                          <ArrowRight className="h-3 w-3 text-muted-foreground group-hover:text-primary transition-colors duration-200" />
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Recent Searches */}
                {groupedSuggestions['recent'] && groupedSuggestions['recent'].length > 0 && (
                  <div className="p-2 border-t border-border/30">
                    <div className="px-3 py-2 text-xs font-medium text-muted-foreground flex items-center gap-2">
                      <Clock className="h-3 w-3 text-green-500" />
                      Recent Searches
                    </div>
                    {groupedSuggestions['recent'].map((suggestion, index) => (
                      <button
                        key={suggestion.id}
                        data-equyvo-context-menu="true"
                        title="Right-click to delete from recent searches"
                        onClick={(e) => {
                          if (longPressedRef.current) {
                            e.preventDefault();
                            longPressedRef.current = false;
                            return;
                          }
                          handleSuggestionClick(suggestion);
                        }}
                        onTouchStart={() => startLongPress(suggestion)}
                        onTouchEnd={cancelLongPress}
                        onTouchMove={cancelLongPress}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          // Touch long-press already has its own timer + prompt;
                          // swallow the synthetic contextmenu so it never shows
                          // a second delete dialog on mobile/tablets.
                          if (Date.now() - lastTouchAtRef.current < 1000) return;
                          cancelLongPress();
                          confirmDeleteSearch(suggestion);
                        }}
                        className={cn(
                          "w-full flex items-center justify-between p-3 text-left hover:bg-accent/60 transition-all duration-200 rounded-md group transform hover:scale-[1.02]",
                          selectedIndex === navIndexOf(suggestion.id) && "bg-accent/80"
                        )}
                        role="option"
                        aria-selected={selectedIndex === navIndexOf(suggestion.id)}
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          {getSuggestionAvatar(suggestion) ? (
                            <Avatar className="h-7 w-7 shrink-0">
                              <AvatarImage src={getSuggestionAvatar(suggestion)} alt={suggestion.label} />
                              <AvatarFallback className="text-xs">{suggestion.label.charAt(0).toUpperCase()}</AvatarFallback>
                            </Avatar>
                          ) : getSuggestionIcon(suggestion.type)}
                          <div className="flex-1 min-w-0">
                            <div className="text-sm group-hover:text-primary transition-colors duration-200 truncate">
                              {suggestion.label}
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5 group-hover:text-foreground/80 transition-colors duration-200 truncate">
                              {suggestion.description}
                            </div>
                          </div>
                        </div>
                        <ArrowRight className="h-3 w-3 text-muted-foreground group-hover:text-primary transition-colors duration-200" />
                      </button>
                    ))}
                  </div>
                )}

                {/* Trending Suggestions */}
                {showTrending && groupedSuggestions['trending'] && groupedSuggestions['trending'].length > 0 && (
                  <div className="p-2 border-t border-border/30">
                    <div className="px-3 py-2 text-xs font-medium text-muted-foreground flex items-center gap-2">
                      <TrendingUp className="h-3 w-3 text-red-500" />
                      Trending Now
                    </div>
                    {groupedSuggestions['trending'].slice(0, 3).map((suggestion, index) => (
                      <button
                        key={suggestion.id}
                        onClick={(e) => {
                          if (longPressedRef.current) {
                            e.preventDefault();
                            longPressedRef.current = false;
                            return;
                          }
                          handleSuggestionClick(suggestion);
                        }}
                        onTouchStart={() => startLongPress(suggestion)}
                        onTouchEnd={cancelLongPress}
                        onTouchMove={cancelLongPress}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          // Touch long-press already has its own timer + prompt;
                          // swallow the synthetic contextmenu so it never shows
                          // a second delete dialog on mobile/tablets.
                          if (Date.now() - lastTouchAtRef.current < 1000) return;
                          cancelLongPress();
                          confirmDeleteSearch(suggestion);
                        }}
                        className={cn(
                          "w-full flex items-center justify-between p-3 text-left hover:bg-accent/60 transition-all duration-200 rounded-md group transform hover:scale-[1.02]",
                          selectedIndex === navIndexOf(suggestion.id) && "bg-accent/80"
                        )}
                        role="option"
                        aria-selected={selectedIndex === navIndexOf(suggestion.id)}
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          {getSuggestionAvatar(suggestion) ? (
                            <Avatar className="h-7 w-7 shrink-0">
                              <AvatarImage src={getSuggestionAvatar(suggestion)} alt={suggestion.label} />
                              <AvatarFallback className="text-xs">{suggestion.label.charAt(0).toUpperCase()}</AvatarFallback>
                            </Avatar>
                          ) : getSuggestionIcon(suggestion.type)}
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium group-hover:text-primary transition-colors duration-200 truncate">
                              {suggestion.label}
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5 group-hover:text-foreground/80 transition-colors duration-200 truncate">
                              {suggestion.description}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 ml-2">
                          <Badge className={cn("text-xs shrink-0", getCategoryColor(suggestion.category))}>
                            {suggestion.category}
                          </Badge>
                          <ArrowRight className="h-3 w-3 text-muted-foreground group-hover:text-primary transition-colors duration-200" />
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Search footer - Hidden on mobile */}
                {!hideKeyboardShortcuts && (
                  <div className="hidden md:flex p-3 border-t border-border/30 bg-muted/30">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-3 w-3" />
                        <span>Powered by AI</span>
                      </div>
                      <div className="flex items-center gap-4">
                        <kbd className="px-1.5 py-0.5 bg-background border border-border rounded text-xs">↑↓</kbd>
                        <span>Navigate</span>
                        <kbd className="px-1.5 py-0.5 bg-background border border-border rounded text-xs">Enter</kbd>
                        <span>Select</span>
                        <kbd className="px-1.5 py-0.5 bg-background border border-border rounded text-xs">Esc</kbd>
                        <span>Close</span>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SearchSuggest;
