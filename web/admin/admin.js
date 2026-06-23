/**
 * Alpine.js admin app component
 */
function adminApp() {
  return {
    // Tab state
    currentTab: "items",

    // Data
    items: [],
    sessions: [],
    illustrations: [],

    // Tracks which tabs have been loaded, so we fetch each tab's data only
    // the first time it is opened and serve cached data thereafter.
    loadedTabs: {},

    // Import controls
    urlInput: "",

    // Item creation controls
    newItemText: "",
    newItemLanguage: "ru",

    // Item modal state
    itemModalVisible: false,
    modalItem: null,
    modalLinkedIllustrations: [],

    // Illustration picker state
    pickerVisible: false,
    pickerLinkedIds: [],

    // Illustration modal state
    illustrationModalVisible: false,
    modalIllustration: null,

    // Session modal state
    sessionModalVisible: false,
    modalSession: null,
    modalSessionItems: [],

    async init() {
      window.addEventListener("hashchange", () => this.loadTabFromHash());
      this.loadTabFromHash();
    },

    // Tab management

    loadTabFromHash() {
      const hash = window.location.hash.slice(1);
      const validTabs = ["items", "sessions", "illustrations"];
      this.currentTab = validTabs.includes(hash) ? hash : "items";
      this.loadTab(this.currentTab);
    },

    setTab(tab) {
      window.location.hash = tab;
    },

    // Fetch a tab's data the first time it is opened; cached thereafter.
    async loadTab(tab) {
      if (this.loadedTabs[tab]) return;
      this.loadedTabs[tab] = true;

      const fetchers = {
        items: () => this.fetchItems(),
        illustrations: () => this.fetchIllustrations(),
        sessions: () => this.fetchSessions(),
      };
      await fetchers[tab]?.();
    },

    // Data fetching

    async fetchItems() {
      try {
        const response = await fetch("/api/items");
        const data = await response.json();
        this.items = data.items;
      } catch (error) {
        console.error("Failed to fetch items:", error);
      }
    },

    async fetchSessions() {
      try {
        const response = await fetch("/api/sessions");
        const data = await response.json();
        this.sessions = data.sessions;
      } catch (error) {
        console.error("Failed to fetch sessions:", error);
      }
    },

    async fetchIllustrations() {
      try {
        const pageSize = 100;
        const all = [];
        let offset = 0;
        let total = Infinity;

        // Page through the list endpoint until we have every illustration.
        // Metadata is small; thumbnails are loaded lazily by the browser only
        // when their <img> scrolls into view.
        while (offset < total) {
          const response = await fetch(
            `/api/illustrations?offset=${offset}&limit=${pageSize}`,
          );
          const data = await response.json();
          all.push(...data.illustrations);
          total = data.total;
          offset += pageSize;
        }

        this.illustrations = all;
      } catch (error) {
        console.error("Failed to fetch illustrations:", error);
      }
    },

    // Create item

    async createItem() {
      if (!this.newItemText.trim() || !this.newItemLanguage) return;

      try {
        const formData = new FormData();
        formData.append("text", this.newItemText.trim());
        formData.append("language", this.newItemLanguage);

        const response = await fetch("/api/items", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          const error = await response.json();
          console.error("Failed to create item:", error);
          alert(`Failed to create item: ${error.detail || "Unknown error"}`);
          return;
        }

        this.newItemText = "";
        this.newItemLanguage = "ru";
        await this.fetchItems();
      } catch (error) {
        console.error("Failed to create item:", error);
        alert("Failed to create item. See console for details.");
      }
    },

    // Formatters

    formatDate(dateString) {
      if (!dateString) return "—";

      const date = new Date(dateString);
      const months = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
      ];
      const month = months[date.getMonth()];
      const day = date.getDate();
      const hours = String(date.getHours()).padStart(2, "0");
      const minutes = String(date.getMinutes()).padStart(2, "0");
      return `${month} ${day}, ${hours}:${minutes}`;
    },

    formatTime(dateString) {
      if (!dateString) return "—";

      const date = new Date(dateString);
      const hours = String(date.getHours()).padStart(2, "0");
      const minutes = String(date.getMinutes()).padStart(2, "0");
      return `${hours}:${minutes}`;
    },

    formatDuration(startedAt, endedAt) {
      if (!startedAt || !endedAt) return "—";

      const durationMs = new Date(endedAt) - new Date(startedAt);
      const durationMinutes = Math.floor(durationMs / 60000);

      if (durationMinutes < 1) return "< 1 min";
      if (durationMinutes < 60) return `${durationMinutes} min`;

      const hours = Math.floor(durationMinutes / 60);
      const minutes = durationMinutes % 60;
      return minutes > 0 ? `${hours}h ${minutes}min` : `${hours}h`;
    },

    formatFileSize(bytes) {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    },

    // Delete operations

    async handleDelete(url, resourceType) {
      try {
        const response = await fetch(url, { method: "DELETE" });

        if (!response.ok) {
          const error = await response.json();
          console.error(`Failed to delete ${resourceType}:`, error);
          alert(`Failed to delete ${resourceType}. See console for details.`);
        }

        return response.ok;
      } catch (error) {
        console.error(`Failed to delete ${resourceType}:`, error);
        alert(`Failed to delete ${resourceType}. See console for details.`);
        return false;
      }
    },

    async deleteItem(itemId) {
      if (
        !confirm(
          "Delete this item? This will also remove it from all session histories.",
        )
      ) {
        return;
      }

      const success = await this.handleDelete(`/api/items/${itemId}`, "item");
      if (success) {
        this.items = this.items.filter((item) => item.id !== itemId);
      }
    },

    async deleteSession(sessionId) {
      if (!confirm("Delete this session?")) {
        return;
      }

      const success = await this.handleDelete(
        `/api/sessions/${sessionId}`,
        "session",
      );
      if (success) {
        this.sessions = this.sessions.filter(
          (session) => session.id !== sessionId,
        );
      }
    },

    async deleteIllustration(illustrationId) {
      if (
        !confirm(
          "Delete this illustration? This will unlink it from all items and remove the files.",
        )
      ) {
        return;
      }

      const success = await this.handleDelete(
        `/api/illustrations/${illustrationId}`,
        "illustration",
      );
      if (success) {
        this.illustrations = this.illustrations.filter(
          (illustration) => illustration.id !== illustrationId,
        );
      }
    },

    // Import illustrations

    async importIllustrationFromUrl() {
      if (!this.urlInput.trim()) return;

      try {
        const formData = new FormData();
        formData.append("url", this.urlInput.trim());

        const response = await fetch("/api/illustrations", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          const error = await response.json();
          console.error("Failed to import illustration:", error);
          alert(
            `Failed to import illustration: ${error.detail || "Unknown error"}`,
          );
          return;
        }

        this.urlInput = "";
        await this.fetchIllustrations();
      } catch (error) {
        console.error("Failed to import illustration:", error);
        alert("Failed to import illustration. See console for details.");
      }
    },

    async importIllustrationFromFile(event) {
      const file = event.target.files[0];
      if (!file) return;

      try {
        const formData = new FormData();
        formData.append("file", file);

        const response = await fetch("/api/illustrations", {
          method: "POST",
          body: formData,
        });

        if (!response.ok) {
          const error = await response.json();
          console.error("Failed to import illustration:", error);
          alert(
            `Failed to import illustration: ${error.detail || "Unknown error"}`,
          );
          return;
        }

        event.target.value = "";
        await this.fetchIllustrations();
      } catch (error) {
        console.error("Failed to import illustration:", error);
        alert("Failed to import illustration. See console for details.");
      }
    },

    // Item modal

    async toggleStar(item) {
      const method = item.starred ? "DELETE" : "PUT";
      try {
        const response = await fetch(`/api/items/${item.id}/star`, { method });
        if (response.ok) {
          item.starred = !item.starred;
        }
      } catch (error) {
        console.error("Failed to toggle star:", error);
      }
    },

    async openItemModal(item, event) {
      if (event.target.closest(".row-action-btn")) return;

      this.modalItem = item;
      this.itemModalVisible = true;

      try {
        const response = await fetch(`/api/items/${item.id}/illustrations`);
        this.modalLinkedIllustrations = await response.json();
      } catch (error) {
        console.error("Failed to fetch item illustrations:", error);
        this.modalLinkedIllustrations = [];
      }
    },

    closeItemModal() {
      this.itemModalVisible = false;
      this.modalItem = null;
      this.modalLinkedIllustrations = [];
    },

    // Illustration modal

    openIllustrationModal(illustration, event) {
      if (event.target.closest(".delete-btn")) return;

      this.modalIllustration = illustration;
      this.illustrationModalVisible = true;
    },

    closeIllustrationModal() {
      this.illustrationModalVisible = false;
      this.modalIllustration = null;
    },

    // Session modal

    async openSessionModal(session, event) {
      if (event.target.closest(".delete-btn")) return;

      try {
        const response = await fetch(`/api/sessions/${session.id}`);
        const sessionDetail = await response.json();

        this.modalSession = sessionDetail;
        this.modalSessionItems = sessionDetail.items;
        this.sessionModalVisible = true;
      } catch (error) {
        console.error("Failed to fetch session details:", error);
      }
    },

    closeSessionModal() {
      this.sessionModalVisible = false;
      this.modalSession = null;
      this.modalSessionItems = [];
    },

    // Session derived values

    getCompletedItems() {
      return this.modalSessionItems.filter(
        (item) => item.completed_at !== null,
      );
    },

    getTotalCharacters() {
      const completedItems = this.getCompletedItems();
      return completedItems.reduce((total, item) => {
        const chars = item.text.replace(/\s/g, "").length;
        return total + chars;
      }, 0);
    },

    getCharactersPerMinute() {
      const completedItems = this.getCompletedItems();
      if (completedItems.length === 0) return 0;

      const totalChars = this.getTotalCharacters();
      const totalMs = completedItems.reduce((total, item) => {
        const displayedAt = new Date(item.displayed_at);
        const completedAt = new Date(item.completed_at);
        return total + (completedAt - displayedAt);
      }, 0);

      const totalMinutes = totalMs / 60000;
      if (totalMinutes === 0) return 0;

      return Math.round(totalChars / totalMinutes);
    },

    formatItemTime(item) {
      if (!item.completed_at) return "—";

      const displayedAt = new Date(item.displayed_at);
      const completedAt = new Date(item.completed_at);
      const durationMs = completedAt - displayedAt;
      const seconds = Math.round(durationMs / 1000);

      if (seconds < 60) return `${seconds}s`;

      const minutes = Math.floor(seconds / 60);
      const remainingSeconds = seconds % 60;
      return remainingSeconds > 0
        ? `${minutes}m ${remainingSeconds}s`
        : `${minutes}m`;
    },

    async deleteSessionItem(sessionItemId) {
      if (!confirm("Delete this item from session history?")) {
        return;
      }

      const success = await this.handleDelete(
        `/api/sessions/${this.modalSession.id}/items/${sessionItemId}`,
        "session item",
      );
      if (success) {
        this.modalSessionItems = this.modalSessionItems.filter(
          (item) => item.id !== sessionItemId,
        );
      }
    },

    // Illustration picker

    async openIllustrationPicker() {
      // The picker lists every illustration, but the Illustrations tab may not
      // have been opened yet, so ensure the library is loaded before showing.
      await this.loadTab("illustrations");
      this.pickerLinkedIds = this.modalLinkedIllustrations.map((ill) => ill.id);
      this.pickerVisible = true;
    },

    closeIllustrationPicker() {
      this.pickerVisible = false;
      this.pickerLinkedIds = [];
    },

    isIllustrationLinked(illustrationId) {
      return this.pickerLinkedIds.includes(illustrationId);
    },

    async linkIllustration(illustrationId) {
      if (!this.modalItem) return;

      try {
        const response = await fetch(
          `/api/items/${this.modalItem.id}/illustrations/${illustrationId}`,
          { method: "POST" },
        );

        if (!response.ok) {
          const error = await response.json();
          console.error("Failed to link illustration:", error);
          alert(
            `Failed to link illustration: ${error.detail || "Unknown error"}`,
          );
          return;
        }

        this.closeIllustrationPicker();

        const linkedResponse = await fetch(
          `/api/items/${this.modalItem.id}/illustrations`,
        );
        this.modalLinkedIllustrations = await linkedResponse.json();

        const item = this.items.find((i) => i.id === this.modalItem.id);
        if (item) {
          item.illustration_count = this.modalLinkedIllustrations.length;
        }
      } catch (error) {
        console.error("Failed to link illustration:", error);
        alert("Failed to link illustration. See console for details.");
      }
    },

    // Link/unlink illustrations

    async unlinkIllustration(itemId, illustrationId) {
      try {
        const response = await fetch(
          `/api/items/${itemId}/illustrations/${illustrationId}`,
          { method: "DELETE" },
        );

        if (!response.ok) {
          const error = await response.json();
          console.error("Failed to unlink illustration:", error);
          alert(
            `Failed to unlink illustration: ${error.detail || "Unknown error"}`,
          );
          return;
        }

        const linkedResponse = await fetch(
          `/api/items/${itemId}/illustrations`,
        );
        this.modalLinkedIllustrations = await linkedResponse.json();

        const item = this.items.find((i) => i.id === itemId);
        if (item) {
          item.illustration_count = this.modalLinkedIllustrations.length;
        }
      } catch (error) {
        console.error("Failed to unlink illustration:", error);
        alert("Failed to unlink illustration. See console for details.");
      }
    },
  };
}
