"use strict";

(function () {
  const API = "/api/communication";
  const PAGE_SIZE = 50;

  const $ = id => document.getElementById(id);
  const roomList = $("commRoomList");
  const messagesBox = $("commMessages");
  const statusBox = $("commStatus");
  const e2eeStatusBox = $("commE2eeStatus");
  const composer = $("commComposer");
  const messageInput = $("commMessageInput");
  const fileInput = $("commFileInput");
  const sendButton = $("commSend");
  const refreshButton = $("commRefresh");
  const createButton = $("commShowCreate");
  const createForm = $("commCreateForm");
  const createInput = $("commNewRoomName");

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
  let rooms = [];
  let activeRoom = null;
  let nextCursor = null;
  let hasMore = false;
  let loadingMessages = false;
  let roomRequestVersion = 0;

  const SOCKET_ORIGIN = "https://yamgiftet-ai-v2-backend.onrender.com";
  let socket = null;
  let joinedRoomId = null;
  let roomSyncChain = Promise.resolve();
  let pendingRealtimeMessages = [];
  let privatePeerUid = null;
  let privateE2EEClient = null;
  let privateE2EEMessages = [];
  let privateRelayState = null;
  let privatePendingOutgoing = null;
  let privateAuthUnsubscribe = null;
  let privateSessionGeneration = 0;

  function clearPrivateE2EESession() {
    privateSessionGeneration++;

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

    const wasPrivateRoom = Boolean(activeRoom && activeRoom.id === "private");
    roomRequestVersion++;
    activeRoom = null;
    rooms = [];
    nextCursor = null;
    hasMore = false;
    loadingMessages = false;
    messagesBox.replaceChildren();
    roomList.replaceChildren();
    messageInput.value = "";
    messageInput.disabled = true;
    fileInput.disabled = true;
    sendButton.disabled = true;

    const client = privateE2EEClient;
    privateE2EEClient = null;
    privatePeerUid = null;
    privateE2EEMessages = [];
    privateRelayState = null;
    privatePendingOutgoing = null;

    if (wasPrivateRoom) {
      messagesBox.replaceChildren();
      messageInput.value = "";
      messageInput.disabled = true;
      fileInput.disabled = true;
      sendButton.disabled = true;
      showEmpty("🔒 የግል ውይይት ተዘግቷል።");
    }

    e2eeStatusBox.textContent =
      "የመግቢያ ሁኔታ ተቋርጧል፤ Private Chat ተዘግቷል።";
    e2eeStatusBox.setAttribute("data-e2ee-state", "unavailable");

    if (client && typeof client.close === "function") {
      Promise.resolve(client.close()).catch(error => {
        console.warn("[COMMUNICATION_E2EE_CLOSE_FAILED]", error);
      });
    }
  }

  function updatePrivateE2EERelayStatus(state) {
    if (!state || typeof state.state !== "string") return;

    privateRelayState = state.state;

    const labels = {
      connected: "Relay ተገናኝቷል",
      connecting: "Relay እየተገናኘ ነው",
      reconnecting: "Relay እንደገና እየተገናኘ ነው",
      stopped: "Relay ተቋርጧል"
    };

    const relayLabel = labels[state.state] || "Relay ሁኔታ አልታወቀም";

    e2eeStatusBox.textContent =
      relayLabel +
      "፤ የመልዕክት ምስጠራ ግን ገና አልተረጋገጠም። Private Chat ዝግ ነው።";

    e2eeStatusBox.setAttribute("data-e2ee-state", "unverified");
  }

  function appendPrivateMessageToView(message) {
    if (!activeRoom || activeRoom.id !== "private") return;

    const exists = Array.from(messagesBox.querySelectorAll(".comm-message"))
      .some(element => element.dataset.messageId === message.id);
    if (exists) return;

    const empty = messagesBox.querySelector(".comm-empty");
    if (empty) empty.remove();

    messagesBox.appendChild(makeMessage(message));
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  async function loadPrivateE2EEHistory(requestVersion) {
    if (!privateE2EEClient ||
        typeof privateE2EEClient.listHistory !== "function") {
      showEmpty("🔒 የተመሰጠረ የግል ታሪክ አልተገኘም።");
      return;
    }

    try {
      const history = await privateE2EEClient.listHistory();

      if (
        requestVersion !== roomRequestVersion ||
        !activeRoom ||
        activeRoom.id !== "private"
      ) return;

      const localUid = window.yamAuth?.auth?.currentUser?.uid;
      if (!localUid || !privatePeerUid || !Array.isArray(history)) {
        throw new Error("PRIVATE_HISTORY_IDENTITY_UNAVAILABLE");
      }

      const validMessages = history.filter(message => {
        if (
          !message ||
          typeof message.id !== "string" ||
          typeof message.text !== "string" ||
          typeof message.createdAt !== "string"
        ) return false;

        if (message.direction === "incoming") {
          return message.senderId === privatePeerUid &&
            message.senderRole === (currentRole === "owner" ? "manager" : "owner");
        }

        if (message.direction === "outgoing") {
          return message.senderId === localUid &&
            message.senderRole === currentRole;
        }

        return false;
      });

      privateE2EEMessages = validMessages.map(message => Object.freeze({
        id: message.id,
        senderId: message.senderId,
        senderRole: message.senderRole,
        text: message.text,
        createdAt: message.createdAt
      }));

      messagesBox.replaceChildren();

      if (!privateE2EEMessages.length) {
        showEmpty("በዚህ የግል ውይይት ውስጥ የተመዘገበ መልዕክት የለም።");
        return;
      }

      privateE2EEMessages.forEach(message => {
        messagesBox.appendChild(makeMessage(message));
      });

      messagesBox.scrollTop = messagesBox.scrollHeight;
      setStatus("የተመሰጠረ የግል ታሪክ ተመልሷል። መላክ ግን አሁንም ተቆልፏል።");
    } catch (error) {
      console.warn("[COMMUNICATION_PRIVATE_HISTORY_LOAD_FAILED]", error);
      if (requestVersion === roomRequestVersion) {
        showEmpty("🔒 የተመሰጠረ የግል ታሪክን መመለስ አልተቻለም።");
        setStatus("የግል ታሪክ መጫን አልተሳካም።", true);
      }
    }
  }

  function receivePrivateE2EEMessage(message) {
    if (
      !message ||
      typeof message.id !== "string" ||
      message.senderId !== privatePeerUid ||
      !["owner", "manager"].includes(message.senderRole) ||
      typeof message.text !== "string"
    ) return;

    if (privateE2EEMessages.some(item => item.id === message.id)) return;

    const safeMessage = Object.freeze({
      id: message.id,
      senderId: message.senderId,
      senderRole: message.senderRole,
      text: message.text,
      createdAt: message.createdAt
    });

    privateE2EEMessages.push(safeMessage);

    if (privateE2EEMessages.length > 2000) {
      privateE2EEMessages.shift();
    }

    appendPrivateMessageToView(safeMessage);
  }

  function appendRealtimeMessage(message) {
    if (!message || !activeRoom || message.roomId !== activeRoom.id ||
        typeof message.id !== "string") return;

    const exists = Array.from(messagesBox.querySelectorAll(".comm-message"))
      .some(element => element.dataset.messageId === message.id);
    if (exists) return;

    const empty = messagesBox.querySelector(".comm-empty");
    if (empty) empty.remove();

    const nearBottom =
      messagesBox.scrollHeight - messagesBox.scrollTop -
      messagesBox.clientHeight < 100;

    const article = makeMessage(message);
    article.dataset.messageId = message.id;
    article.dataset.realtime = "true";
    messagesBox.appendChild(article);

    if (nearBottom) messagesBox.scrollTop = messagesBox.scrollHeight;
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
    COMMUNICATION_ROOM_ALREADY_EXISTS: "ይህ የውይይት ክፍል አስቀድሞ አለ።"
  };

  function setStatus(message, isError) {
    statusBox.textContent = message;
    statusBox.classList.toggle("error", Boolean(isError));
  }

  function displayError(error) {
    const code = error && error.message;
    return errorMessages[code] || "ጥያቄውን ማከናወን አልተቻለም። እባክዎ እንደገና ይሞክሩ።";
  }

  function isPrivateE2EEReady(room) {
    return !room || room.id !== "private" ||
      e2eeStatusBox.getAttribute("data-e2ee-state") === "ready";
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

  function formatDate(value) {
    if (!value) return "ጊዜ አልተገለጸም";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "ጊዜ አልተገለጸም";

    try {
      return new Intl.DateTimeFormat("am-ET", {
        dateStyle: "medium",
        timeStyle: "short"
      }).format(date);
    } catch (_) {
      return date.toLocaleString();
    }
  }

  function roleLabel(role) {
    if (role === "owner") return "ባለቤት";
    if (role === "manager") return "ሥራ አስኪያጅ";
    return "ተጠቃሚ";
  }

  function makeMessage(message) {
    const article = document.createElement("article");
    article.className = "comm-message";
    if (typeof message.id === "string") article.dataset.messageId = message.id;

    const meta = document.createElement("div");
    meta.className = "comm-message-meta";

    const sender = document.createElement("span");
    sender.textContent = roleLabel(message.senderRole);

    const time = document.createElement("time");
    time.dateTime = message.createdAt || "";
    time.textContent = formatDate(message.createdAt);

    const text = document.createElement("div");
    text.className = "comm-message-text";
    text.textContent = typeof message.text === "string" ? message.text : "";

    meta.append(sender, time);
    article.append(meta);

    if (text.textContent) article.append(text);

    if (message.attachment && typeof message.attachment.originalName === "string") {
      const attachment = document.createElement("div");
      attachment.className = "comm-message-attachment";

      const link = document.createElement("a");
      link.href = API + "/media/" + encodeURIComponent(message.roomId) +
        "/" + encodeURIComponent(message.id);
      link.textContent = "📎 " + message.attachment.originalName;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.addEventListener("click", async event => {
        event.preventDefault();
        try {
          const response = await fetch(link.href, { credentials: "same-origin" });
          if (!response.ok) throw new Error("COMMUNICATION_MEDIA_READ_FAILED");
          const blob = await response.blob();
          const objectUrl = URL.createObjectURL(blob);
          const download = document.createElement("a");
          download.href = objectUrl;
          download.download = message.attachment.originalName;
          document.body.appendChild(download);
          download.click();
          download.remove();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
        } catch (error) {
          setStatus(displayError(error), true);
        }
      });

      attachment.append(link);
      article.append(attachment);
    }

    return article;
  }

  function showEmpty(message) {
    const empty = document.createElement("p");
    empty.className = "comm-empty";
    empty.textContent = message;
    messagesBox.replaceChildren(empty);
  }

  async function loadMessages(options) {
    if (!activeRoom || loadingMessages) return;
    if (!isPrivateE2EEReady(activeRoom)) {
      nextCursor = null;
      hasMore = false;
      updateOlderButton();
      showEmpty("🔒 የግል ውይይት በE2EE ምስጠራ እስኪረጋገጥ ድረስ ተቆልፏል።");
      setStatus("Private Chat ገና ለደህንነት አልተዘጋጀም።", true);
      return;
    }
    const older = Boolean(options && options.older);
    const requestVersion = roomRequestVersion;
    if (loadingMessages) return;
    loadingMessages = true;

    const previousHeight = messagesBox.scrollHeight;
    const previousTop = messagesBox.scrollTop;

    try {
      let path = "/rooms/" + encodeURIComponent(activeRoom.id) + "/messages?limit=" + PAGE_SIZE;
      if (older && nextCursor) {
        path += "&before=" + encodeURIComponent(nextCursor);
      }

      const data = await apiRequest(path);
      if (requestVersion !== roomRequestVersion) return;
      const items = Array.isArray(data.messages) ? data.messages.slice().reverse() : [];

      if (older) {
        const fragment = document.createDocumentFragment();
        items.forEach(message => fragment.appendChild(makeMessage(message)));
        const loadButton = $("commLoadOlder");
        if (loadButton) loadButton.remove();
        messagesBox.insertBefore(fragment, messagesBox.firstChild);
        messagesBox.scrollTop = messagesBox.scrollHeight - previousHeight + previousTop;
      } else {
        messagesBox.replaceChildren();
        items.forEach(message => messagesBox.appendChild(makeMessage(message)));
      }

      nextCursor = data.nextCursor || null;
      hasMore = Boolean(data.hasMore);
      updateOlderButton();

      if (!older) {
        if (!items.length) showEmpty("በዚህ ክፍል ውስጥ ገና መልዕክት የለም።");
        messagesBox.scrollTop = messagesBox.scrollHeight;
      }

      setStatus("ውይይቱ ተጭኗል።");
    } catch (error) {
      if (requestVersion === roomRequestVersion) {
        setStatus(displayError(error), true);
        if (!older) showEmpty("መልዕክቶችን መጫን አልተቻለም።");
      }
    } finally {
      if (requestVersion === roomRequestVersion) {
        loadingMessages = false;
        flushPendingRealtimeMessages();
      }
    }
  }

  function updateOlderButton() {
    const existing = $("commLoadOlder");
    if (existing) existing.remove();

    if (hasMore && nextCursor) {
      const button = document.createElement("button");
      button.id = "commLoadOlder";
      button.type = "button";
      button.className = "comm-btn comm-btn-light comm-load-older";
      button.textContent = "የቀድሞ መልዕክቶችን ጫን";
      button.addEventListener("click", () => loadMessages({ older: true }));
      messagesBox.insertBefore(button, messagesBox.firstChild);
    }
  }

  async function selectRoom(room) {
    roomRequestVersion++;
    loadingMessages = false;
    activeRoom = room;
    pendingRealtimeMessages = pendingRealtimeMessages.filter(
      message => message.roomId === room.id
    );
    syncSocketRoom(room.id);
    nextCursor = null;
    hasMore = false;
    $("commActiveRoomName").textContent = roomLabel(room);
    $("commActiveRoomType").textContent = room.type === "private" ? "የግል ውይይት" : "የጋራ ውይይት";
    const privateReady = isPrivateE2EEReady(room);
    messageInput.disabled = !privateReady;
    fileInput.disabled = room.id === "private" || !privateReady;
    sendButton.disabled = !privateReady;
    renderRooms();

    if (room.id === "private") {
      const selectedRoomVersion = roomRequestVersion;
      await loadPrivateE2EEHistory(selectedRoomVersion);

      if (selectedRoomVersion !== roomRequestVersion ||
          !activeRoom || activeRoom.id !== "private") return;

      messageInput.disabled = !privateReady;
      fileInput.disabled = true;
      sendButton.disabled = !privateReady;

      if (!privateReady) {
        setStatus("የተመሰጠረ ታሪክ ብቻ ይታያል፤ Private Chat ገና ተቆልፏል።", true);
      }
      return;
    }

    if (!privateReady) {
      showEmpty("🔒 የግል ውይይት በE2EE ምስጠራ እስኪረጋገጥ ድረስ ተቆልፏል።");
      setStatus("Private Chat ገና ለደህንነት አልተዘጋጀም።", true);
      return;
    }
    showEmpty("መልዕክቶች በመጫን ላይ…");
    await loadMessages();
  }


  function callHistoryDate(value) {
    if (!value) return "ጊዜ አልተመዘገበም";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "ያልታወቀ ጊዜ" : date.toLocaleString();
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
    if (!value) return "ጊዜ አልተመዘገበም";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "ያልታወቀ ጊዜ" : date.toLocaleString();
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
          if (!user || user.uid !== session.uid) {
            clearPrivateE2EESession();
            window.location.replace("login.html");
          }
        },
        error => {
          console.error("[COMMUNICATION_AUTH_STATE_FAILED]", error);
          clearPrivateE2EESession();
          window.location.replace("login.html");
        }
      );

      if (
        window.yamAuth.auth.currentUser?.uid !== session.uid ||
        privateAuthGeneration !== privateSessionGeneration
      ) {
        clearPrivateE2EESession();
        window.location.replace("login.html");
        return;
      }

      const e2eeClient = window.YamGiftCommunicationE2EE;

      if (!e2eeClient) {
        e2eeStatusBox.textContent =
          "E2EE Client አልተገኘም፤ መልዕክቶች ያልተመሰጠሩ ናቸው።";
        e2eeStatusBox.setAttribute("data-e2ee-state", "unavailable");
      } else {
        try {
          if (
            typeof session.peerUid !== "string" ||
            !session.peerUid ||
            session.peerUid === session.uid
          ) {
            throw new Error("COMMUNICATION_PRIVATE_PEER_UNAVAILABLE");
          }

          privatePeerUid = session.peerUid;
          privateE2EEClient = e2eeClient;

          const e2eeState = await e2eeClient.open({
            userId: session.uid,
            role: session.role,
            peerUid: session.peerUid,
            onMessage: receivePrivateE2EEMessage,
            onRelayState: updatePrivateE2EERelayStatus
          });

          if (
            privateAuthGeneration !== privateSessionGeneration ||
            window.yamAuth.auth.currentUser?.uid !== session.uid
          ) {
            await e2eeClient.close();
            return;
          }

          if (e2eeState.initialized) {
            updatePrivateE2EERelayStatus({
              state: privateRelayState || e2eeState.relayState || "stopped"
            });
          } else {
            throw new Error("E2EE client initialization was not confirmed");
          }
        } catch (e2eeError) {
          if (privateE2EEClient === e2eeClient) {
            privateE2EEClient = null;
            try {
              await e2eeClient.close();
            } catch (closeError) {
              console.warn("[COMMUNICATION_E2EE_CLOSE_FAILED]", closeError);
            }
          }
          privatePeerUid = null;

          if (privateAuthGeneration !== privateSessionGeneration) return;

          console.warn("[COMMUNICATION_E2EE_HOSTED_INIT_FAILED]", e2eeError);
          e2eeStatusBox.textContent =
            "E2EE Client መነሳት አልተሳካም፤ መልዕክቶች ያልተመሰጠሩ ናቸው።";
          e2eeStatusBox.setAttribute("data-e2ee-state", "failed");
        }
      }

      if (privateAuthGeneration !== privateSessionGeneration) return;

      currentRole = session.role;
      $("commRoleLabel").textContent = roleLabel(currentRole);
      if (currentRole === "owner") {
        await loadCallHistory();
        await loadMessageHistory();
        await loadMediaFileHistory();
      } else {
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

  callHistoryRefresh.addEventListener("click", loadCallHistory);
  callHistoryFilter.addEventListener("change", loadCallHistory);
  messageHistoryRefresh.addEventListener("click", loadMessageHistory);
  mediaFileHistoryRefresh.addEventListener("click", loadMediaFileHistory);

  composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeRoom || sendButton.disabled) return;
    if (!isPrivateE2EEReady(activeRoom)) {
      setStatus("Private Chat በE2EE ምስጠራ እስኪረጋገጥ ድረስ መላክ አይቻልም።", true);
      return;
    }

    const sendingRoomId = activeRoom.id;
    const sendingRoomVersion = roomRequestVersion;
    const text = messageInput.value.trim();
    const selectedFile = fileInput.files && fileInput.files[0];

    if (sendingRoomId === "private") {
      if (selectedFile) {
        setStatus("በPrivate Chat ፋይል መላክ ገና አልተፈቀደም።", true);
        return;
      }
      if (privatePendingOutgoing && privatePendingOutgoing.text !== text) {
        setStatus("ያልተጠናቀቀው መልዕክት እስኪሳካ ድረስ ጽሑፉን አትቀይር።", true);
        return;
      }
      if (!text && !privatePendingOutgoing) {
        setStatus("መልዕክት ያስገቡ።", true);
        return;
      }

      const pending = privatePendingOutgoing || {
        text,
        clientMessageId: window.crypto?.randomUUID?.(),
        stage: "relay-unknown"
      };
      if (!pending.clientMessageId) {
        setStatus("ደህንነቱ የተጠበቀ የመልዕክት ID መፍጠር አልተቻለም።", true);
        return;
      }
      privatePendingOutgoing = pending;

      sendButton.disabled = true;
      messageInput.disabled = true;
      fileInput.disabled = true;
      setStatus("የተመሰጠረ መልዕክት በመላክ ላይ…");

      try {
        const result = pending.stage === "save-pending"
          ? await privateE2EEClient.retrySaveOutgoing(pending.clientMessageId)
          : await privateE2EEClient.sendText(pending.text, {
              clientMessageId: pending.clientMessageId
            });

        if (!result || !result.message ||
            typeof result.message.id !== "string") {
          throw new Error("E2EE_INVALID_UI_SEND_RESULT");
        }

        if (!privateE2EEMessages.some(item => item.id === result.message.id)) {
          privateE2EEMessages.push(Object.freeze({
            id: result.message.id,
            senderId: result.message.senderId,
            senderRole: result.message.senderRole,
            text: result.message.text,
            createdAt: result.message.createdAt
          }));
          if (privateE2EEMessages.length > 2000) {
            privateE2EEMessages.shift();
          }
        }
        appendPrivateMessageToView(result.message);
        privatePendingOutgoing = null;

        if (messageInput.value.trim() === pending.text) {
          messageInput.value = "";
        }
        setStatus("መልዕክቱ ተመስጥሮ ተልኳል እና በአካባቢያዊ ታሪክ ተቀምጧል።");
      } catch (error) {
        if (pending.stage === "save-pending" ||
            (error && error.relayAccepted === true) ||
            (error && error.code === "E2EE_LOCAL_HISTORY_SAVE_FAILED")) {
          pending.stage = "save-pending";
        } else {
          pending.stage = "relay-unknown";
        }
        const statusText = pending.stage === "save-pending"
          ? "Relay መልዕክቱን ተቀብሏል፤ የተመሰጠረ ታሪክ ማስቀመጥ አልተሳካም። እንደገና ይሞክሩ።"
          : "የE2EE መላኪያ ውጤት አልተረጋገጠም። ተመሳሳይ ID በመጠቀም እንደገና ይሞክሩ።";
        setStatus(statusText, true);
      } finally {
        if (sendingRoomVersion === roomRequestVersion &&
            activeRoom && activeRoom.id === "private") {
          const stillReady = isPrivateE2EEReady(activeRoom);
          messageInput.disabled = !stillReady;
          fileInput.disabled = true;
          sendButton.disabled = !stillReady;
          if (stillReady) messageInput.focus();
        }
      }
      return;
    }
    if (!text && !selectedFile) {
      setStatus("መልዕክት ወይም ፋይል ይምረጡ።", true);
      return;
    }

    if (selectedFile && selectedFile.size > 20 * 1024 * 1024) {
      setStatus("ፋይሉ ከ20MB መብለጥ የለበትም።", true);
      return;
    }

    sendButton.disabled = true;
    messageInput.disabled = true;
    fileInput.disabled = true;
    setStatus("መልዕክቱ/ፋይሉ በመላክ ላይ…");

    try {
      let body;
      if (selectedFile) {
        body = new FormData();
        body.append("text", text);
        body.append("file", selectedFile);
      } else {
        body = JSON.stringify({ text });
      }

      await apiRequest("/rooms/" + encodeURIComponent(sendingRoomId) + "/messages", {
        method: "POST",
        body
      });

      if (sendingRoomVersion !== roomRequestVersion ||
          !activeRoom || activeRoom.id !== sendingRoomId) return;

      messageInput.value = "";
      fileInput.value = "";
      await loadMessages();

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

  refreshButton.addEventListener("click", () => loadMessages());

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) {
      setStatus("የተመረጠው ፋይል፦ " + file.name);
    }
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


  initialize();
})();
