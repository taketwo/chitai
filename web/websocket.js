/**
 * Shared WebSocket connection manager for Chitai client applications.
 *
 * Handles connection lifecycle, status indicators, and message handling
 * with a clean callback-based API.
 */
class ChitaiWebSocket {
  /**
   * Create a new WebSocket connection manager.
   *
   * @param {string} role - The client role ('controller', 'display', etc.)
   * @param {Object} callbacks - Callback functions for WebSocket events
   * @param {Function} callbacks.onMessage - Called when a message is received (data)
   * @param {Function} callbacks.onStatusChange - Called when connection status changes (isConnected)
   * @param {Object} options - Configuration options
   * @param {HTMLElement} options.statusElement - Optional status indicator element to manage
   * @param {boolean} options.autoReconnect - Enable automatic reconnection (default: true)
   * @param {number} options.reconnectInterval - Base reconnection interval in ms (default: 1000)
   * @param {number} options.maxReconnectInterval - Maximum reconnection interval in ms (default: 30000)
   */
  constructor(role, callbacks, options = {}) {
    this.role = role;
    this.callbacks = callbacks;
    this.statusElement = options.statusElement;
    this.autoReconnect = options.autoReconnect ?? true;
    this.reconnectInterval = options.reconnectInterval ?? 1000;
    this.maxReconnectInterval = options.maxReconnectInterval ?? 30000;

    this.ws = null;
    this.isPageUnloading = false;
    this.connectionTimeout = null;
    this.connectWatchdog = null;
    this.reconnectTimeout = null;
    this.currentReconnectInterval = this.reconnectInterval;

    this._setupPageUnloadHandler();
    this._setupVisibilityChangeHandler();
    this._connect();
  }

  /**
   * Setup handler to track page unload state.
   * Prevents showing disconnected indicator during normal navigation.
   */
  _setupPageUnloadHandler() {
    window.addEventListener("beforeunload", () => {
      this.isPageUnloading = true;
    });
  }

  /**
   * Setup handler to manage connection lifecycle on visibility changes.
   * Closes connection proactively when hidden to avoid unpredictable
   * browser throttling. Reconnects immediately when page becomes visible.
   */
  _setupVisibilityChangeHandler() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        // Page became visible (e.g. phone unlocked) - reconnect immediately.
        // _connect() is a no-op if a usable socket already exists, so this is
        // safe to call unconditionally.
        if (this.autoReconnect) {
          console.log("Page visible - reconnecting");
          this._cancelReconnect();
          // Reset backoff so the user gets an immediate retry on return.
          this.currentReconnectInterval = this.reconnectInterval;
          this._connect();
        }
      } else {
        // Page hidden - tear down proactively. Background tabs get throttled by
        // the browser, which kills pong responses and causes noisy keepalive
        // timeouts on the server. We reconnect cleanly on visibility restore.
        // No reconnect is scheduled while hidden; the visible branch owns that.
        console.log("Page hidden - closing connection");
        this._cancelReconnect();
        this._teardownSocket();
      }
    });
  }

  /**
   * Establish WebSocket connection.
   *
   * Idempotent: does nothing if a socket is already OPEN or CONNECTING, so
   * racing callers (visibilitychange and a pending reconnect timeout) can never
   * create duplicate connections or abort an in-flight handshake.
   */
  _connect() {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.CONNECTING ||
        this.ws.readyState === WebSocket.OPEN)
    ) {
      return;
    }

    // Clear any timers left over from a prior attempt before starting a new one.
    clearTimeout(this.connectionTimeout);
    clearTimeout(this.connectWatchdog);

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${window.location.host}/ws?role=${this.role}`;

    const ws = new WebSocket(url);
    this.ws = ws;

    // Show disconnected indicator if the handshake takes too long, and force a
    // retry if it never completes (e.g. wifi was down at connect time, leaving
    // the socket stuck in CONNECTING until the browser's slow handshake
    // timeout). Identity checks below ensure a superseded socket's late events
    // are ignored, so only the current socket drives state.
    this.connectionTimeout = setTimeout(() => {
      if (
        this.statusElement &&
        this.statusElement.className !== "status connected"
      ) {
        this.statusElement.className = "status disconnected";
      }
    }, 1000); // 1 second grace period

    this.connectWatchdog = setTimeout(() => {
      if (this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
        console.log("Connection watchdog - handshake stalled, retrying");
        this._teardownSocket();
        this._scheduleReconnect();
      }
    }, 5000);

    ws.onopen = () => {
      if (this.ws === ws) this._handleOpen();
    };
    ws.onmessage = (event) => {
      if (this.ws === ws) this._handleMessage(event);
    };
    ws.onclose = () => {
      if (this.ws === ws) this._handleClose();
    };
    ws.onerror = (error) => {
      if (this.ws === ws) this._handleError(error);
    };
  }

  /**
   * Detach handlers from the current socket and close it.
   *
   * Nulling handlers and dropping our reference means any further events from
   * this socket are ignored (also enforced by the identity checks in
   * _connect()), so it can never drive reconnection or status state again.
   */
  _teardownSocket() {
    clearTimeout(this.connectionTimeout);
    clearTimeout(this.connectWatchdog);

    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * Cancel any pending reconnect attempt.
   */
  _cancelReconnect() {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
  }

  /**
   * Handle WebSocket open event.
   */
  _handleOpen() {
    console.log("Connected");
    clearTimeout(this.connectionTimeout);
    clearTimeout(this.connectWatchdog);

    // Reset reconnection interval on successful connection
    this.currentReconnectInterval = this.reconnectInterval;

    if (this.statusElement) {
      this.statusElement.className = "status connected";
    }

    if (this.callbacks.onStatusChange) {
      this.callbacks.onStatusChange(true);
    }
  }

  /**
   * Handle incoming WebSocket message.
   */
  _handleMessage(event) {
    try {
      const data = JSON.parse(event.data);
      console.log("Received:", data);

      if (this.callbacks.onMessage) {
        this.callbacks.onMessage(data);
      }
    } catch (error) {
      console.error("Failed to parse message:", error);
    }
  }

  /**
   * Handle WebSocket close event.
   */
  _handleClose() {
    console.log("Disconnected");
    clearTimeout(this.connectionTimeout);
    clearTimeout(this.connectWatchdog);
    this.ws = null;

    if (!this.isPageUnloading && this.statusElement) {
      this.statusElement.className = "status disconnected";
    }

    if (this.callbacks.onStatusChange) {
      this.callbacks.onStatusChange(false);
    }

    // Reconnect unless unloading or hidden. While hidden we stay disconnected
    // on purpose; the visibilitychange handler reconnects on restore.
    if (this.autoReconnect && !this.isPageUnloading && !document.hidden) {
      this._scheduleReconnect();
    }
  }

  /**
   * Handle WebSocket error event.
   */
  _handleError(error) {
    console.error("WebSocket error:", error);
  }

  /**
   * Schedule a reconnection attempt with exponential backoff.
   */
  _scheduleReconnect() {
    this._cancelReconnect();

    console.log(
      `Reconnecting in ${this.currentReconnectInterval / 1000} seconds...`,
    );

    this.reconnectTimeout = setTimeout(() => {
      console.log("Attempting to reconnect...");
      this._connect();

      // Exponential backoff: double the interval for next attempt (up to max)
      this.currentReconnectInterval = Math.min(
        this.currentReconnectInterval * 2,
        this.maxReconnectInterval,
      );
    }, this.currentReconnectInterval);
  }

  /**
   * Send a message through the WebSocket connection.
   *
   * @param {Object} message - The message object to send
   */
  send(message) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      console.log("Sent:", message);
    } else {
      console.error("WebSocket is not connected");
    }
  }

  /**
   * Close the WebSocket connection.
   * Disables auto-reconnect to prevent reconnection after manual close.
   */
  close() {
    this.autoReconnect = false;
    this._cancelReconnect();
    this._teardownSocket();
  }
}
