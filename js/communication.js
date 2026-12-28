"use strict";

(function () {
  const API = "/api/communication";
  const PAGE_SIZE = 100;

  const $ = id => document.getElementById(id);
  const roomList = $("commRoomList");
  const messagesBox = $("commMessages");
  const pinnedMessagesBox = $("commPinnedMessages");
  const statusBox = $("commStatus");
  const searchForm = $("commSearchForm");
  const searchInput = $("commSearchInput");
  const searchButton = $("commSearchButton");
  const searchClearButton = $("commSearchClear");
  const searchStatus = $("commSearchStatus");
  const searchResults = $("commSearchResults");

  const composer = $("commComposer");
  const messageInput = $("commMessageInput");
  const fileInput = $("commFileInput");
  const sendButton = $("commSend");
  const replyPreview = $("commReplyPreview");
  const emojiToggle = $("commEmojiToggle");
  const emojiPicker = $("commEmojiPicker");
  const voiceRecordButton = $("commVoiceRecord");
  const mediaObjectUrls = new Set();

  let communicationMediaViewer = null;
  let communicationMediaContent = null;
  let communicationMediaTitle = null;
  let activeViewerObjectUrl = null;

  let selectedFilePreviewUrl = null;

  function releaseSelectedFilePreview() {
    if (selectedFilePreviewUrl) {
      URL.revokeObjectURL(selectedFilePreviewUrl);
      selectedFilePreviewUrl = null;
    }
  }

  function clearSelectedFileSelection() {
    releaseSelectedFilePreview();
    fileInput.value = "";
    const display = $("commSelectedFile");
    if (display) {
      display.replaceChildren();
      display.hidden = true;
    }
  }

  function formatSelectedFileSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  }

  function renderSelectedFile(file) {
    const display = $("commSelectedFile");
    if (!display || !file) return;

    releaseSelectedFilePreview();
    display.replaceChildren();

    const type = file.type || "";
    const card = document.createElement("div");
    card.className = "comm-selected-file-card";

    const icon = document.createElement("div");
    icon.className = "comm-selected-file-icon";
    icon.textContent = type.startsWith("image/") ? "🖼️" :
      type.startsWith("video/") ? "🎬" :
      type.startsWith("audio/") ? "🎵" :
      file.name.toLowerCase().endsWith(".pdf") ? "📕" : "📄";

    const info = document.createElement("div");
    info.className = "comm-selected-file-info";

    const name = document.createElement("div");
    name.className = "comm-selected-file-name";
    name.textContent = file.name;

    const size = document.createElement("div");
    size.className = "comm-selected-file-size";
    size.textContent = formatSelectedFileSize(file.size);

    info.append(name, size);
    card.append(icon, info);

    if (type.startsWith("image/") ||
        type.startsWith("audio/") ||
        type.startsWith("video/")) {
      selectedFilePreviewUrl = URL.createObjectURL(file);

      let preview;
      if (type.startsWith("image/")) {
        preview = document.createElement("img");
        preview.alt = "የተመረጠው ምስል";
        preview.src = selectedFilePreviewUrl;
      } else {
        preview = document.createElement(type.startsWith("video/") ? "video" : "audio");
        preview.controls = true;
        preview.preload = "metadata";
        preview.src = selectedFilePreviewUrl;
      }

      preview.className = "comm-selected-file-preview";
      card.append(preview);
    }

    const actions = document.createElement("div");
    actions.className = "comm-selected-file-actions";

    const ready = document.createElement("span");
    ready.textContent = "ለመላክ ዝግጁ ነው";
    actions.append(ready);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "comm-selected-file-remove";
    remove.textContent = "✕ አስወግድ";
    remove.setAttribute("aria-label", "የተመረጠውን ፋይል አስወግድ");
    remove.addEventListener("click", clearSelectedFileSelection);
    actions.append(remove);

    card.append(actions);
    display.append(card);
    display.hidden = false;
  }

  function closeCommunicationMediaViewer() {
    if (!communicationMediaViewer) return;
    const media = communicationMediaContent?.querySelector("audio, video");
    if (media) {
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
    communicationMediaContent?.replaceChildren();
    communicationMediaViewer.hidden = true;
    if (activeViewerObjectUrl) {
      URL.revokeObjectURL(activeViewerObjectUrl);
      activeViewerObjectUrl = null;
    }
  }

  function openCommunicationMediaViewer(src, mime, title, revokeOnClose = false) {
    if (!src) return;
    if (!communicationMediaViewer) {
      const overlay = document.createElement("div");
      overlay.className = "comm-media-viewer";
      overlay.hidden = true;
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Media Viewer");

      const panel = document.createElement("div");
      panel.className = "comm-media-viewer-panel";

      const header = document.createElement("div");
      header.className = "comm-media-viewer-header";

      const titleNode = document.createElement("strong");
      titleNode.className = "comm-media-viewer-title";

      const close = document.createElement("button");
      close.type = "button";
      close.className = "comm-media-viewer-close";
      close.textContent = "✕ ዝጋ";
      close.addEventListener("click", closeCommunicationMediaViewer);

      const content = document.createElement("div");
      content.className = "comm-media-viewer-content";

      header.append(titleNode, close);
      panel.append(header, content);
      overlay.append(panel);
      overlay.addEventListener("click", event => {
        if (event.target === overlay) closeCommunicationMediaViewer();
      });
      document.body.append(overlay);

      communicationMediaViewer = overlay;
      communicationMediaContent = content;
      communicationMediaTitle = titleNode;
    }

    closeCommunicationMediaViewer();
    communicationMediaTitle.textContent = title || "Media";
    const type = String(mime || "").toLowerCase().split(";")[0];
    let media;

    if (type.startsWith("image/")) {
      media = document.createElement("img");
      media.alt = title || "Image";
      media.className = "comm-media-viewer-image";
    } else if (type.startsWith("audio/")) {
      media = document.createElement("audio");
      media.controls = true;
      media.preload = "metadata";
      media.className = "comm-media-viewer-player";
    } else if (type.startsWith("video/")) {
      media = document.createElement("video");
      media.controls = true;
      media.playsInline = true;
      media.preload = "metadata";
      media.className = "comm-media-viewer-player";
    } else {
      return;
    }

    media.src = src;
    communicationMediaContent.append(media);

    if (media.tagName === "AUDIO" || media.tagName === "VIDEO") {
      const controls = document.createElement("div");
      controls.className = "comm-media-viewer-controls";

      const addButton = (label, action) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", action);
        controls.append(button);
      };

      addButton("🔉 ድምፅ −", () => {
        media.volume = Math.max(0, media.volume - 0.1);
      });
      addButton("🔊 ድምፅ +", () => {
        media.volume = Math.min(1, media.volume + 0.1);
      });
      addButton("⏹ አቁም", () => {
        media.pause();
        media.currentTime = 0;
      });
      communicationMediaContent.append(controls);
      if (media.tagName === "VIDEO") {
        media.addEventListener("loadedmetadata", () => {
          media.play().catch(() => {});
        }, { once: true });
      } else {
        media.play().catch(() => {});
      }
    }

    activeViewerObjectUrl = revokeOnClose ? src : null;
    communicationMediaViewer.hidden = false;
    communicationMediaViewer.querySelector(".comm-media-viewer-close")?.focus();
  }

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && communicationMediaViewer &&
        !communicationMediaViewer.hidden) {
      closeCommunicationMediaViewer();
    }
  });

  let activeRecorder = null;
  let recorderStream = null;
  let recorderChunks = [];
  let recorderStopping = false;
  let voicePressActive = false;
  let voicePressCancelled = false;

  const refreshButton = $("commRefresh");
  const notificationToggle = $("commNotificationToggle");
  const communicationUnreadBadge = $("commUnreadCount");
  const COMM_MUTE_KEY = "yamgiftet.communication.muted";
  let communicationMuted = true;
  try {
    communicationMuted = localStorage.getItem(COMM_MUTE_KEY) !== "false";
  } catch (_) {}
  function updateNotificationToggle() {
    if (!notificationToggle) return;
    notificationToggle.textContent = communicationMuted ? "🔕 ድምፅ ዝጋ" : "🔔 ድምፅ ክፈት";
    notificationToggle.setAttribute("aria-pressed", String(!communicationMuted));
  }
  const createButton = $("commShowCreate");
  const createForm = $("commCreateForm");
  const createInput = $("commNewRoomName");

  const historyControls = $("commHistoryControls");
  const callHistoryToggle = $("commCallHistoryToggle");
  const messageHistoryToggle = $("commMessageHistoryToggle");
  const mediaHistoryToggle = $("commMediaFileHistoryToggle");
  const callHistoryPanel = $("commCallHistoryPanel");
  const callHistoryList = $("commCallHistoryList");
  const callHistoryStatus = $("commCallHistoryStatus");
  const callHistoryRefresh = $("commCallHistoryRefresh");
  const callHistoryFilter = $("commCallHistoryFilter");
  const messageHistoryPanel = $("commMessageHistoryPanel");
  const messageHistoryList = $("commMessageHistoryList");
  const messageHistoryStatus = $("commMessageHistoryStatus");
  const messageHistoryRefresh = $("commMessageHistoryRefresh");
  const mediaFileHistoryPanel = $("commMediaFileHistoryPanel");
  const mediaFileHistoryList = $("commMediaFileHistoryList");
  const mediaFileHistoryStatus = $("commMediaFileHistoryStatus");
  const mediaFileHistoryRefresh = $("commMediaFileHistoryRefresh");



  let currentRole = null;
  let currentUid = null;
  let readReceiptObserver = null;
  const readReceiptRequests = new Set();
  let rooms = [];
  let activeRoom = null;
  let pinnedMessages = [];
  let selectedReplyMessage = null;
  let nextCursor = null;
  let hasMore = false;
  let loadingMessages = false;
  let pendingMessagesReload = false;
  let roomRequestVersion = 0;
  let searchRequestVersion = 0;

  const SOCKET_ORIGIN = "https://yamgiftet-ai-v2-backend.onrender.com";
  let socket = null;
  let joinedRoomId = null;
  let roomSyncChain = Promise.resolve();
  let pendingRealtimeMessages = [];

  let privateAuthUnsubscribe = null;
  let privateSessionGeneration = 0;

  function clearCommunicationSession() {
    closeMessageActionMenu(false);
    privateSessionGeneration++;
    currentUid = null;
    readReceiptRequests.clear();

    if (readReceiptObserver) {
      readReceiptObserver.disconnect();
      readReceiptObserver = null;
    }

    if (privateAuthUnsubscribe) {
      try { privateAuthUnsubscribe(); } catch (_) {}
      privateAuthUnsubscribe = null;
    }

    // Stop active call media and WebRTC state before disconnecting.
    if (callId || localMedia || peerConnection) {
      resetCall("የመግቢያ ግንኙነት ተቋርጧል፤ ጥሪው ተዘግቷል።");
    }

    // Disconnect realtime transport and discard the previous room session.
    const realtimeSocket = socket;
    socket = null;
    joinedRoomId = null;
    pendingRealtimeMessages = [];
    roomSyncChain = Promise.resolve();

    if (realtimeSocket) {
      try {
        realtimeSocket.disconnect();
      } catch (error) {
        console.warn("[COMMUNICATION_SOCKET_CLOSE_FAILED]", error);
      }
    }
    roomRequestVersion++;
    clearSearchResults(true);
    activeRoom = null;
    if (searchInput) searchInput.disabled = true;
    if (searchButton) searchButton.disabled = true;
    if (searchClearButton) searchClearButton.disabled = true;
    pinnedMessages = [];
    if (pinnedMessagesBox) pinnedMessagesBox.replaceChildren();
    setReplyTarget(null);
    clearSelectedFileSelection();
    rooms = [];
    nextCursor = null;
    hasMore = false;
    loadingMessages = false;
    messagesBox.replaceChildren();
    roomList.replaceChildren();
    messageInput.value = "";
    messageInput.disabled = true;
    if (emojiToggle) emojiToggle.disabled = true;
    if (emojiPicker) emojiPicker.hidden = true;
    fileInput.disabled = true;
    const fileMenuToggle = $("commFileMenuToggle");
    if (fileMenuToggle) {
      fileMenuToggle.disabled = true;
      fileMenuToggle.setAttribute("aria-expanded", "false");
    }
    const fileMenu = $("commFileMenu");
    if (fileMenu) fileMenu.hidden = true;
    sendButton.disabled = true;
    if (voiceRecordButton) voiceRecordButton.disabled = true;
  }

  let notificationAudioContext = null;
  function playCommunicationNotification() {
    if (communicationMuted) return;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      notificationAudioContext ||= new AudioContextClass();
      if (notificationAudioContext.state === "suspended") {
        void notificationAudioContext.resume();
      }
      const oscillator = notificationAudioContext.createOscillator();
      const gain = notificationAudioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, notificationAudioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, notificationAudioContext.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, notificationAudioContext.currentTime + 0.18);
      oscillator.connect(gain);
      gain.connect(notificationAudioContext.destination);
      oscillator.start();
      oscillator.stop(notificationAudioContext.currentTime + 0.2);
    } catch (error) {
      console.warn("[COMMUNICATION_NOTIFICATION_AUDIO_FAILED]", error);
    }
  }

  let previousCommunicationUnreadCount = null;
  let communicationUnreadPollingStarted = false;
  let communicationUnreadRefreshInFlight = false;

  async function refreshCommunicationUnreadCount() {
    if (communicationUnreadRefreshInFlight ||
        document.visibilityState === "hidden") return;

    communicationUnreadRefreshInFlight = true;
    try {
      const response = await fetch(API + "/unread-count", {
        method: "GET",
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
        cache: "no-store"
      });

      if (!response.ok) {
        throw new Error("Unread count HTTP " + response.status);
      }

      const data = await response.json();
      if (!data || data.success !== true ||
          !Number.isSafeInteger(data.count) || data.count < 0) {
        throw new Error("Invalid communication unread count");
      }

      if (previousCommunicationUnreadCount !== null &&
          data.count > previousCommunicationUnreadCount) {
        playCommunicationNotification();
      }
      previousCommunicationUnreadCount = data.count;

      if (communicationUnreadBadge) {
        communicationUnreadBadge.textContent =
          data.count > 99 ? "99+" : String(data.count);
        communicationUnreadBadge.style.display =
          data.count > 0 ? "inline-flex" : "none";
        communicationUnreadBadge.setAttribute(
          "aria-label", data.count + " ያልተነበቡ መልዕክቶች"
        );
      }
    } catch (error) {
      console.warn("[COMMUNICATION_UNREAD_REFRESH_FAILED]", error);
    } finally {
      communicationUnreadRefreshInFlight = false;
    }
  }

  function startCommunicationUnreadPolling() {
    if (communicationUnreadPollingStarted) return;
    communicationUnreadPollingStarted = true;

    void refreshCommunicationUnreadCount();

    window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        void refreshCommunicationUnreadCount();
      }
    }, 60000);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void refreshCommunicationUnreadCount();
      }
    });
  }

  function appendRealtimeMessage(message) {
    if (!message || !activeRoom || message.roomId !== activeRoom.id ||
        typeof message.id !== "string") return;

    const exists = Array.from(messagesBox.querySelectorAll(".comm-message"))
      .some(element => element.dataset.messageId === message.id);
    if (exists) return;
    const empty = messagesBox.querySelector(".comm-empty");
    if (empty) empty.remove();

    const previousHeight = messagesBox.scrollHeight;
    const previousTop = messagesBox.scrollTop;
    const wasAtTop = previousTop < 80;

    const article = makeMessage(message);
    article.dataset.messageId = message.id;
    article.dataset.realtime = "true";
    messagesBox.insertBefore(article, messagesBox.firstChild);

    if (article.dataset.senderUid === currentUid) {
      void loadReadReceiptsForMessage(message.roomId, message.id);
    } else if (readReceiptObserver) {
      readReceiptObserver.observe(article);
    }

    const visibleMessages = messagesBox.querySelectorAll(".comm-message");
    for (let i = visibleMessages.length - 1; i >= 10; i--) {
      visibleMessages[i].remove();
    }

    if (wasAtTop) {
      messagesBox.scrollTop = 0;
    } else {
      messagesBox.scrollTop =
        previousTop + messagesBox.scrollHeight - previousHeight;
    }

    // Keep the Owner's 50-message History view current.
    if (currentRole === "owner" && !messageHistoryPanel.hidden) {
      void loadMessageHistory();
    }
  }

  function flushPendingRealtimeMessages() {
    const pending = pendingRealtimeMessages;
    pendingRealtimeMessages = [];
    pending.forEach(message => appendRealtimeMessage(message));
  }

  function syncSocketRoom(roomId) {
    if (!socket || !socket.connected || !roomId) return;

    roomSyncChain = roomSyncChain.catch(() => {}).then(async () => {
      if (!socket || !socket.connected) return;

      if (joinedRoomId && joinedRoomId !== roomId) {
        const previous = joinedRoomId;
        try {
          await socket.timeout(5000).emitWithAck(
            "communication:room:leave", { roomId: previous }
          );
        } finally {
          if (joinedRoomId === previous) joinedRoomId = null;
        }
      }

      if (!socket || !socket.connected || !activeRoom ||
          activeRoom.id !== roomId || joinedRoomId === roomId) return;

      const ack = await socket.timeout(5000).emitWithAck(
        "communication:room:join", { roomId }
      );

      if (!ack || ack.success !== true) {
        throw new Error(ack && ack.error
          ? ack.error : "COMMUNICATION_ROOM_JOIN_FAILED");
      }

      if (activeRoom && activeRoom.id === roomId) {
        joinedRoomId = roomId;
      } else {
        socket.emit("communication:room:leave", { roomId });
      }
    }).catch(error => {
      console.warn("[COMMUNICATION_REALTIME_ROOM_SYNC_FAILED]", error.message);
      if (activeRoom && activeRoom.id === roomId) {
        setStatus("የLive ውይይት ክፍሉን ማገናኘት አልተቻለም፤ REST ውይይት ይቀጥላል።", true);
      }
    });
  }

  function connectRealtime() {
    if (typeof window.io !== "function") {
      console.warn("[COMMUNICATION_REALTIME_UNAVAILABLE]");
      return;
    }

    const auth = window.yamAuth && window.yamAuth.auth;
    if (!auth || !auth.currentUser) {
      console.warn("[COMMUNICATION_REALTIME_AUTH_UNAVAILABLE]");
      return;
    }

    socket = window.io(SOCKET_ORIGIN, {
      auth: async callback => {
        try {
          const user = auth.currentUser;
          if (!user) throw new Error("AUTHENTICATION_REQUIRED");
          callback({ token: await user.getIdToken() });
        } catch (error) {
          console.error("[COMMUNICATION_REALTIME_TOKEN_FAILED]", error.message);
          callback({ token: "" });
        }
      }
    });

    socket.on("connect", () => {
      joinedRoomId = null;
      if (activeRoom) syncSocketRoom(activeRoom.id);
      setStatus("የRealtime ውይይት ተገናኝቷል።");
    });

    socket.on("disconnect", () => {
      joinedRoomId = null;
      setStatus("የRealtime ግንኙነት ተቋርጧል፤ REST ውይይት ይቀጥላል።", true);
    });

    socket.on("connect_error", error => {
      setStatus("የRealtime ግንኙነት አልተሳካም፤ REST ውይይት ይቀጥላል።", true);
      console.warn("[COMMUNICATION_REALTIME_CONNECT_FAILED]", error.message);
    });

    socket.on("communication:message:new", message => {
      if (!message || typeof message.id !== "string" ||
          typeof message.roomId !== "string" ||
          typeof message.text !== "string" ||
          !activeRoom || message.roomId !== activeRoom.id) return;

      if (loadingMessages) {
        pendingRealtimeMessages.push(message);
        return;
      }
      appendRealtimeMessage(message);
    });

    socket.on("communication:message:pins", payload => {
      if (!payload ||
          typeof payload.roomId !== "string" ||
          !Array.isArray(payload.pins) ||
          !activeRoom ||
          payload.roomId !== activeRoom.id) return;

      pinnedMessages = payload.pins;
      renderPinnedMessages();
      refreshMessagePinButtons();
    });

    socket.on("communication:message:read", payload => {
      if (
        !payload ||
        typeof payload.roomId !== "string" ||
        typeof payload.messageId !== "string" ||
        !Array.isArray(payload.receipts) ||
        !activeRoom ||
        payload.roomId !== activeRoom.id
      ) return;

      const article = messagesBox.querySelector(
        '.comm-message[data-message-id="' +
        CSS.escape(payload.messageId) + '"]'
      );

      if (article) {
        renderReadReceiptStatus(article, payload.receipts);
      }
    });

    socket.on("communication:message:reactions", payload => {
      if (!payload ||
          typeof payload.roomId !== "string" ||
          typeof payload.messageId !== "string" ||
          !Array.isArray(payload.reactions) ||
          !activeRoom ||
          payload.roomId !== activeRoom.id) return;

      const article = messagesBox.querySelector(
        '.comm-message[data-message-id="' +
        CSS.escape(payload.messageId) + '"]'
      );

      if (article) {
        updateReactionBar(article, payload.reactions);
      }
    });

    bindCallSocket();
  }


  const roomNames = {
    private: "የባለቤትና የሥራ አስኪያጅ ውይይት",
    sales: "የሽያጭ ውይይት",
    stock: "የክምችት ውይይት",
    finance: "የፋይናንስ ውይይት",
    orders: "የትዕዛዝ ውይይት",
    delivery: "የማድረስ ውይይት",
    management: "የአስተዳደር ውይይት"
  };

  const roomIcons = {
    private: "🔒", sales: "🛍️", stock: "📦", finance: "💰",
    orders: "🧾", delivery: "🚚", management: "🛡️"
  };

  const errorMessages = {
    COMMUNICATION_ACCESS_DENIED: "ይህን የግንኙነት ክፍል የመጠቀም ፈቃድ የለዎትም።",
    COMMUNICATION_ROOM_NOT_FOUND: "የተመረጠው የውይይት ክፍል አልተገኘም።",
    COMMUNICATION_MESSAGE_INVALID: "መልዕክቱ ባዶ ነው ወይም ከተፈቀደው ርዝመት በላይ ነው።",
    COMMUNICATION_MESSAGE_LIMIT_INVALID: "የመልዕክት ብዛት ገደብ ትክክል አይደለም።",
    COMMUNICATION_MESSAGE_CURSOR_INVALID: "የመልዕክት ገጽ መለያ ትክክል አይደለም።",
    COMMUNICATION_ROOM_OWNER_ONLY: "አዲስ የውይይት ክፍል መፍጠር የባለቤት ፈቃድ ብቻ ይፈልጋል።",
    COMMUNICATION_ROOM_NAME_INVALID: "እባክዎ ትክክለኛ የክፍል ስም ያስገቡ።",
    COMMUNICATION_ROOM_ALREADY_EXISTS: "ይህ የውይይት ክፍል አስቀድሞ አለ።",
    COMMUNICATION_REACTION_INVALID: "የመረጡት ምላሽ ትክክል አይደለም።",
    COMMUNICATION_MESSAGE_NOT_FOUND: "ይህ መልዕክት አልተገኘም።",
    COMMUNICATION_FEATURE_UNAVAILABLE: "ይህ ባህሪ አሁን አይገኝም።",
    COMMUNICATION_PIN_STATE_INVALID: "የልጥፍ ሁኔታው ትክክል አይደለም።",
    COMMUNICATION_FILE_TOO_LARGE: "ፋይሉ አልተቀበለም። የመረጡት ፋይል ከ50 MB በላይ ነው። እባክዎ ከ50 MB ያልበለጠ ፋይል ይምረጡ።",
    SHARED_FILE_TOO_LARGE: "ፋይሉ አልተቀበለም። የመረጡት ፋይል ከ50 MB በላይ ነው። እባክዎ ከ50 MB ያልበለጠ ፋይል ይምረጡ።"
  };

  function setStatus(message, isError) {
    statusBox.textContent = message;
    statusBox.classList.toggle("error", Boolean(isError));
  }

  function displayError(error) {
    const code = error && error.message;

    if (typeof code === "string" &&
        code.startsWith("SUPABASE_FILE_UPLOAD_FAILED:")) {
      const parts = code.split(":");
      const status = parts[1] || "unknown";
      const detail = parts.slice(2).join(":").slice(0, 240);
      return "የፋይል መጫን አልተሳካም። HTTP " +
        status + (detail ? " — " + detail : "");
    }

    return errorMessages[code] || "ጥያቄውን ማከናወን አልተቻለም። እባክዎ እንደገና ይሞክሩ።";
  }

    async function apiRequest(path, options) {
    const requestOptions = options || {};
    const requestHeaders = { ...((requestOptions && requestOptions.headers) || {}) };
    const isFormData = typeof FormData !== "undefined" &&
      requestOptions.body instanceof FormData;

    if (!isFormData && !requestHeaders["Content-Type"]) {
      requestHeaders["Content-Type"] = "application/json";
    }

    const response = await fetch(API + path, {
      ...requestOptions,
      headers: requestHeaders
    });

    let data;
    try {
      data = await response.json();
    } catch (_) {
      throw new Error("SERVER_RESPONSE_INVALID");
    }

    if (!response.ok || !data || data.success !== true) {
      throw new Error(data && data.error ? data.error : "SERVER_REQUEST_FAILED");
    }

    return data;
  }

  function communicationFileMimeType(file) {
    const ext = String(file?.name || "").toLowerCase().match(/\.[^.]+$/)?.[0] || "";
    const fallback = {
      ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
      ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4",
      ".mov": "video/quicktime", ".mkv": "video/x-matroska",
      ".3gp": "video/3gpp", ".webm": "video/webm", ".mp3": "audio/mpeg",
      ".m4a": "audio/mp4", ".aac": "audio/aac", ".amr": "audio/amr",
      ".ogg": "audio/ogg", ".wav": "audio/wav", ".pdf": "application/pdf",
      ".txt": "text/plain", ".csv": "text/csv", ".doc": "application/msword",
      ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ".xls": "application/vnd.ms-excel",
      ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ".ppt": "application/vnd.ms-powerpoint",
      ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    };
    return String(file?.type || fallback[ext] || "").toLowerCase().split(";")[0].trim();
  }

  async function uploadCommunicationAttachment(roomId, file) {
    if (!file || !Number.isSafeInteger(file.size) || file.size < 1) {
      throw new Error("COMMUNICATION_FILE_INVALID");
    }
    if (file.size > 50 * 1024 * 1024) {
      throw new Error("COMMUNICATION_FILE_TOO_LARGE");
    }

    const intent = await apiRequest(
      "/rooms/" + encodeURIComponent(roomId) + "/upload-url",
      {
        method: "POST",
        body: JSON.stringify({
          name: file.name,
          mimeType: communicationFileMimeType(file),
          size: file.size
        })
      }
    );

    if (!intent.signedUrl || !intent.uploadId) {
      throw new Error("COMMUNICATION_UPLOAD_URL_INVALID");
    }

    const response = await fetch(intent.signedUrl, {
      method: "PUT",
      headers: { "Content-Type": communicationFileMimeType(file) },
      body: file
    });

    if (!response.ok) {
      const responseText = await response.text().catch(() => "");
      let detail = responseText;

      try {
        const parsed = JSON.parse(responseText);
        detail = parsed.message || parsed.error || parsed.error_description || responseText;
      } catch (_) {}

      detail = String(detail || "No error details returned")
        .replace(/[\\r\\n\\t]+/g, " ")
        .slice(0, 240);

      throw new Error(
        "SUPABASE_FILE_UPLOAD_FAILED:" + response.status + ":" + detail
      );
    }

    return intent.uploadId;
  }

  function renderReadReceiptStatus(article, receipts) {
    if (!article || article.dataset.senderUid !== currentUid) return;

    const status = article.querySelector(".comm-message-read-status");
    if (!status) return;

    const othersRead = Array.isArray(receipts) &&
      receipts.some(receipt =>
        receipt &&
        typeof receipt.uid === "string" &&
        receipt.uid !== currentUid
      );

    status.textContent = othersRead ? "✓✓ ተነብቧል" : "✓ ተልኳል";
    status.classList.toggle("is-read", othersRead);
    status.setAttribute(
      "aria-label",
      othersRead ? "መልዕክቱ ተነብቧል" : "መልዕክቱ ተልኳል"
    );
  }

  async function loadReadReceiptsForMessage(roomId, messageId) {
    if (!roomId || !messageId || !currentUid) return;

    try {
      const result = await apiRequest(
        "/rooms/" + encodeURIComponent(roomId) +
        "/messages/" + encodeURIComponent(messageId) +
        "/read-receipts"
      );

      if (!activeRoom || activeRoom.id !== roomId) return;

      const article = messagesBox.querySelector(
        '.comm-message[data-message-id="' + CSS.escape(messageId) + '"]'
      );

      if (article) renderReadReceiptStatus(article, result.receipts);
    } catch (error) {
      console.warn("[COMMUNICATION_READ_RECEIPTS_LOAD_FAILED]", error.message);
    }
  }

  async function markMessageRead(article) {
    if (
      !article ||
      !activeRoom ||
      document.visibilityState !== "visible" ||
      !currentUid
    ) return;

    const roomId = activeRoom.id;
    const messageId = article.dataset.messageId;
    const senderUid = article.dataset.senderUid;

    if (
      !messageId ||
      !senderUid ||
      senderUid === currentUid
    ) return;

    const requestKey = roomId + ":" + messageId;
    if (readReceiptRequests.has(requestKey)) return;

    readReceiptRequests.add(requestKey);

    try {
      await apiRequest(
        "/rooms/" + encodeURIComponent(roomId) +
        "/messages/" + encodeURIComponent(messageId) + "/read",
        { method: "POST", body: JSON.stringify({}) }
      );
    } catch (error) {
      readReceiptRequests.delete(requestKey);
      console.warn("[COMMUNICATION_MESSAGE_READ_FAILED]", error.message);
    }
  }

  function observeMessagesForRead() {
    if (readReceiptObserver) {
      readReceiptObserver.disconnect();
      readReceiptObserver = null;
    }

    if (
      !activeRoom ||
      !currentUid ||
      document.visibilityState !== "visible" ||
      typeof IntersectionObserver !== "function"
    ) return;

    readReceiptObserver = new IntersectionObserver(entries => {
      if (document.visibilityState !== "visible" || !activeRoom) return;

      entries.forEach(entry => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
          void markMessageRead(entry.target);
        }
      });
    }, {
      root: messagesBox,
      threshold: [0.6]
    });

    messagesBox.querySelectorAll(".comm-message").forEach(article => {
      if (article.dataset.senderUid !== currentUid) {
        readReceiptObserver.observe(article);
      }
    });
  }

  function refreshOwnMessageReadStatuses(roomId, messages) {
    if (!currentUid || !Array.isArray(messages)) return;

    messages.forEach(message => {
      if (
        message &&
        message.senderUid === currentUid &&
        typeof message.id === "string"
      ) {
        void loadReadReceiptsForMessage(roomId, message.id);
      }
    });
  }

  function roomLabel(room) {
    return roomNames[room.id] || room.name || "የውይይት ክፍል";
  }

  function renderRooms() {
    roomList.replaceChildren();

    rooms.forEach(room => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "comm-room" + (activeRoom && activeRoom.id === room.id ? " active" : "");
      button.setAttribute("aria-pressed", String(Boolean(activeRoom && activeRoom.id === room.id)));

      const icon = document.createElement("span");
      icon.className = "comm-room-icon";
      icon.textContent = roomIcons[room.id] || "💬";

      const name = document.createElement("span");
      name.className = "comm-room-name";
      name.textContent = roomLabel(room);

      button.append(icon, name);
      button.addEventListener("click", () => selectRoom(room));
      roomList.appendChild(button);
    });

    createButton.hidden = currentRole !== "owner";
  }

  function formatCommunicationDate(value, missingLabel, invalidLabel) {
    if (!value) return missingLabel;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return invalidLabel;

    return new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h12",
      timeZone: "Africa/Addis_Ababa"
    }).format(date);
  }

  function formatDate(value) {
    return formatCommunicationDate(
      value,
      "ጊዜ አልተገለጸም",
      "ጊዜ አልተገለጸም"
    );
  }

  function roleLabel(role) {
    if (role === "owner") return "ባለቤት";
    if (role === "manager") return "ሥራ አስኪያጅ";
    return "ተጠቃሚ";
  }


  function setReplyTarget(message) {
    selectedReplyMessage = null;

    if (!replyPreview) return;

    replyPreview.replaceChildren();
    replyPreview.hidden = true;

    if (!message || !activeRoom ||
        typeof message.id !== "string" ||
        !message.id) return;

    selectedReplyMessage = {
      id: message.id,
      text: typeof message.text === "string"
        ? message.text.slice(0, 200)
        : "",
      senderRole: message.senderRole || "unknown"
    };

    const content = document.createElement("div");
    content.className = "comm-reply-preview-content";

    const heading = document.createElement("strong");
    heading.textContent =
      "↩ ለ" + roleLabel(message.senderRole) + " መልስ";

    const excerpt = document.createElement("span");
    excerpt.textContent =
      selectedReplyMessage.text ||
      (message.attachment && message.attachment.originalName
        ? "📎 " + message.attachment.originalName
        : "መልዕክት");

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "comm-reply-cancel";
    cancel.textContent = "✕";
    cancel.setAttribute("aria-label", "Reply ሰርዝ");
    cancel.addEventListener("click", () => {
      setReplyTarget(null);
    });

    content.append(heading, excerpt);
    replyPreview.append(content, cancel);
    replyPreview.hidden = false;

    if (messageInput && !messageInput.disabled) {
      messageInput.focus();
    }
  }

  const communicationReactionEmojis = [
    "👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉", "👀"
  ];

  function updateReactionBar(article, reactions) {
    if (!article) return;

    const bar = article.querySelector(".comm-reaction-bar");
    if (!bar) return;

    const totals = new Map(
      (Array.isArray(reactions) ? reactions : []).map(item => [
        item.emoji,
        item
      ])
    );

    bar.querySelectorAll("button[data-reaction]").forEach(button => {
      const emoji = button.dataset.reaction;
      const item = totals.get(emoji);
      const count = item ? Number(item.count || 0) : 0;

      button.textContent = count > 0 ? emoji + " " + count : emoji;
      button.classList.toggle(
        "comm-reaction-active",
        Boolean(item && item.reactedByMe)
      );
      button.setAttribute(
        "aria-pressed",
        String(Boolean(item && item.reactedByMe))
      );
      button.title = count > 0
        ? emoji + " (" + count + ")"
        : emoji;
    });
  }

  function createReactionBar(message) {
    const bar = document.createElement("div");
    bar.className = "comm-reaction-bar";
    bar.setAttribute("aria-label", "የመልዕክት ምላሾች");

    communicationReactionEmojis.forEach(emoji => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "comm-reaction-button";
      button.dataset.reaction = emoji;
      button.textContent = emoji;
      button.setAttribute("aria-label", emoji);
      button.setAttribute("aria-pressed", "false");

      button.addEventListener("click", async () => {
        if (!activeRoom || !message.id || button.disabled) return;

        bar.querySelectorAll("button").forEach(item => {
          item.disabled = true;
        });

        try {
          const result = await apiRequest(
            "/rooms/" + encodeURIComponent(message.roomId || activeRoom.id) +
            "/messages/" + encodeURIComponent(message.id) +
            "/reactions",
            {
              method: "POST",
              body: JSON.stringify({ emoji })
            }
          );

          updateReactionBar(
            bar.closest(".comm-message"),
            result.reactions
          );
        } catch (error) {
          setStatus(displayError(error), true);
        } finally {
          bar.querySelectorAll("button").forEach(item => {
            item.disabled = false;
          });
        }
      });

      bar.append(button);
    });

    return bar;
  }


  function renderPinnedMessages() {
    if (!pinnedMessagesBox) return;
    pinnedMessagesBox.replaceChildren();

    if (!pinnedMessages.length) {
      pinnedMessagesBox.hidden = true;
      return;
    }

    pinnedMessagesBox.hidden = false;
    const heading = document.createElement("div");
    heading.className = "comm-pinned-heading";
    heading.textContent = "📌 የተለጠፉ መልዕክቶች";

    const list = document.createElement("div");
    list.className = "comm-pinned-list";

    pinnedMessages.forEach(message => {
      const item = document.createElement("div");
      item.className = "comm-pinned-item";

      const content = document.createElement("div");
      content.className = "comm-pinned-content";

      const sender = document.createElement("strong");
      sender.textContent = roleLabel(message.senderRole);

      const excerpt = document.createElement("span");
      excerpt.textContent =
        typeof message.text === "string" && message.text
          ? message.text
          : (message.attachment && message.attachment.originalName
              ? "📎 " + message.attachment.originalName
              : "📎 የተያያዘ ፋይል");

      content.append(sender, excerpt);
      item.append(content);

      if (currentRole === "owner" || currentRole === "manager") {
        const unpin = document.createElement("button");
        unpin.type = "button";
        unpin.className = "comm-btn comm-btn-light comm-pinned-remove";
        unpin.textContent = "ከልጥፍ አንሳ";
        unpin.addEventListener("click", () =>
          setMessagePinned(message, false, unpin)
        );
        item.append(unpin);
      }

      list.append(item);
    });

    pinnedMessagesBox.append(heading, list);
  }

  async function loadPinnedMessages(roomId) {
    if (!roomId) return;

    try {
      const data = await apiRequest(
        "/rooms/" + encodeURIComponent(roomId) + "/pins"
      );

      if (!activeRoom || activeRoom.id !== roomId) return;

      pinnedMessages = Array.isArray(data.messages) ? data.messages : [];
      renderPinnedMessages();
      refreshMessagePinButtons();
    } catch (error) {
      if (activeRoom && activeRoom.id === roomId) {
        setStatus(displayError(error), true);
      }
    }
  }

  function refreshMessagePinButtons() {
    if (!messageActionMenu || !activeActionMessage) return;

    const pinAction = messageActionMenu.querySelector(
      '[data-message-action="pin"]'
    );
    if (!pinAction) return;

    const isPinned = pinnedMessages.some(
      item => item.id === activeActionMessage.id
    );

    pinAction.textContent = isPinned
      ? "📌 ከልጥፍ አንሳ"
      : "📌 ልጥፍ";
    pinAction.setAttribute("aria-label", pinAction.textContent);
  }

  async function setMessagePinned(message, pinned, button) {
    if (!message || !message.id || !message.roomId) return;
    if (button && button.disabled) return;
    if (!activeRoom || activeRoom.id !== message.roomId) return;

    if (button) button.disabled = true;

    try {
      await apiRequest(
        "/rooms/" + encodeURIComponent(message.roomId) +
        "/messages/" + encodeURIComponent(message.id) + "/pin",
        {
          method: "POST",
          body: JSON.stringify({ pinned })
        }
      );

      await loadPinnedMessages(message.roomId);

      setStatus(
        pinned
          ? "መልዕክቱ ተለጥፏል።"
          : "መልዕክቱ ከልጥፍ ተነስቷል።"
      );
    } catch (error) {
      setStatus(displayError(error), true);
    } finally {
      if (button) button.disabled = false;
    }
  }


  let messageActionMenu = null;
  let activeActionMessage = null;
  let activeActionTrigger = null;
  let messagePressTimer = null;
  let messagePressStart = null;
  let messagePressPointerId = null;

  function closeMessageActionMenu(returnFocus) {
    if (messagePressTimer) {
      clearTimeout(messagePressTimer);
      messagePressTimer = null;
    }

    messagePressStart = null;
    messagePressPointerId = null;

    if (!messageActionMenu || messageActionMenu.hidden) return;

    messageActionMenu.hidden = true;
    activeActionMessage = null;

    if (returnFocus && activeActionTrigger &&
        document.contains(activeActionTrigger)) {
      activeActionTrigger.focus();
    }
    activeActionTrigger = null;
  }

  function createMessageActionMenu() {
    if (messageActionMenu) return messageActionMenu;

    const menu = document.createElement("div");
    menu.id = "commMessageActionMenu";
    menu.className = "comm-message-action-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "የመልዕክት እርምጃዎች");
    menu.hidden = true;

    function addAction(action, label, callback) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "comm-message-action-item";
      button.dataset.messageAction = action;
      button.setAttribute("role", "menuitem");
      button.textContent = label;
      button.addEventListener("click", callback);
      menu.append(button);
      return button;
    }

    addAction("reply", "↩ መልስ", () => {
      const message = activeActionMessage;
      closeMessageActionMenu(false);
      if (message) setReplyTarget(message);
    });

    addAction("pin", "📌 ልጥፍ", async event => {
      const message = activeActionMessage;
      const button = event.currentTarget;
      if (!message || currentRole !== "owner" && currentRole !== "manager") return;

      const isPinned = pinnedMessages.some(
        item => item.id === message.id
      );

      button.disabled = true;
      await setMessagePinned(message, !isPinned, button);
      closeMessageActionMenu(false);
    });

    addAction("delete", "🗑 ወደ Trash ላክ", async event => {
      const message = activeActionMessage;
      const button = event.currentTarget;
      if (!message || currentRole !== "owner") return;

      await deleteMessageToTrash(message, button);
    });

    document.body.append(menu);
    messageActionMenu = menu;
    return menu;
  }

  function openMessageActionMenu(message, x, y, trigger) {
    if (!message || !message.id || !message.roomId) return;
    if (!activeRoom || activeRoom.id !== message.roomId) return;

    const menu = createMessageActionMenu();
    activeActionMessage = message;
    activeActionTrigger = trigger || null;

    const pinAction = menu.querySelector('[data-message-action="pin"]');
    const deleteAction = menu.querySelector('[data-message-action="delete"]');

    if (pinAction) {
      pinAction.hidden = !(
        currentRole === "owner" || currentRole === "manager"
      );
      pinAction.disabled = false;

      const isPinned = pinnedMessages.some(
        item => item.id === message.id
      );
      pinAction.textContent = isPinned
        ? "📌 ከልጥፍ አንሳ"
        : "📌 ልጥፍ";
    }

    if (deleteAction) {
      deleteAction.hidden = currentRole !== "owner";
      deleteAction.disabled = false;
    }

    menu.hidden = false;
    menu.style.left = "0px";
    menu.style.top = "0px";

    const rect = menu.getBoundingClientRect();
    const margin = 10;
    const left = Math.max(
      margin,
      Math.min(x, window.innerWidth - rect.width - margin)
    );
    const top = Math.max(
      margin,
      Math.min(y, window.innerHeight - rect.height - margin)
    );

    menu.style.left = left + "px";
    menu.style.top = top + "px";

    const firstAction = menu.querySelector("button:not(:disabled)");
    if (firstAction) firstAction.focus();
  }

  async function deleteMessageToTrash(message, button) {
    if (!message || !message.id || !message.roomId) return;
    if (currentRole !== "owner") return;
    if (!activeRoom || activeRoom.id !== message.roomId) return;
    if (button && button.disabled) return;

    if (!window.confirm(
      "ይህን መልዕክት ወደ Universal Trash መላክ ይፈልጋሉ?"
    )) return;

    if (button) button.disabled = true;

    try {
      await apiRequest(
        "/history/chat/" + encodeURIComponent(message.roomId) +
        "/" + encodeURIComponent(message.id),
        { method: "DELETE" }
      );

      pendingRealtimeMessages = pendingRealtimeMessages.filter(item =>
        !(item && item.roomId === message.roomId && item.id === message.id)
      );

      const visibleCopy = Array.from(
        messagesBox.querySelectorAll(".comm-message")
      ).find(item => item.dataset.messageId === message.id);

      if (visibleCopy) visibleCopy.remove();

      closeMessageActionMenu(false);
      await loadMessages(true);
      if (!messageHistoryPanel.hidden) await loadMessageHistory();
      setStatus("መልዕክቱ ወደ Universal Trash ተልኳል።");
    } catch (error) {
      if (button) button.disabled = false;
      setStatus(displayError(error), true);
    }
  }

  function isMessageInteractiveTarget(target) {
    return Boolean(target && target.closest(
      'button, a, input, textarea, select, video, audio, ' +
      '[role="button"], [role="slider"], [contenteditable="true"], ' +
      '.comm-message-action-menu'
    ));
  }

  function initializeMessageActionMenu() {
    createMessageActionMenu();

    messagesBox.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;

      const article = event.target.closest(".comm-message");
      if (!article || isMessageInteractiveTarget(event.target)) return;

      const messageId = article.dataset.messageId;
      if (!messageId) return;

      const message = messageCacheForAction(article);
      if (!message) return;

      if (messagePressTimer) clearTimeout(messagePressTimer);

      messagePressPointerId = event.pointerId;
      messagePressStart = {
        x: event.clientX,
        y: event.clientY,
        message,
        article
      };

      messagePressTimer = setTimeout(() => {
        if (!messagePressStart ||
            messagePressPointerId !== event.pointerId) return;

        const press = messagePressStart;
        openMessageActionMenu(
          press.message,
          press.x,
          press.y,
          press.article
        );

        messagePressTimer = null;
        messagePressStart = null;
        messagePressPointerId = null;
      }, 550);
    });

    document.addEventListener("pointermove", event => {
      if (!messagePressStart ||
          event.pointerId !== messagePressPointerId) return;

      const dx = event.clientX - messagePressStart.x;
      const dy = event.clientY - messagePressStart.y;

      if (Math.hypot(dx, dy) > 12 && messagePressTimer) {
        clearTimeout(messagePressTimer);
        messagePressTimer = null;
        messagePressStart = null;
        messagePressPointerId = null;
      }
    }, { passive: true });

    document.addEventListener("pointerup", event => {
      if (event.pointerId === messagePressPointerId) {
        if (messagePressTimer) clearTimeout(messagePressTimer);
        messagePressTimer = null;
        messagePressStart = null;
        messagePressPointerId = null;
      }
    });

    document.addEventListener("pointercancel", () => {
      if (messagePressTimer) clearTimeout(messagePressTimer);
      messagePressTimer = null;
      messagePressStart = null;
      messagePressPointerId = null;
    });

    messagesBox.addEventListener("contextmenu", event => {
      const article = event.target.closest(".comm-message");
      if (!article || isMessageInteractiveTarget(event.target)) return;

      const message = messageCacheForAction(article);
      if (!message) return;

      event.preventDefault();
      openMessageActionMenu(
        message,
        event.clientX,
        event.clientY,
        article
      );
    });

    messagesBox.addEventListener("keydown", event => {
      if (!(event.shiftKey && event.key === "F10")) return;

      const article = event.target.closest(".comm-message");
      if (!article) return;

      const message = messageCacheForAction(article);
      if (!message) return;

      event.preventDefault();
      const rect = article.getBoundingClientRect();
      openMessageActionMenu(
        message,
        rect.left + Math.min(rect.width / 2, 160),
        rect.bottom,
        article
      );
    });

    document.addEventListener("pointerdown", event => {
      if (messageActionMenu && !messageActionMenu.hidden &&
          !messageActionMenu.contains(event.target)) {
        closeMessageActionMenu(false);
      }
    });

    document.addEventListener("keydown", event => {
      if (event.key === "Escape" &&
          messageActionMenu && !messageActionMenu.hidden) {
        event.preventDefault();
        closeMessageActionMenu(true);
      }
    });

    messagesBox.addEventListener("scroll", () => {
      closeMessageActionMenu(false);
    }, { passive: true });

    window.addEventListener("resize", () => {
      closeMessageActionMenu(false);
    }, { passive: true });
  }

  function messageCacheForAction(article) {
    if (!article || !article.dataset.messageId) return null;

    const id = article.dataset.messageId;
    const roomId = activeRoom && activeRoom.id;
    const message = article._communicationMessage;

    if (!roomId || !message) return null;
    if (message.id !== id || message.roomId !== roomId) return null;

    // The cached message must match the visible card and active room.
    return message;
  }

  function makeMessage(message) {
    const article = document.createElement("article");
    article.className = "comm-message";
    article.tabIndex = 0;
    article.setAttribute("aria-haspopup", "menu");
    article._communicationMessage = message;
    if (message.senderRole === "owner") {
      article.classList.add("comm-message-owner");
    } else if (message.senderRole === "manager") {
      article.classList.add("comm-message-manager");
    }
    if (typeof message.id === "string") article.dataset.messageId = message.id;
    article.dataset.senderUid =
      typeof message.senderUid === "string" ? message.senderUid : "";

    const meta = document.createElement("div");
    meta.className = "comm-message-meta";
    const sender = document.createElement("span");
    sender.textContent = roleLabel(message.senderRole);
    const time = document.createElement("time");
    time.dateTime = message.createdAt || "";
    time.textContent = formatDate(message.createdAt);
    meta.append(sender, time);
    article.append(meta);

    if (message.senderUid && message.senderUid === currentUid) {
      const readStatus = document.createElement("span");
      readStatus.className = "comm-message-read-status";
      readStatus.textContent = "✓ ተልኳል";
      readStatus.setAttribute("aria-label", "መልዕክቱ ተልኳል");
      article.append(readStatus);
    }


    if (message.replyTo &&
        typeof message.replyTo === "object") {
      const quoted = document.createElement("div");
      quoted.className = "comm-message-reply";

      const quotedHeading = document.createElement("strong");
      quotedHeading.textContent =
        "↩ ለ" + roleLabel(message.replyTo.senderRole) + " የተሰጠ መልስ";

      const quotedText = document.createElement("span");
      quotedText.textContent =
        typeof message.replyTo.text === "string"
          ? message.replyTo.text
          : "መልዕክት";

      quoted.append(quotedHeading, quotedText);
      article.append(quoted);
    }

    const text = document.createElement("div");
    text.className = "comm-message-text";
    text.textContent = typeof message.text === "string" ? message.text : "";
    if (text.textContent) article.append(text);

    if (message.attachment && typeof message.attachment.originalName === "string") {
      const attachment = document.createElement("div");
      attachment.className = "comm-message-attachment";

      const mediaUrl = API + "/media/" + encodeURIComponent(message.roomId) +
        "/" + encodeURIComponent(message.id);
      const mime = String(message.attachment.mimeType || "").toLowerCase().split(";")[0];
      const filename = message.attachment.originalName;

      const link = document.createElement("a");
      link.href = mediaUrl;
      link.textContent = "📎 " + filename;
      link.rel = "noopener noreferrer";
      link.addEventListener("click", async event => {
        event.preventDefault();
        try {
          const response = await fetch(mediaUrl, { credentials: "same-origin" });
          if (!response.ok) throw new Error("COMMUNICATION_MEDIA_READ_FAILED");
          const objectUrl = URL.createObjectURL(await response.blob());
          mediaObjectUrls.add(objectUrl);
          const download = document.createElement("a");
          download.href = objectUrl;
          download.download = filename;
          document.body.appendChild(download);
          download.click();
          download.remove();
          window.setTimeout(() => {
            URL.revokeObjectURL(objectUrl);
            mediaObjectUrls.delete(objectUrl);
          }, 30000);
        } catch (error) {
          setStatus(displayError(error), true);
        }
      });

      attachment.append(link);

      const preview = document.createElement(
        mime.startsWith("image/") ? "img" :
        mime.startsWith("audio/") ? "audio" :
        mime.startsWith("video/") ? "video" :
        mime === "application/pdf" ? "iframe" : "span"
      );

      if (preview.tagName !== "SPAN") {
        preview.className = "comm-message-media";
        if (preview.tagName === "IMG") {
          preview.classList.add("comm-message-media-image");
          preview.alt = filename;
        } else if (preview.tagName === "AUDIO") {
          preview.controls = true;
          preview.preload = "metadata";
          preview.classList.add("comm-message-media-audio");
        } else if (preview.tagName === "VIDEO") {
          preview.controls = true;
          preview.playsInline = true;
          preview.preload = "metadata";
          preview.classList.add("comm-message-media-video");
        } else {
          preview.title = filename;
          preview.classList.add("comm-message-media-pdf");
        }

        let audioBlob = null;
        let waveform = null;
        const isDirectMedia =
          preview.tagName === "AUDIO" || preview.tagName === "VIDEO";

        const loadMedia = async () => {
          try {
            const response = await fetch(mediaUrl, { credentials: "same-origin" });
            if (!response.ok) throw new Error("COMMUNICATION_MEDIA_READ_FAILED");
            audioBlob = await response.blob();

            const objectUrl = URL.createObjectURL(audioBlob);
            mediaObjectUrls.add(objectUrl);
            preview.src = objectUrl;

            if (isDirectMedia) {
              preview.load();
            }

            if (preview.tagName === "AUDIO" && waveform) {
              void buildAudioWaveform(audioBlob, preview, waveform);
            }
          } catch (error) {
            if (!isDirectMedia) {
              preview.remove();
            }
            setStatus(displayError(error), true);
          }
        };

        void loadMedia();

        if (preview.tagName === "IMG") {
          preview.tabIndex = 0;
          preview.setAttribute("role", "button");
          preview.setAttribute("aria-label", "ፎቶውን በትልቅ ክፈት");
          preview.style.cursor = "zoom-in";
          const openImage = () => {
            if (preview.src) {
              openCommunicationMediaViewer(preview.src, mime, filename, false);
            }
          };
          preview.addEventListener("click", openImage);
          preview.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openImage();
            }
          });
        }


        if (preview.tagName === "AUDIO") {
          preview.controls = false;
          preview.preload = "metadata";
          preview.classList.add("comm-message-media-audio");
          preview.style.display = "none";

          const player = document.createElement("div");
          player.className = "comm-audio-player";

          const top = document.createElement("div");
          top.className = "comm-audio-player-top";

          const playButton = document.createElement("button");
          playButton.type = "button";
          playButton.className = "comm-audio-play";
          playButton.textContent = "▶ አጫውት";
          playButton.setAttribute("aria-label", "ድምፅ አጫውት");

          const time = document.createElement("span");
          time.className = "comm-audio-time";
          time.textContent = "0:00 / 0:00";

          top.append(playButton, time);

          const progress = document.createElement("input");
          progress.type = "range";
          progress.className = "comm-audio-progress";
          progress.min = "0";
          progress.max = "1000";
          progress.value = "0";
          progress.step = "1";
          progress.setAttribute("aria-label", "የድምፅ ሂደት");

          const bottom = document.createElement("div");
          bottom.className = "comm-audio-player-bottom";

          const backButton = document.createElement("button");
          backButton.type = "button";
          backButton.textContent = "⏪ 10s";
          backButton.setAttribute("aria-label", "10 ሰከንድ ወደኋላ");

          const forwardButton = document.createElement("button");
          forwardButton.type = "button";
          forwardButton.textContent = "10s ⏩";
          forwardButton.setAttribute("aria-label", "10 ሰከንድ ወደፊት");

          const volumeLabel = document.createElement("label");
          volumeLabel.className = "comm-audio-volume-label";
          volumeLabel.textContent = "ድምፅ";

          const volume = document.createElement("input");
          volume.type = "range";
          volume.className = "comm-audio-volume";
          volume.min = "0";
          volume.max = "1";
          volume.step = "0.05";
          volume.value = String(preview.volume);
          volume.setAttribute("aria-label", "የድምፅ መጠን");

          volumeLabel.append(volume);
          bottom.append(backButton, forwardButton, volumeLabel);

          const status = document.createElement("div");
          status.className = "comm-audio-status";
          status.setAttribute("role", "status");
          status.setAttribute("aria-live", "polite");
          status.textContent = "ድምፅ በመጫን ላይ...";

          player.append(top, progress, bottom, status);
          attachment.append(preview, player);

          const formatTime = seconds => {
            if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
            const value = Math.floor(seconds);
            const minutes = Math.floor(value / 60);
            const remainder = String(value % 60).padStart(2, "0");
            return `${minutes}:${remainder}`;
          };

          const updatePlayer = () => {
            const duration = preview.duration;
            const current = preview.currentTime || 0;
            const validDuration = Number.isFinite(duration) && duration > 0;

            time.textContent =
              `${formatTime(current)} / ${formatTime(duration)}`;

            progress.value = validDuration
              ? String(Math.round((current / duration) * 1000))
              : "0";

            progress.disabled = !validDuration;
          };

          playButton.addEventListener("click", async () => {
            if (preview.paused) {
              try {
                await preview.play();
                status.textContent = "";
              } catch (error) {
                status.textContent = "ድምፁን ማጫወት አልተቻለም። እንደገና ይሞክሩ።";
                status.classList.add("has-error");
              }
            } else {
              preview.pause();
            }
          });

          progress.addEventListener("input", () => {
            const duration = preview.duration;
            if (!Number.isFinite(duration) || duration <= 0) return;
            preview.currentTime =
              (Number(progress.value) / 1000) * duration;
          });

          backButton.addEventListener("click", () => {
            preview.currentTime = Math.max(0, preview.currentTime - 10);
          });

          forwardButton.addEventListener("click", () => {
            const duration = preview.duration;
            const next = preview.currentTime + 10;
            preview.currentTime = Number.isFinite(duration)
              ? Math.min(duration, next)
              : next;
          });

          volume.addEventListener("input", () => {
            preview.volume = Number(volume.value);
            preview.muted = preview.volume === 0;
          });

          preview.addEventListener("play", () => {
            playButton.textContent = "⏸ አቁም";
            playButton.setAttribute("aria-label", "ድምፅ አቁም");
            status.textContent = "";
            status.classList.remove("has-error");
          });

          preview.addEventListener("pause", () => {
            playButton.textContent = "▶ አጫውት";
            playButton.setAttribute("aria-label", "ድምፅ አጫውት");
          });

          preview.addEventListener("ended", () => {
            playButton.textContent = "▶ እንደገና";
            playButton.setAttribute("aria-label", "እንደገና አጫውት");
            updatePlayer();
          });

          ["timeupdate", "loadedmetadata", "durationchange", "canplay"].forEach(eventName => {
            preview.addEventListener(eventName, updatePlayer);
          });

          preview.addEventListener("loadedmetadata", () => {
            status.textContent = "";
          });

          preview.addEventListener("error", () => {
            status.textContent = "የድምፅ ፋይሉን መክፈት አልተቻለም።";
            status.classList.add("has-error");
            playButton.disabled = true;
          });

          updatePlayer();
        } else if (preview.tagName === "VIDEO") {
          const controls = document.createElement("div");
          controls.className = "comm-media-controls";
          const addVideoControl = (label, action) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.addEventListener("click", action);
            controls.append(button);
          };
          addVideoControl("🔉 ድምፅ −", () => {
            preview.volume = Math.max(0, preview.volume - 0.1);
          });
          addVideoControl("🔊 ድምፅ +", () => {
            preview.volume = Math.min(1, preview.volume + 0.1);
          });
          addVideoControl("⏹ አቁም", () => {
            preview.pause();
            preview.currentTime = 0;
          });
          attachment.append(preview, controls);
        } else {
          attachment.append(preview);
        }
      }

      article.append(attachment);
    }


    return article;
  }

  initializeMessageActionMenu();

  function showEmpty(message) {
    const empty = document.createElement("p");
    empty.className = "comm-empty";
    empty.textContent = message;
    messagesBox.replaceChildren(empty);
  }


  function clearSearchResults(clearQuery) {
    searchRequestVersion++;

    if (clearQuery && searchInput) searchInput.value = "";
    if (searchResults) searchResults.replaceChildren();
    if (searchStatus) searchStatus.textContent = "";

    const roomAvailable = Boolean(activeRoom);
    if (searchInput) searchInput.disabled = !roomAvailable;
    if (searchButton) searchButton.disabled = !roomAvailable;
    if (searchClearButton) {
      searchClearButton.disabled = !roomAvailable ||
        !(searchInput && searchInput.value.trim());
    }
  }

  function renderSearchResults(messages) {
    if (!searchResults) return;
    searchResults.replaceChildren();

    if (!messages.length) {
      const empty = document.createElement("p");
      empty.className = "comm-empty";
      empty.textContent = "ከዚህ ፍለጋ ጋር የሚዛመድ መልዕክት አልተገኘም።";
      searchResults.appendChild(empty);
      return;
    }

    messages.forEach(message => {
      const item = document.createElement("article");
      item.className = "comm-search-result";

      const heading = document.createElement("div");
      heading.className = "comm-search-result-heading";

      const sender = document.createElement("strong");
      sender.textContent = roleLabel(message.senderRole);

      const date = document.createElement("time");
      date.textContent = formatCommunicationDate(
        message.createdAt,
        "ጊዜ አልተመዘገበም",
        "ያልታወቀ ጊዜ"
      );

      heading.append(sender, date);

      const content = document.createElement("p");
      content.className = "comm-search-result-text";
      content.textContent = message.text || "";

      item.append(heading, content);

      if (message.attachment) {
        const attachmentName =
          typeof message.attachment === "string"
            ? message.attachment
            : message.attachment.originalName || message.attachment.name || message.attachment.fileName || "";

        if (attachmentName) {
          const attachment = document.createElement("small");
          attachment.textContent = "📎 " + attachmentName;
          item.appendChild(attachment);
        }
      }

      searchResults.appendChild(item);
    });
  }

  async function searchRoomMessages() {
    if (!activeRoom || !searchInput || !searchButton) return;

    const query = searchInput.value.trim();
    if (query.length < 2 || query.length > 100) {
      if (searchStatus) {
        searchStatus.textContent = "ፍለጋ ለማድረግ ከ2 እስከ 100 ፊደላት ያስገቡ።";
      }
      return;
    }

    const roomId = activeRoom.id;
    const requestVersion = ++searchRequestVersion;

    searchButton.disabled = true;
    if (searchClearButton) searchClearButton.disabled = false;
    if (searchStatus) searchStatus.textContent = "በመፈለግ ላይ…";
    searchResults.replaceChildren();

    try {
      const path = "/rooms/" + encodeURIComponent(roomId) +
        "/search?q=" + encodeURIComponent(query) + "&limit=20";
      const data = await apiRequest(path);

      if (requestVersion !== searchRequestVersion ||
          !activeRoom || activeRoom.id !== roomId) return;

      const messages = Array.isArray(data.messages) ? data.messages : [];
      renderSearchResults(messages);

      let status = messages.length
        ? messages.length + " የተገኙ መልዕክቶች።"
        : "የተገኘ መልዕክት የለም።";

      if (data.hasMoreToScan) {
        status += " የመፈለጊያ ገደቡ ስለደረሰ ሁሉም የቆዩ መልዕክቶች ላይታዩ ይችላሉ።";
      }

      searchStatus.textContent = status;
    } catch (error) {
      if (requestVersion !== searchRequestVersion ||
          !activeRoom || activeRoom.id !== roomId) return;

      searchStatus.textContent = displayError(error);
    } finally {
      if (requestVersion === searchRequestVersion &&
          activeRoom && activeRoom.id === roomId) {
        searchButton.disabled = false;
      }
    }
  }

  async function loadMessages(force = false) {
    if (!activeRoom) return;
    if (loadingMessages) {
      if (force) pendingMessagesReload = true;
      return;
    }

    const requestVersion = roomRequestVersion;
    loadingMessages = true;

    try {
      const path = "/rooms/" + encodeURIComponent(activeRoom.id) +
        "/messages?limit=" + PAGE_SIZE;

      const data = await apiRequest(path);
      if (requestVersion !== roomRequestVersion) return;

      const items = Array.isArray(data.messages) ?
        data.messages.slice(0, PAGE_SIZE) : [];

      messagesBox.replaceChildren();
      items.forEach(message => {
        messagesBox.appendChild(makeMessage(message));
      });

      // The main chat is a rolling 100-message window.
      // Older messages remain stored and are available in History.
      nextCursor = null;
      hasMore = false;
      const loadButton = $("commLoadOlder");
      if (loadButton) loadButton.remove();

      if (!items.length) {
        showEmpty("በዚህ ክፍል ውስጥ ገና መልዕክት የለም።");
      }

      messagesBox.scrollTop = 0;
      observeMessagesForRead();
      refreshOwnMessageReadStatuses(activeRoom.id, items);
      await loadPinnedMessages(activeRoom.id);
      setStatus("ውይይቱ ተጭኗል።");
    } catch (error) {
      if (requestVersion === roomRequestVersion) {
        setStatus(displayError(error), true);
        showEmpty("መልዕክቶችን መጫን አልተቻለም።");
      }
    } finally {
      if (requestVersion === roomRequestVersion) {
        loadingMessages = false;
        if (pendingMessagesReload) {
          pendingMessagesReload = false;
          void loadMessages(true);
        } else {
          flushPendingRealtimeMessages();
        }
      }
    }
  }

  async function selectRoom(room) {
    closeMessageActionMenu(false);
    roomRequestVersion++;
    loadingMessages = false;
    pendingMessagesReload = false;
    setReplyTarget(null);
    clearSelectedFileSelection();
    activeRoom = room;
    if (readReceiptObserver) {
      readReceiptObserver.disconnect();
      readReceiptObserver = null;
    }
    clearSearchResults(true);
    pinnedMessages = [];
    renderPinnedMessages();
    pendingRealtimeMessages = pendingRealtimeMessages.filter(
      message => message.roomId === room.id
    );
    syncSocketRoom(room.id);
    nextCursor = null;
    hasMore = false;
    $("commActiveRoomName").textContent = roomLabel(room);
    $("commActiveRoomType").textContent =
      room.type === "private" ? "የግል ውይይት" : "የጋራ ውይይት";

    messageInput.disabled = false;
    if (emojiToggle) emojiToggle.disabled = false;
    fileInput.disabled = false;
    const fileMenuToggle = $("commFileMenuToggle");
    if (fileMenuToggle) fileMenuToggle.disabled = false;
    sendButton.disabled = false;
    if (voiceRecordButton) voiceRecordButton.disabled = false;
    renderRooms();

    showEmpty("መልዕክቶች በመጫን ላይ…");
    await loadMessages();
  }



  function callHistoryDate(value) {
    return formatCommunicationDate(
      value,
      "ጊዜ አልተመዘገበም",
      "ያልታወቀ ጊዜ"
    );
  }

  function callHistoryDuration(value) {
    const seconds = Math.max(0, Math.floor(Number(value || 0) / 1000));
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  async function loadCallHistory() {
    if (currentRole !== "owner") {
      callHistoryPanel.hidden = true;
      return;
    }
    callHistoryPanel.hidden = false;
    callHistoryStatus.textContent = "ታሪኩ በመጫን ላይ…";
    callHistoryRefresh.disabled = true;
    try {
      const data = await apiRequest("/history/calls");
      const allCalls = Array.isArray(data.calls) ? data.calls : [];
      const filter = callHistoryFilter.value;
      const calls = allCalls.filter(call => {
        if (filter === "audio" || filter === "video") return call.mediaType === filter;
        if (filter === "missed") return call.status === "no_answer";
        if (filter === "incoming") return call.callerRole === "manager";
        if (filter === "outgoing") return call.callerRole === "owner";
        return true;
      });
      callHistoryList.replaceChildren();

      if (!calls.length) {
        const empty = document.createElement("p");
        empty.className = "comm-empty";
        empty.textContent = allCalls.length ?
          "ከተመረጠው ማጣሪያ ጋር የሚዛመድ ጥሪ የለም።" :
          "የተመዘገበ የጥሪ ታሪክ የለም።";
        callHistoryList.appendChild(empty);
      }

      calls.forEach(call => {
        const row = document.createElement("article");
        row.className = "comm-call-history-row";

        const details = document.createElement("div");
        details.className = "comm-call-history-meta";
        const title = document.createElement("strong");
        title.textContent = call.mediaType === "video" ? "🎥 ቪዲዮ ጥሪ" : "📞 ድምፅ ጥሪ";
        const info = document.createElement("div");
        info.textContent = "ቀን: " + callHistoryDate(call.startedAt) +
          " · ሁኔታ: " + String(call.status || "ያልታወቀ") +
          " · ቆይታ: " + callHistoryDuration(call.durationMs);
        details.append(title, info);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "comm-btn comm-btn-light";
        remove.textContent = "ወደ Trash ላክ";
        remove.addEventListener("click", async () => {
          if (!window.confirm("ይህን ጥሪ ወደ Universal Trash መላክ ይፈልጋሉ?")) return;
          remove.disabled = true;
          try {
            await apiRequest("/history/calls/" + encodeURIComponent(call.callId), { method: "DELETE" });
            await loadCallHistory();
            callHistoryStatus.textContent = "ጥሪው ወደ Universal Trash ተልኳል።";
          } catch (error) {
            callHistoryStatus.textContent = displayError(error);
            remove.disabled = false;
          }
        });
        row.append(details, remove);
        callHistoryList.appendChild(row);
      });
      callHistoryStatus.textContent = calls.length ?
        calls.length + " የጥሪ መዝገቦች" : "ታሪኩ ባዶ ነው።";
    } catch (error) {
      callHistoryList.replaceChildren();
      callHistoryStatus.textContent = displayError(error);
    } finally {
      callHistoryRefresh.disabled = false;
    }
  }

  function messageHistoryDate(value) {
    return formatCommunicationDate(
      value,
      "ጊዜ አልተመዘገበም",
      "ያልታወቀ ጊዜ"
    );
  }

  async function loadMessageHistory() {
    if (currentRole !== "owner") {
      messageHistoryPanel.hidden = true;
      return;
    }

    messageHistoryPanel.hidden = false;
    messageHistoryStatus.textContent = "የመልዕክት ታሪክ በመጫን ላይ…";
    messageHistoryRefresh.disabled = true;

    try {
      const data = await apiRequest("/history/chat");
      const messages = Array.isArray(data.messages) ? data.messages : [];
      messageHistoryList.replaceChildren();

      if (!messages.length) {
        const empty = document.createElement("p");
        empty.className = "comm-empty";
        empty.textContent = "የተመዘገበ የመልዕክት ታሪክ የለም።";
        messageHistoryList.appendChild(empty);
      }

      messages.forEach(message => {
        const row = document.createElement("article");
        row.className = "comm-call-history-row";

        const details = document.createElement("div");
        details.className = "comm-call-history-meta";

        const title = document.createElement("strong");
        title.textContent = String(message.senderRole || "ያልታወቀ ላኪ");

        const info = document.createElement("div");
        info.textContent = "ክፍል: " + String(message.roomId || "ያልታወቀ") +
          " · ቀን: " + messageHistoryDate(message.createdAt);

        const body = document.createElement("p");
        body.textContent = String(message.text || "");

        details.append(title, info, body);

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "comm-btn comm-btn-light";
        remove.textContent = "ወደ Trash ላክ";
        remove.addEventListener("click", async () => {
          if (!window.confirm("ይህን መልዕክት ወደ Universal Trash መላክ ይፈልጋሉ?")) return;
          remove.disabled = true;
          try {
            await apiRequest(
              "/history/chat/" + encodeURIComponent(message.roomId) +
              "/" + encodeURIComponent(message.id),
              { method: "DELETE" }
            );
            await loadMessageHistory();
            messageHistoryStatus.textContent = "መልዕክቱ ወደ Universal Trash ተልኳል።";
          } catch (error) {
            messageHistoryStatus.textContent = displayError(error);
            remove.disabled = false;
          }
        });

        row.append(details, remove);
        messageHistoryList.appendChild(row);
      });

      messageHistoryStatus.textContent = messages.length ?
        messages.length + " የመልዕክት መዝገቦች (ከፍተኛው 50)" :
        "ታሪኩ ባዶ ነው።";
    } catch (error) {
      messageHistoryList.replaceChildren();
      messageHistoryStatus.textContent = displayError(error);
    } finally {
      messageHistoryRefresh.disabled = false;
    }
  }


  function formatFileSize(value) {
    if (!Number.isFinite(value) || value < 0) return "መጠኑ አይታወቅም";
    if (value < 1024) return value + " B";
    if (value < 1048576) return (value / 1024).toFixed(1) + " KB";
    return (value / 1048576).toFixed(1) + " MB";
  }

  async function loadMediaFileHistory() {
    if (currentRole !== "owner") {
      mediaFileHistoryPanel.hidden = true;
      return;
    }
    mediaFileHistoryPanel.hidden = false;
    mediaFileHistoryStatus.textContent = "በመጫን ላይ…";
    mediaFileHistoryRefresh.disabled = true;

    try {
      const data = await apiRequest("/history/media-files");
      const files = Array.isArray(data.files) ? data.files : [];
      mediaFileHistoryList.replaceChildren();

      if (!files.length) {
        const empty = document.createElement("p");
        empty.className = "comm-empty";
        empty.textContent = "የተመዘገበ ሚዲያ ወይም ፋይል የለም።";
        mediaFileHistoryList.appendChild(empty);
      }

      files.forEach(file => {
        const row = document.createElement("article");
        row.className = "comm-call-history-row";
        const details = document.createElement("div");
        details.className = "comm-call-history-meta";
        const title = document.createElement("strong");
        title.textContent = String(file.originalName || "ያልታወቀ ፋይል");
        const info = document.createElement("div");
        info.textContent = String(file.mimeType || "ያልታወቀ") + " · " +
          formatFileSize(file.size) + " · " +
          String(file.senderRole || "ያልታወቀ ላኪ") + " · " +
          messageHistoryDate(file.createdAt);
        details.append(title, info);

        const actions = document.createElement("div");
        actions.className = "comm-call-history-actions";
        const download = document.createElement("button");
        download.type = "button";
        download.className = "comm-btn comm-btn-light";
        download.textContent = "አውርድ";
        download.addEventListener("click", async () => {
          download.disabled = true;
          try {
            const url = API + "/media/" + encodeURIComponent(file.roomId) +
              "/" + encodeURIComponent(file.id);
            const response = await fetch(url);
            if (!response.ok) throw new Error("COMMUNICATION_MEDIA_READ_FAILED");
            const blob = await response.blob();
            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = objectUrl;
            link.download = String(file.originalName || "file");
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
          } catch (error) {
            mediaFileHistoryStatus.textContent = displayError(error);
          } finally {
            download.disabled = false;
          }
        });

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "comm-btn comm-btn-light";
        remove.textContent = "ወደ Trash ላክ";
        remove.addEventListener("click", async () => {
          if (!window.confirm("ይህን ፋይል የያዘውን መልዕክት ወደ Universal Trash መላክ ይፈልጋሉ?")) return;
          remove.disabled = true;
          try {
            await apiRequest("/history/media-files/" +
              encodeURIComponent(file.roomId) + "/" +
              encodeURIComponent(file.id), { method: "DELETE" });
            await loadMediaFileHistory();
            mediaFileHistoryStatus.textContent =
              "መዝገቡ ወደ Universal Trash ተልኳል፤ መመለስ ይቻላል።";
          } catch (error) {
            mediaFileHistoryStatus.textContent = displayError(error);
            remove.disabled = false;
          }
        });
        actions.append(download, remove);
        row.append(details, actions);
        mediaFileHistoryList.appendChild(row);
      });

      mediaFileHistoryStatus.textContent = files.length
        ? files.length + " ፋይሎች · ከቅርብ " + data.scannedMessages +
          " መልዕክቶች ውስጥ ተፈልገዋል (ከፍተኛው 500)"
        : "በተመረመሩት " + data.scannedMessages + " መልዕክቶች ውስጥ ፋይል አልተገኘም።";
    } catch (error) {
      mediaFileHistoryList.replaceChildren();
      mediaFileHistoryStatus.textContent = displayError(error);
    } finally {
      mediaFileHistoryRefresh.disabled = false;
    }
  }

  async function initialize() {
    try {
      const session = await apiRequest("/session");

      const firebaseUser = window.yamAuth?.auth?.currentUser;
      if (!firebaseUser || firebaseUser.uid !== session.uid) {
        throw new Error("Communication authentication session mismatch");
      }

      if (!["owner", "manager"].includes(session.role)) {
        throw new Error("Communication access denied");
      }

      if (
        !window.yamAuth?.auth ||
        typeof window.yamAuth.onAuthStateChanged !== "function"
      ) {
        throw new Error("Communication Firebase Auth listener unavailable");
      }

      const privateAuthGeneration = ++privateSessionGeneration;

      privateAuthUnsubscribe = window.yamAuth.onAuthStateChanged(
        window.yamAuth.auth,
        user => {
          const currentUser = window.yamAuth.auth.currentUser;
          const currentUid = currentUser?.uid || null;

          console.info("[COMMUNICATION_AUTH_STATE]", {
            callbackUid: user?.uid || null,
            currentUid,
            sessionUid: session.uid,
            generation: privateSessionGeneration
          });

          // Only the current Firebase user is authoritative.
          if (currentUid !== session.uid) {
            console.error("[COMMUNICATION_AUTH_MISMATCH]");
            clearCommunicationSession();
            window.location.replace("login.html");
            return;
          }

          // Ignore a stale callback if the current Firebase session is valid.
          if (!user || user.uid !== session.uid) {
            console.warn("[COMMUNICATION_AUTH_STALE_CALLBACK_IGNORED]");
          }
        },
        error => {
          console.error("[COMMUNICATION_AUTH_STATE_FAILED]", error);
          clearCommunicationSession();
          window.location.replace("login.html");
        }
      );

      if (
        window.yamAuth.auth.currentUser?.uid !== session.uid ||
        privateAuthGeneration !== privateSessionGeneration
      ) {
        clearCommunicationSession();
        window.location.replace("login.html");
        return;
      }
      if (privateAuthGeneration !== privateSessionGeneration) return;
      currentUid = session.uid;
      currentRole = session.role;
      startCommunicationUnreadPolling();
      setupSharedFileCenter();
      $("commRoleLabel").textContent = roleLabel(currentRole);
      if (currentRole === "owner") {
        historyControls.hidden = false;
      } else {
        historyControls.hidden = true;
        callHistoryPanel.hidden = true;
        messageHistoryPanel.hidden = true;
        mediaFileHistoryPanel.hidden = true;
      }

      if (privateAuthGeneration !== privateSessionGeneration) return;

      connectRealtime();

      const roomData = await apiRequest("/rooms");
      if (privateAuthGeneration !== privateSessionGeneration) return;

      rooms = Array.isArray(roomData.rooms) ? roomData.rooms : [];
      renderRooms();

      if (!rooms.length) {
        showEmpty("የውይይት ክፍል አልተገኘም።");
        setStatus("የውይይት ክፍሎች የሉም።", true);
        return;
      }

      const privateRoom = rooms.find(room => room.id === "private");
      await selectRoom(privateRoom || rooms[0]);
      if (privateAuthGeneration !== privateSessionGeneration) return;

      setStatus("ከስርዓቱ ጋር ተገናኝተዋል።");
    } catch (error) {
      setStatus(displayError(error), true);
      showEmpty("የግንኙነት ማዕከሉን መክፈት አልተቻለም።");
    }
  }

  function toggleHistoryPanel(panel, loader) {
    if (currentRole !== "owner") return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) void loader();
  }

  callHistoryToggle.addEventListener("click", () => {
    toggleHistoryPanel(callHistoryPanel, loadCallHistory);
  });
  messageHistoryToggle.addEventListener("click", () => {
    toggleHistoryPanel(messageHistoryPanel, loadMessageHistory);
  });
  mediaHistoryToggle.addEventListener("click", () => {
    toggleHistoryPanel(mediaFileHistoryPanel, loadMediaFileHistory);
  });

  callHistoryRefresh.addEventListener("click", loadCallHistory);
  callHistoryFilter.addEventListener("change", loadCallHistory);
  messageHistoryRefresh.addEventListener("click", loadMessageHistory);
  mediaFileHistoryRefresh.addEventListener("click", loadMediaFileHistory);

  composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeRoom || sendButton.disabled) return;
    const sendingRoomId = activeRoom.id;
    const sendingRoomVersion = roomRequestVersion;
    const text = messageInput.value.trim();
    const selectedFile = fileInput.files && fileInput.files[0];
    const sendingReplyTo = selectedReplyMessage
      ? selectedReplyMessage.id
      : null;
    if (!text && !selectedFile) {
      setStatus("መልዕክት ወይም ፋይል ይምረጡ።", true);
      return;
    }

    if (selectedFile && selectedFile.size > 50 * 1024 * 1024) {
      setStatus("ፋይሉ አልተቀበለም። የመረጡት ፋይል ከ50 MB በላይ ነው። እባክዎ ከ50 MB ያልበለጠ ፋይል ይምረጡ።", true);
      return;
    }

    sendButton.disabled = true;
    messageInput.disabled = true;
    fileInput.disabled = true;
    setStatus("መልዕክቱ/ፋይሉ በመላክ ላይ…");

    try {
      let uploadId = null;
      if (selectedFile) {
        setStatus("ፋይሉ ወደ Supabase በመጫን ላይ…");
        uploadId = await uploadCommunicationAttachment(sendingRoomId, selectedFile);
      }

      await apiRequest("/rooms/" + encodeURIComponent(sendingRoomId) + "/messages", {
        method: "POST",
        body: JSON.stringify({
          text,
          ...(uploadId ? { uploadId } : {}),
          ...(sendingReplyTo ? { replyTo: sendingReplyTo } : {})
        })
      });

      if (sendingRoomVersion !== roomRequestVersion ||
          !activeRoom || activeRoom.id !== sendingRoomId) return;

      messageInput.value = "";
      setReplyTarget(null);
      clearSelectedFileSelection();
      await loadMessages();
      if (currentRole === "owner" && !messageHistoryPanel.hidden) {
        await loadMessageHistory();
      }

      if (sendingRoomVersion === roomRequestVersion &&
          activeRoom && activeRoom.id === sendingRoomId) {
        setStatus("መልዕክቱ ተልኳል።");
      }
    } catch (error) {
      if (sendingRoomVersion === roomRequestVersion &&
          activeRoom && activeRoom.id === sendingRoomId) {
        setStatus(displayError(error), true);
      }
    } finally {
      if (sendingRoomVersion === roomRequestVersion &&
          activeRoom && activeRoom.id === sendingRoomId) {
        messageInput.disabled = false;
        fileInput.disabled = false;
        sendButton.disabled = false;
        messageInput.focus();
      }
    }
  });

  updateNotificationToggle();
  if (notificationToggle) {
    notificationToggle.addEventListener("click", () => {
      communicationMuted = !communicationMuted;
      try { localStorage.setItem(COMM_MUTE_KEY, String(communicationMuted)); } catch (_) {}
      updateNotificationToggle();
      if (!communicationMuted) playCommunicationNotification();
    });
  }

  refreshButton.addEventListener("click", () => loadMessages());

  if (searchForm) {
    searchForm.addEventListener("submit", event => {
      event.preventDefault();
      searchRoomMessages();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (searchClearButton) {
        searchClearButton.disabled =
          !activeRoom || !searchInput.value.trim();
      }
    });
  }

  if (searchClearButton) {
    searchClearButton.addEventListener("click", () => {
      clearSearchResults(true);
    });
  }

  const fileMenuToggle = $("commFileMenuToggle");
  const fileMenu = $("commFileMenu");
  const selectedFileDisplay = $("commSelectedFile");

  if (fileMenuToggle && fileMenu) {
    fileMenuToggle.addEventListener("click", () => {
      if (fileMenuToggle.disabled) return;
      fileMenu.hidden = !fileMenu.hidden;
      fileMenuToggle.setAttribute("aria-expanded", String(!fileMenu.hidden));
    });

    fileMenu.querySelectorAll("[data-file-accept]").forEach(option => {
      option.addEventListener("click", () => {
        fileInput.accept = option.dataset.fileAccept;
        fileMenu.hidden = true;
        fileMenuToggle.setAttribute("aria-expanded", "false");
        fileInput.click();
      });
    });
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      clearSelectedFileSelection();
      return;
    }
    renderSelectedFile(file);
    setStatus("ፋይሉ ተዘጋጅቷል። ለመላክ «ላክ» ይጫኑ።");
  });

  createButton.addEventListener("click", () => {
    createForm.hidden = false;
    createInput.focus();
  });

  $("commCancelCreate").addEventListener("click", () => {
    createForm.reset();
    createForm.hidden = true;
  });

  createForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (currentRole !== "owner") return;

    const name = createInput.value.trim();
    if (!name) return;

    const submitButton = createForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    setStatus("አዲስ የውይይት ክፍል በመፍጠር ላይ…");

    try {
      const data = await apiRequest("/rooms", {
        method: "POST",
        body: JSON.stringify({ name })
      });

      if (data.room) {
        rooms.push(data.room);
        createForm.reset();
        createForm.hidden = true;
        renderRooms();
        await selectRoom(data.room);
        setStatus("አዲሱ የውይይት ክፍል ተፈጥሯል።");
      }
    } catch (error) {
      setStatus(displayError(error), true);
    } finally {
      submitButton.disabled = false;
    }
  });


  // Owner <-> Manager WebRTC calling. Media is requested only after a user click.
  let callId = null;
  let callDirection = null;
  let callMediaType = null;
  let localMedia = null;
  let peerConnection = null;
  let remoteMedia = null;
  let queuedIce = [];

  const callStatus = $("commCallStatus");
  const incomingCallBox = $("commIncomingCall");
  const incomingCallText = $("commIncomingText");
  const acceptCallButton = $("commAcceptCall");
  const rejectCallButton = $("commRejectCall");
  const audioCallButton = $("commAudioCall");
  const videoCallButton = $("commVideoCall");
  const hangupButton = $("commHangup");
  const callMediaBox = $("commCallMedia");
  const remoteVideo = $("commRemoteVideo");
  const localVideo = $("commLocalVideo");

  function callMessage(message) {
    if (callStatus) callStatus.textContent = message;
  }

  function setCallActive(active) {
    audioCallButton.disabled = active;
    videoCallButton.disabled = active;
    hangupButton.hidden = !active;
    callMediaBox.hidden = !active;
  }

  async function callAck(eventName, payload) {
    if (!socket || !socket.connected) throw new Error("የጥሪ ሰርቨር አልተገናኘም።");
    const result = await socket.timeout(10000).emitWithAck(eventName, payload);
    if (!result || result.success !== true) {
      throw new Error(result && result.error ? result.error : "የጥሪ ጥያቄው አልተሳካም።");
    }
    return result;
  }

  async function acquireCallMedia(type) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("ይህ Browser የMic/Camera ጥሪን አይደግፍም።");
    }
    return navigator.mediaDevices.getUserMedia({
      audio: true,
      video: type === "video"
    });
  }

  function showLocalMedia() {
    if (localMedia) {
      localVideo.srcObject = localMedia;
      localVideo.play().catch(() => {});
    }
  }

  function createCallPeer() {
    if (peerConnection) return peerConnection;

    peerConnection = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });

    remoteMedia = new MediaStream();
    remoteVideo.srcObject = remoteMedia;

    if (localMedia) {
      localMedia.getTracks().forEach(track => {
        peerConnection.addTrack(track, localMedia);
      });
    }

    peerConnection.ontrack = event => {
      event.streams[0]?.getTracks().forEach(track => remoteMedia.addTrack(track));
      remoteVideo.play().catch(() => {});
    };

    peerConnection.onicecandidate = event => {
      if (event.candidate && callId && socket && socket.connected) {
        socket.emit("communication:call:ice", {
          callId,
          signal: event.candidate.toJSON()
        });
      }
    };

    peerConnection.onconnectionstatechange = () => {
      if (!peerConnection) return;
      if (peerConnection.connectionState === "connected") {
        callMessage("ጥሪው ተገናኝቷል።");
      } else if (["failed", "disconnected"].includes(peerConnection.connectionState)) {
        callMessage("የጥሪ ግንኙነት ተቋርጧል። TURN ሰርቨር ሊያስፈልግ ይችላል።");
      }
    };

    return peerConnection;
  }

  async function sendCallSignal(eventName, signal) {
    await callAck(eventName, { callId, signal });
  }

  async function drainQueuedIce() {
    if (!peerConnection || !peerConnection.remoteDescription) return;
    const pending = queuedIce;
    queuedIce = [];
    for (const candidate of pending) {
      await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    }
  }

  async function handleCallOffer(payload) {
    if (!callId || payload.callId !== callId) return;
    try {
      const pc = createCallPeer();
      await pc.setRemoteDescription(new RTCSessionDescription(payload.signal));
      await drainQueuedIce();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await sendCallSignal("communication:call:answer", pc.localDescription);
      callMessage("የጥሪ መልስ ተልኳል፤ ግንኙነት በመጠበቅ ላይ።");
    } catch (error) {
      callMessage("የጥሪ ማገናኘት አልተሳካም። " + error.message);
    }
  }

  async function handleCallAnswer(payload) {
    if (!callId || payload.callId !== callId || !peerConnection) return;
    try {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(payload.signal));
      await drainQueuedIce();
    } catch (error) {
      callMessage("የጥሪ መልስ መቀበል አልተሳካም።");
    }
  }

  async function handleCallIce(payload) {
    if (!callId || payload.callId !== callId || !payload.signal) return;
    try {
      if (!peerConnection || !peerConnection.remoteDescription) {
        queuedIce.push(payload.signal);
      } else {
        await peerConnection.addIceCandidate(new RTCIceCandidate(payload.signal));
      }
    } catch (error) {
      console.warn("[COMMUNICATION_CALL_ICE_FAILED]", error.message);
    }
  }

  function resetCall(message) {
    if (localMedia) localMedia.getTracks().forEach(track => track.stop());
    if (peerConnection) peerConnection.close();
    localMedia = null;
    peerConnection = null;
    remoteMedia = null;
    queuedIce = [];
    callId = null;
    callDirection = null;
    callMediaType = null;
    localVideo.srcObject = null;
    remoteVideo.srcObject = null;
    incomingCallBox.hidden = true;
    setCallActive(false);
    callMessage(message || "ጥሪው ተዘግቷል።");
  }

  async function startOutgoingCall(type) {
    if (callId) return;
    if (!socket || !socket.connected) {
      callMessage("የጥሪ ሰርቨር አልተገናኘም።");
      return;
    }

    try {
      callMessage("የMic/Camera ፈቃድ በመጠየቅ ላይ…");
      localMedia = await acquireCallMedia(type);
      callDirection = "outgoing";
      callMediaType = type;
      showLocalMedia();

      const result = await callAck("communication:call:initiate", { mediaType: type });
      callId = result.callId;
      setCallActive(true);
      callMessage("ጥሪ ተጀምሯል፤ ሌላው ተጠቃሚ እስኪቀበል በመጠበቅ ላይ።");
    } catch (error) {
      resetCall("ጥሪ መጀመር አልተቻለም። " + error.message);
    }
  }

  async function acceptIncomingCall() {
    if (!callId || callDirection !== "incoming") return;
    try {
      callMessage("Mic/Camera በማዘጋጀት ላይ…");
      localMedia = await acquireCallMedia(callMediaType);
      showLocalMedia();
      createCallPeer();
      await callAck("communication:call:accept", { callId });
      incomingCallBox.hidden = true;
      setCallActive(true);
      callMessage("ጥሪውን ተቀብለዋል፤ በመገናኘት ላይ።");
    } catch (error) {
      if (callId && socket && socket.connected) {
        socket.emit("communication:call:reject", { callId });
      }
      resetCall("ጥሪውን መቀበል አልተቻለም። " + error.message);
    }
  }

  async function rejectIncomingCall() {
    if (!callId) return;
    const id = callId;
    try {
      await callAck("communication:call:reject", { callId: id });
    } catch (_) {}
    resetCall("ጥሪው ተከልክሏል።");
  }

  async function endActiveCall() {
    if (!callId) return;
    const id = callId;
    try {
      await callAck("communication:call:end", { callId: id });
    } catch (_) {}
    resetCall("ጥሪው ተዘግቷል።");
  }

  function bindCallSocket() {
    socket.on("communication:call:incoming", payload => {
      if (!payload || callId) return;
      callId = payload.callId;
      callDirection = "incoming";
      callMediaType = payload.mediaType;
      incomingCallText.textContent =
        (payload.callerRole === "owner" ? "የባለቤቱ" : "የሥራ አስኪያጁ") +
        (callMediaType === "video" ? " ቪዲዮ ጥሪ" : " ድምፅ ጥሪ") + " ገብቷል።";
      incomingCallBox.hidden = false;
      callMessage("ገቢ ጥሪ፤ ለመቀበል ወይም ለመከልከል ይምረጡ።");
    });

    socket.on("communication:call:accepted", async payload => {
      if (!callId || payload.callId !== callId || callDirection !== "outgoing") return;
      try {
        const pc = createCallPeer();
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await sendCallSignal("communication:call:offer", pc.localDescription);
        callMessage("ጥሪው ተቀባይነት አግኝቷል፤ በመገናኘት ላይ።");
      } catch (error) {
        callMessage("የጥሪ መጀመሪያ ማገናኘት አልተሳካም።");
        endActiveCall();
      }
    });

    socket.on("communication:call:rejected", payload => {
      if (callId && payload.callId === callId) resetCall("ጥሪው ተከልክሏል።");
    });
    socket.on("communication:call:ended", payload => {
      if (callId && payload.callId === callId) resetCall("ጥሪው ተጠናቋል።");
    });
    socket.on("communication:call:signal:offer", handleCallOffer);
    socket.on("communication:call:signal:answer", handleCallAnswer);
    socket.on("communication:call:signal:ice", handleCallIce);
    socket.on("disconnect", () => {
      if (callId) resetCall("የጥሪ ሰርቨር ግንኙነት ተቋርጧል።");
    });
  }

  audioCallButton.addEventListener("click", () => startOutgoingCall("audio"));
  videoCallButton.addEventListener("click", () => startOutgoingCall("video"));
  acceptCallButton.addEventListener("click", acceptIncomingCall);
  rejectCallButton.addEventListener("click", rejectIncomingCall);
  hangupButton.addEventListener("click", endActiveCall);




  const communicationEmojis = [
    "😀","😁","😂","🥰","😍","😘","😊","😉","😎","😭","😢","🙏",
    "❤️","💚","💛","💙","💜","💕","💯","👍","👎","👏","🙌","🤝",
    "🎉","🎂","🎁","🌹","🌸","🌺","🌻","⭐","✨","🔥","✅","❌",
    "📞","📷","🎵","🎶","💬","📎","🏆","🤗","🥳","😇","🤔","👌"
  ];

  if (emojiPicker && emojiToggle) {
    communicationEmojis.forEach(emoji => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = emoji;
      button.setAttribute("aria-label", emoji);
      button.addEventListener("click", () => {
        const start = messageInput.selectionStart ?? messageInput.value.length;
        const end = messageInput.selectionEnd ?? start;
        const next = messageInput.value.slice(0, start) + emoji +
          messageInput.value.slice(end);
        if (next.length > 4000) return;
        messageInput.value = next;
        messageInput.focus();
        messageInput.setSelectionRange(start + emoji.length, start + emoji.length);
      });
      emojiPicker.append(button);
    });

    emojiToggle.addEventListener("click", () => {
      emojiPicker.hidden = !emojiPicker.hidden;
    });
  }

  function stopRecorderTracks() {
    if (recorderStream) {
      recorderStream.getTracks().forEach(track => track.stop());
      recorderStream = null;
    }
  }

  async function startVoiceRecording() {
    if (!activeRoom || activeRecorder || !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function" ||
        typeof MediaRecorder === "undefined") {
      setStatus("ይህ ስልክ የድምፅ ቀረጻን አይደግፍም ወይም Microphone አልተፈቀደም።", true);
      return;
    }

    const recordingRoomId = activeRoom.id;

    try {
      recorderStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      console.info("[VOICE-DIAG] Microphone access granted", {
        trackCount: recorderStream.getAudioTracks().length,
        tracks: recorderStream.getAudioTracks().map(track => ({
          label: track.label,
          enabled: track.enabled,
          muted: track.muted,
          readyState: track.readyState
        }))
      });

      recorderStream.getAudioTracks().forEach(track => {
        track.addEventListener("ended", () => {
          console.error("[VOICE-DIAG] Microphone track ended");
        });
        track.addEventListener("mute", () => {
          console.warn("[VOICE-DIAG] Microphone track muted");
        });
        track.addEventListener("unmute", () => {
          console.info("[VOICE-DIAG] Microphone track unmuted");
        });
      });


      // Do not start recording if the user released/cancelled while
      // the browser was still waiting for microphone permission.
      if (!voicePressActive || voicePressCancelled ||
          !activeRoom || activeRoom.id !== recordingRoomId) {
        stopRecorderTracks();
        voicePressActive = false;
        voicePressCancelled = false;
        recorderStopping = false;
        voiceRecordButton.classList.remove("comm-voice-recording");
        voiceRecordButton.textContent = "ድምፅ ቅረጽ";
        return;
      }

      const candidates = [
        { mime: "audio/webm;codecs=opus", ext: "webm" },
        { mime: "audio/webm", ext: "webm" },
        { mime: "audio/mp4", ext: "m4a" },
        { mime: "audio/ogg;codecs=opus", ext: "ogg" }
      ];
      const selected = candidates.find(item =>
        !MediaRecorder.isTypeSupported ||
        MediaRecorder.isTypeSupported(item.mime)
      );
      const options = selected ? { mimeType: selected.mime } : undefined;
      activeRecorder = new MediaRecorder(recorderStream, options);
      activeRecorder.addEventListener("start", () => {
        console.info("[VOICE-DIAG] MediaRecorder started", {
          state: activeRecorder && activeRecorder.state,
          mimeType: activeRecorder && activeRecorder.mimeType
        });
      });

      activeRecorder.addEventListener("error", event => {
        const error = event.error;
        console.error("[VOICE-DIAG] MediaRecorder error", {
          name: error && error.name,
          message: error && error.message,
          state: activeRecorder && activeRecorder.state
        });
      });

      recorderChunks = [];
      recorderStopping = false;

      activeRecorder.addEventListener("dataavailable", event => {
        if (event.data && event.data.size) recorderChunks.push(event.data);
      });

      activeRecorder.addEventListener("stop", async () => {
        const recorder = activeRecorder;
        activeRecorder = null;
        stopRecorderTracks();
        voiceRecordButton.classList.remove("comm-voice-recording");
        voiceRecordButton.textContent = "ድምፅ ቅረጽ";

        const discardRecording = recorderStopping || voicePressCancelled;
        recorderStopping = false;
        voicePressActive = false;
        voicePressCancelled = false;

        if (discardRecording || !recorderChunks.length) {
          recorderChunks = [];
          return;
        }

        const mimeType = recorder.mimeType || (selected && selected.mime) || "audio/webm";
        const ext = mimeType.startsWith("audio/mp4") ? "m4a" :
          mimeType.startsWith("audio/ogg") ? "ogg" : "webm";
        const blob = new Blob(recorderChunks, { type: mimeType });
        recorderChunks = [];

        if (!blob.size) {
          setStatus("የተቀረጸው ድምፅ ባዶ ነው።", true);
          return;
        }
        if (blob.size > 50 * 1024 * 1024) {
          setStatus("የድምፅ ፋይሉ አልተቀበለም። መጠኑ ከ50 MB በላይ ነው። እባክዎ ከ50 MB ያልበለጠ ድምፅ ይምረጡ ወይም ይቅረጹ።", true);
          return;
        }

        const roomId = activeRoom && activeRoom.id;
        if (!roomId) return;

        const voiceFile = new File(
      [blob],
      "voice-" + Date.now() + "." + ext,
      { type: mimeType }
    );

    voiceRecordButton.disabled = true;
    setStatus("የተቀረጸው ድምፅ ወደ Supabase በመጫን ላይ…");
    try {
      const uploadId = await uploadCommunicationAttachment(roomId, voiceFile);
      await apiRequest("/rooms/" + encodeURIComponent(roomId) + "/messages", {
        method: "POST",
        body: JSON.stringify({ text: "", uploadId })
      });
          if (activeRoom && activeRoom.id === roomId) {
            await loadMessages();
            if (currentRole === "owner" && !messageHistoryPanel.hidden) {
              await loadMessageHistory();
            }
            setStatus("የድምፅ መልዕክቱ ተልኳል።");
          }
        } catch (error) {
          setStatus(displayError(error), true);
        } finally {
          voiceRecordButton.disabled = !activeRoom;
        }
      });

      activeRecorder.start();
      voiceRecordButton.classList.add("comm-voice-recording");
      voiceRecordButton.textContent = "ቀረጻን አቁም እና ላክ";
      setStatus("ድምፅ እየቀረጹ ነው፤ እንደገና ይንኩ ለማቆም እና ለመላክ።");
    } catch (error) {
      console.error("[VOICE-DIAG] Recorder startup failed", {
        name: error && error.name,
        message: error && error.message,
        secureContext: window.isSecureContext,
        mediaDevicesAvailable: !!navigator.mediaDevices
      });

      stopRecorderTracks();
      activeRecorder = null;
      voiceRecordButton.classList.remove("comm-voice-recording");
      voiceRecordButton.textContent = "ድምፅ ቅረጽ";
      voicePressActive = false;
      voicePressCancelled = false;
      recorderStopping = false;
      setStatus("Microphone መክፈት አልተቻለም። HTTPS እና Microphone Permission ያረጋግጡ።", true);
    }
  }

  function finishVoiceRecording(discard = false) {
    voicePressActive = false;
    voicePressCancelled = !!discard;
    recorderStopping = !!discard;

    if (!activeRecorder || activeRecorder.state === "inactive") return;

    try {
      activeRecorder.stop();
    } catch (_) {
      stopRecorderTracks();
      activeRecorder = null;
      recorderChunks = [];
      recorderStopping = false;
      voicePressCancelled = false;
    }
  }

  if (voiceRecordButton) {
    voiceRecordButton.addEventListener("click", () => {
      if (voiceRecordButton.disabled) return;

      if (activeRecorder && activeRecorder.state !== "inactive") {
        finishVoiceRecording(false);
        setStatus("የተቀረጸው ድምፅ በማዘጋጀት እና በመላክ ላይ…");
        return;
      }

      if (voicePressActive) {
        voicePressActive = false;
        voicePressCancelled = true;
        recorderStopping = true;
        setStatus("የድምፅ ቀረጻው ተሰርዟል።");
        return;
      }

      voicePressActive = true;
      voicePressCancelled = false;
      recorderStopping = false;
      void startVoiceRecording();
    });

    voiceRecordButton.addEventListener("contextmenu", event => event.preventDefault());
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      observeMessagesForRead();
    } else if (readReceiptObserver) {
      readReceiptObserver.disconnect();
      readReceiptObserver = null;
    }
  });

  window.addEventListener("pagehide", () => {
    closeCommunicationMediaViewer();
    stopRecorderTracks();
    mediaObjectUrls.forEach(url => URL.revokeObjectURL(url));
    mediaObjectUrls.clear();
  });


  const sharedFilesPanel = $("commSharedFilesPanel");
  const sharedFilesInput = $("commSharedFilesInput");
  const sharedFilesUpload = $("commSharedFilesUpload");
  const sharedFilesList = $("commSharedFilesList");
  const sharedFilesStatus = $("commSharedFilesStatus");

  function sharedFilesMessage(message, isError = false) {
    if (!sharedFilesStatus) return;
    sharedFilesStatus.textContent = message;
    sharedFilesStatus.classList.toggle("error", !!isError);
  }

  async function sharedFilesRequest(path, options = {}) {
    const response = await fetch("/api/shared-files" + path, {
      ...options,
      credentials: "same-origin"
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success !== true) {
      const errorCode = data?.error || "SHARED_FILE_REQUEST_FAILED";
      if (errorCode === "SHARED_FILE_SIZE_INVALID" || errorCode === "LIMIT_FILE_SIZE") {
        throw new Error("SHARED_FILE_TOO_LARGE");
      }
      throw new Error(errorCode);
    }
    return data;
  }

  function sharedFilesDate(value) {
    if (!value) return "—";
    let date;
    if (typeof value === "object" && value._seconds) {
      date = new Date(value._seconds * 1000);
    } else if (typeof value === "object" && value.seconds) {
      date = new Date(value.seconds * 1000);
    } else {
      date = new Date(value);
    }
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("am-ET", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  }

  function sharedFilesElement(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }

  function renderSharedFiles(items) {
    if (!sharedFilesList) return;
    sharedFilesList.replaceChildren();

    if (!Array.isArray(items) || !items.length) {
      sharedFilesList.append(
        sharedFilesElement("p", "comm-empty", "ገና ምንም የተጋሩ ፋይሎች የሉም።")
      );
      return;
    }

    items.forEach(item => {
      const card = sharedFilesElement("article", "comm-shared-file-card");
      const info = sharedFilesElement("div", "comm-shared-file-info");
      info.append(
        sharedFilesElement("strong", "", item.name || "ፋይል"),
        sharedFilesElement("small", "",
          `${item.mimeType || "ፋይል"} · ${((Number(item.size) || 0) / 1024 / 1024).toFixed(2)} MB`
        ),
        sharedFilesElement("small", "", `የተጫነበት፦ ${sharedFilesDate(item.createdAt)}`)
      );

      const actions = sharedFilesElement("div", "comm-shared-file-actions");
      const mime = String(item.mimeType || "").toLowerCase().split(";")[0];
      if (mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/")) {
        const preview = sharedFilesElement(
          "button", "comm-btn comm-btn-light",
          mime.startsWith("image/") ? "🖼 ፎቶ ክፈት" : "▶ አጫውት"
        );
        preview.type = "button";
        preview.addEventListener("click", () => previewSharedFile(item));
        actions.append(preview);
      }

      const download = sharedFilesElement("button", "comm-btn comm-btn-light", "⬇ አውርድ");
      download.type = "button";
      download.addEventListener("click", () => downloadSharedFile(item));

      const rename = sharedFilesElement("button", "comm-btn comm-btn-light", "✏️ ስም ቀይር");
      rename.type = "button";
      rename.addEventListener("click", () => renameSharedFile(item));

      actions.append(download, rename);

      if (currentRole === "owner") {
        const remove = sharedFilesElement("button", "comm-btn comm-btn-light", "🗑️ ሰርዝ");
        remove.type = "button";
        remove.addEventListener("click", () => deleteSharedFile(item));
        actions.append(remove);
      }
      card.append(info, actions);
      sharedFilesList.append(card);
    });
  }

  async function loadSharedFiles() {
    if (!sharedFilesPanel || !["owner", "manager"].includes(currentRole)) return;
    sharedFilesMessage("ፋይሎች በመጫን ላይ…");
    try {
      const data = await sharedFilesRequest("");
      renderSharedFiles(data.items);
      sharedFilesMessage("የፋይል ዝርዝር ተዘምኗል።");
    } catch (error) {
      sharedFilesMessage("ፋይሎችን ማምጣት አልተቻለም። " + error.message, true);
    }
  }

  async function previewSharedFile(item) {
    try {
      const response = await fetch(
        "/api/shared-files/" + encodeURIComponent(item.id) + "/download",
        { credentials: "same-origin" }
      );
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "SHARED_FILE_PREVIEW_FAILED");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const mime = String(item.mimeType || blob.type || "").toLowerCase().split(";")[0];
      if (!mime.startsWith("image/") && !mime.startsWith("audio/") && !mime.startsWith("video/")) {
        URL.revokeObjectURL(url);
        throw new Error("UNSUPPORTED_MEDIA_PREVIEW");
      }
      openCommunicationMediaViewer(url, mime, item.name || "Media", true);
    } catch (error) {
      sharedFilesMessage("ፋይሉን ማሳየት/ማጫወት አልተቻለም። " + error.message, true);
    }
  }

  async function downloadSharedFile(item) {
    try {
      const response = await fetch(
        "/api/shared-files/" + encodeURIComponent(item.id) + "/download",
        { credentials: "same-origin" }
      );
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "SHARED_FILE_DOWNLOAD_FAILED");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = item.name || "file";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      sharedFilesMessage("ፋይሉን ማውረድ አልተቻለም። " + error.message, true);
    }
  }

  async function renameSharedFile(item) {
    const name = window.prompt("አዲስ የፋይል ስም ያስገቡ፦", item.name || "");
    if (name === null) return;
    try {
      await sharedFilesRequest("/" + encodeURIComponent(item.id) + "/rename", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      });
      sharedFilesMessage("የፋይሉ ስም ተቀይሯል።");
      await loadSharedFiles();
    } catch (error) {
      sharedFilesMessage("ስሙን መቀየር አልተቻለም። " + error.message, true);
    }
  }

  async function deleteSharedFile(item) {
    if (!window.confirm(`«${item.name || "ፋይል"}» መሰረዝ ይፈልጋሉ?`)) return;
    try {
      await sharedFilesRequest("/" + encodeURIComponent(item.id), {
        method: "DELETE"
      });
      sharedFilesMessage("ፋይሉ ተሰርዟል።");
      await loadSharedFiles();
    } catch (error) {
      sharedFilesMessage("ፋይሉን መሰረዝ አልተቻለም። " + error.message, true);
    }
  }

  function setupSharedFileCenter() {
    if (!sharedFilesPanel) return;
    const allowed = currentRole === "owner" || currentRole === "manager";
    sharedFilesPanel.hidden = !allowed;
    if (!allowed) return;

    $("commSharedFilesRefresh")?.addEventListener("click", async () => {
      await loadSharedFiles();
    });


    sharedFilesUpload?.addEventListener("click", async () => {
    const file = sharedFilesInput?.files?.[0];
    if (!file) {
      sharedFilesMessage("እባክዎ መጀመሪያ ፋይል ይምረጡ።", true);
      return;
    }
    if (file.size < 1) {
      sharedFilesMessage("የመረጡት ፋይል ባዶ ነው። እባክዎ ይዘት ያለው ፋይል ይምረጡ።", true);
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      sharedFilesMessage("ፋይሉ አልተቀበለም። የመረጡት ፋይል ከ50 MB በላይ ነው። እባክዎ ከ50 MB ያልበለጠ ፋይል ይምረጡ።", true);
      return;
    }

    sharedFilesUpload.disabled = true;
    sharedFilesMessage("የፋይል መጫኛ ፈቃድ በማዘጋጀት ላይ…");

    try {
      const intentData = await sharedFilesRequest("/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          mimeType: communicationFileMimeType(file),
          size: file.size
        })
      });

      const upload = intentData.upload;
      if (!upload?.signedUrl || !upload?.uploadId) {
        throw new Error("SHARED_FILE_UPLOAD_URL_INVALID");
      }

      sharedFilesMessage("ፋይሉ በSupabase ላይ በቀጥታ በመጫን ላይ…");

      const uploadResponse = await fetch(upload.signedUrl, {
        method: "PUT",
        headers: { "Content-Type": communicationFileMimeType(file) },
        body: file
      });

      if (!uploadResponse.ok) {
        throw new Error("SUPABASE_FILE_UPLOAD_FAILED");
      }

      sharedFilesMessage("ፋይሉ ተጭኗል፤ በስርዓቱ ላይ በመመዝገብ ላይ…");

      await sharedFilesRequest(
        "/" + encodeURIComponent(upload.uploadId) + "/finalize",
        { method: "POST" }
      );

      sharedFilesInput.value = "";
      sharedFilesMessage("ፋይሉ በተሳካ ሁኔታ ተጭኗል።");
      await loadSharedFiles();
    } catch (error) {
      sharedFilesMessage("ፋይሉን መጫን አልተቻለም። " + error.message, true);
    } finally {
      sharedFilesUpload.disabled = false;
    }
  });

  void loadSharedFiles();
  }

  initialize();
})();
