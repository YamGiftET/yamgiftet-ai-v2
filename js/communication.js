"use strict";

(function () {
  const API = "/api/communication";
  const PAGE_SIZE = 50;

  const $ = id => document.getElementById(id);
  const roomList = $("commRoomList");
  const messagesBox = $("commMessages");
  const statusBox = $("commStatus");
  const composer = $("commComposer");
  const messageInput = $("commMessageInput");
  const sendButton = $("commSend");
  const refreshButton = $("commRefresh");
  const createButton = $("commShowCreate");
  const createForm = $("commCreateForm");
  const createInput = $("commNewRoomName");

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

  async function apiRequest(path, options) {
    const response = await fetch(API + path, {
      ...(options || {}),
      headers: {
        "Content-Type": "application/json",
        ...((options && options.headers) || {})
      }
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
    article.append(meta, text);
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
    const older = Boolean(options && options.older);
    const requestVersion = roomRequestVersion;
    if (loadingMessages) return;
    loadingMessages = true;

    const previousHeight = messagesBox.scrollHeight;
    const previousTop = messagesBox.scrollTop;

    try {
      let path = "/" + encodeURIComponent(activeRoom.id) + "/messages?limit=" + PAGE_SIZE;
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
    messageInput.disabled = false;
    sendButton.disabled = false;
    renderRooms();
    showEmpty("መልዕክቶች በመጫን ላይ…");
    await loadMessages();
  }

  async function initialize() {
    try {
      const session = await apiRequest("/session");
      currentRole = session.role;
      $("commRoleLabel").textContent = roleLabel(currentRole);
      connectRealtime();

      const roomData = await apiRequest("/rooms");
      rooms = Array.isArray(roomData.rooms) ? roomData.rooms : [];
      renderRooms();

      if (!rooms.length) {
        showEmpty("የውይይት ክፍል አልተገኘም።");
        setStatus("የውይይት ክፍሎች የሉም።", true);
        return;
      }

      const privateRoom = rooms.find(room => room.id === "private");
      await selectRoom(privateRoom || rooms[0]);
      setStatus("ከስርዓቱ ጋር ተገናኝተዋል።");
    } catch (error) {
      setStatus(displayError(error), true);
      showEmpty("የግንኙነት ማዕከሉን መክፈት አልተቻለም።");
    }
  }

  composer.addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeRoom || sendButton.disabled) return;

    const sendingRoomId = activeRoom.id;
    const sendingRoomVersion = roomRequestVersion;
    const text = messageInput.value.trim();
    if (!text) {
      setStatus("መጀመሪያ መልዕክት ይጻፉ።", true);
      return;
    }

    sendButton.disabled = true;
    messageInput.disabled = true;
    setStatus("መልዕክቱ በመላክ ላይ…");

    try {
      await apiRequest("/" + encodeURIComponent(sendingRoomId) + "/messages", {
        method: "POST",
        body: JSON.stringify({ text })
      });

      if (sendingRoomVersion !== roomRequestVersion ||
          !activeRoom || activeRoom.id !== sendingRoomId) return;

      messageInput.value = "";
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
        sendButton.disabled = false;
        messageInput.focus();
      }
    }
  });

  refreshButton.addEventListener("click", () => loadMessages());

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

  initialize();
})();
