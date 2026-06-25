function controllerApp() {
  // Constants
  const DEFAULT_WORD_FONT_SIZE = 24;
  const MIN_WORD_FONT_SIZE = 12;
  const MAX_FONT_SCALE_ATTEMPTS = 3;
  const FONT_SCALE_SAFETY_FACTOR = 0.95;

  return {
    connected: false,
    sessionActive: false,
    sessionId: null,
    sessionLanguage: null,
    currentView: "queue",
    textInput: "",
    suggestions: [],
    autocompletePosition: "above",
    words: [],
    syllables: [],
    currentWordIndex: null,
    queue: [],
    librarySearch: "",
    libraryResults: [],
    libraryHasMore: false,
    libraryFilterNew: false,
    libraryFilterIllustrated: false,
    libraryFilterStarred: false,
    libraryShowInSession: false,
    libraryHasInSessionExclusions: false,
    ws: null,

    init() {
      this.ws = new ChitaiWebSocket(
        "controller",
        {
          onMessage: (data) => this.handleMessage(data),
          onStatusChange: (connected) => this.handleStatusChange(connected),
        },
        {
          statusElement: this.$refs.status,
        },
      );

      // Watch for current word changes and update font size
      this.$watch("currentWord", () => {
        this.$nextTick(() => {
          this.adjustCurrentWordFontSize();
        });
      });

      // The library shows the full item list by default, narrowed by search and
      // filters. Results are scoped to the current session (its language, and the
      // exclude_session_items filter keyed on its id), which arrives after init()
      // via the state message — so (re)load whenever the session changes. Keying
      // on sessionId rather than language matters: consecutive sessions share a
      // language, so a language watch would miss them and leave stale results.
      this.$watch("sessionId", () => this.searchLibrary());

      // Sync view with URL hash
      const applyHash = () => {
        const hash = window.location.hash.slice(1);
        this.currentView = hash === "library" ? "library" : "queue";
      };
      applyHash();
      window.addEventListener("hashchange", applyHash);
    },

    get currentWord() {
      if (this.currentWordIndex !== null && this.words[this.currentWordIndex]) {
        const sylls = this.syllables[this.currentWordIndex];
        return sylls ? sylls.join(" · ") : this.words[this.currentWordIndex];
      }
      if (this.isCompleted && this.hasWords) {
        return this.words.join(" ");
      }
      return "—";
    },

    get hasWords() {
      return this.words.length > 0;
    },

    get isCompleted() {
      return this.currentWordIndex === null;
    },

    get isLastWord() {
      return (
        this.hasWords &&
        this.currentWordIndex !== null &&
        this.currentWordIndex === this.words.length - 1
      );
    },

    get isNextItemMode() {
      return this.isCompleted && this.queue.length > 0;
    },

    get advanceButtonIcon() {
      if (this.isNextItemMode) return "chevron-double-right";
      if (this.isLastWord) return "check";
      return "arrow-right";
    },

    get hasLibraryFilters() {
      return !!(
        this.librarySearch.trim() ||
        this.libraryFilterNew ||
        this.libraryFilterIllustrated ||
        this.libraryFilterStarred
      );
    },

    handleStatusChange(connected) {
      this.connected = connected;
    },

    handleMessage(data) {
      if (data.type === "state") {
        const {
          session_id,
          language,
          words,
          syllables,
          current_word_index,
          queue,
        } = data.payload;

        this.words = words ?? [];
        this.syllables = syllables ?? [];
        this.currentWordIndex = current_word_index ?? null;
        this.queue = queue ?? [];
        this.sessionActive = session_id !== null;
        this.sessionId = session_id ?? null;
        this.sessionLanguage = language ?? null;
      }
    },

    adjustCurrentWordFontSize() {
      const currentWordEl = this.$refs.currentWord;
      if (!currentWordEl) return;

      currentWordEl.style.fontSize = `${DEFAULT_WORD_FONT_SIZE}px`;

      requestAnimationFrame(() => {
        const containerWidth = currentWordEl.offsetWidth;
        let textWidth = currentWordEl.scrollWidth;

        if (textWidth <= containerWidth) return;

        let fontSize = DEFAULT_WORD_FONT_SIZE;
        let attempts = 0;

        while (
          textWidth > containerWidth &&
          attempts < MAX_FONT_SCALE_ATTEMPTS &&
          fontSize > MIN_WORD_FONT_SIZE
        ) {
          const scaleFactor = containerWidth / textWidth;
          fontSize = Math.max(
            Math.floor(fontSize * scaleFactor * FONT_SCALE_SAFETY_FACTOR),
            MIN_WORD_FONT_SIZE,
          );

          currentWordEl.style.fontSize = `${fontSize}px`;
          textWidth = currentWordEl.scrollWidth;
          attempts++;
        }
      });
    },

    async submitToQueue() {
      const text = this.textInput.trim();
      if (!text) return;

      const itemId = await this.resolveItem(text);
      if (!itemId) return;

      this.ws.send({ type: "add_item", payload: { item_id: itemId } });
      this.textInput = "";
      this.suggestions = [];
    },

    async resolveItem(text) {
      if (!this.sessionLanguage) {
        console.error("Cannot resolve item: no session language");
        return null;
      }

      try {
        const formData = new FormData();
        formData.append("text", text);
        formData.append("language", this.sessionLanguage);

        const response = await fetch("/api/items", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          console.error("Failed to resolve item:", response.status);
          return null;
        }

        const data = await response.json();
        return data.id;
      } catch (error) {
        console.error("Error resolving item:", error);
        return null;
      }
    },

    handleEnter(event) {
      if (!event.shiftKey) {
        this.submitToQueue();
      }
    },

    advanceWord(delta) {
      this.ws.send({ type: "advance_word", payload: { delta } });
    },

    advance() {
      if (this.isNextItemMode) {
        this.ws.send({ type: "next_item" });
      } else {
        this.advanceWord(1);
      }
    },

    startSession() {
      this.ws.send({ type: "start_session" });
    },

    endSession() {
      this.ws.send({ type: "end_session" });
    },

    async fetchSuggestions() {
      const text = this.textInput.trim();

      // Clear suggestions if text is too short
      if (text.length < 3) {
        this.suggestions = [];
        return;
      }

      // Need session language for autocomplete
      if (!this.sessionLanguage) {
        this.suggestions = [];
        return;
      }

      try {
        const params = new URLSearchParams({
          text: text,
          language: this.sessionLanguage,
          limit: "3",
        });

        const response = await fetch(`/api/items/autocomplete?${params}`);
        if (!response.ok) {
          console.warn("Autocomplete request failed:", response.status);
          this.suggestions = [];
          return;
        }

        const data = await response.json();
        const newSuggestions = data.suggestions || [];

        // Update position before showing suggestions to avoid flicker
        if (newSuggestions.length > 0) {
          this.updateAutocompletePosition();
        }

        this.suggestions = newSuggestions;
      } catch (error) {
        console.error("Autocomplete error:", error);
        this.suggestions = [];
      }
    },

    selectSuggestion(text) {
      this.textInput = text;
      this.suggestions = [];
    },

    updateAutocompletePosition() {
      const textarea = this.$refs.textInput;
      if (!textarea) return;

      const rect = textarea.getBoundingClientRect();

      // Use visualViewport if available, fallback to window.innerHeight
      const viewportHeight = window.visualViewport
        ? window.visualViewport.height
        : window.innerHeight;

      const spaceAbove = rect.top;
      const spaceBelow = viewportHeight - rect.bottom;

      // Show suggestions where there's more space
      this.autocompletePosition = spaceBelow > spaceAbove ? "below" : "above";
    },

    switchView(view) {
      this.currentView = view;
      window.location.hash = view === "queue" ? "" : view;
    },

    async searchLibrary() {
      const query = this.librarySearch.trim();

      // No language means no active session; the library has nothing to show.
      if (!this.sessionLanguage) {
        this.libraryResults = [];
        this.libraryHasMore = false;
        this.libraryHasInSessionExclusions = false;
        return;
      }

      try {
        const params = new URLSearchParams({
          language: this.sessionLanguage,
        });

        if (query) {
          params.append("q", query);
        }

        if (this.libraryFilterNew) params.append("new", "true");
        if (this.libraryFilterIllustrated) params.append("illustrated", "true");
        if (this.libraryFilterStarred) params.append("starred", "true");

        if (this.sessionId && !this.libraryShowInSession) {
          params.append("exclude_session_items", this.sessionId);
        }

        const response = await fetch(`/api/items/search?${params}`);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        this.libraryResults = data.items;
        this.libraryHasMore = data.has_more;
        this.libraryHasInSessionExclusions = data.has_in_session_exclusions;
      } catch (error) {
        console.error("Library search error:", error);
        this.libraryResults = [];
        this.libraryHasMore = false;
        this.libraryHasInSessionExclusions = false;
      }
    },

    toggleLibraryFilter(filter) {
      this[filter] = !this[filter];
      this.searchLibrary();
    },

    toggleShowInSession() {
      this.libraryShowInSession = !this.libraryShowInSession;
      this.searchLibrary();
    },

    clearLibraryFilters() {
      this.librarySearch = "";
      this.libraryFilterNew = false;
      this.libraryFilterIllustrated = false;
      this.libraryFilterStarred = false;
      this.libraryShowInSession = false;
      // Clearing returns to the default unfiltered view, which now shows the
      // full library rather than an empty placeholder.
      this.searchLibrary();
    },

    addFromLibrary(item, event) {
      if (!this.connected) return;

      this.ws.send({ type: "add_item", payload: { item_id: item.id } });

      const element = event.currentTarget;
      element.classList.add("flashing");

      setTimeout(() => {
        this.libraryResults = this.libraryResults.filter(
          (i) => i.id !== item.id,
        );
      }, 300);
    },
  };
}
