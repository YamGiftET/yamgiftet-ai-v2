import {
  createHostedSignalProtocolClient,
  hostedSignalProtocolRelayMemberIdentity
} from "@open-e2ee/signal-protocol-sdk";

import {
  indexedDbStore
} from "@open-e2ee/signal-protocol-sdk/local/store/web";

import {
  createCommunicationE2EE
} from "./communication-e2ee-core.mjs";

import {
  createPrivateHistory
} from "./communication-private-history.mjs";

const RELAY_URL =
  "https://sandbox.relay.open-e2ee.dev/signal/v1/connection/pk_sandbox_50ytnGRie5sOliIoDf0H89LxFO2sXkJp2EVEst3LNM0";

const RELAY_PUBLISHABLE_KEY = RELAY_URL.split("/").at(-1);

function isCanonicalRelayAci(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(value)) {
    return false;
  }

  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "==";
    const binary = globalThis.atob(base64);
    if (binary.length !== 16) return false;

    const canonical = globalThis.btoa(binary)
      .replace(/\\+/g, "-")
      .replace(/\\//g, "_")
      .replace(/=+$/g, "");

    return canonical === value;
  } catch (_) {
    return false;
  }
}

async function resolvePeerAccountAddress({ client, peerUid, userId }) {
  const currentUser =
    globalThis.yamAuth?.auth?.currentUser ??
    globalThis.yamFirebaseAuth?.currentUser;

  if (!currentUser || currentUser.uid !== userId) {
    throw new Error("Firebase account changed before peer identity resolution");
  }

  const member = await hostedSignalProtocolRelayMemberIdentity(client)
    .findMember(peerUid);

  const afterResolution =
    globalThis.yamAuth?.auth?.currentUser ??
    globalThis.yamFirebaseAuth?.currentUser;

  if (!afterResolution || afterResolution.uid !== userId) {
    throw new Error("Firebase account changed during peer identity resolution");
  }

  if (
    !member ||
    member.kind !== "member" ||
    member.subject !== peerUid ||
    member.state !== "bound" ||
    !isCanonicalRelayAci(member.accountAddress)
  ) {
    throw new Error("Peer Firebase UID has no valid bound Relay ACI");
  }

  return member.accountAddress;
}

async function createHostedClient(options) {
  const expectedUid = options?.identity?.userId;

  if (typeof expectedUid !== "string" || !expectedUid.trim()) {
    throw new Error("E2EE Firebase UID is missing");
  }

  const firebaseUser =
    globalThis.yamAuth?.auth?.currentUser ??
    globalThis.yamFirebaseAuth?.currentUser;

  if (!firebaseUser || firebaseUser.uid !== expectedUid) {
    throw new Error("E2EE Firebase account does not match the active session");
  }

  return createHostedSignalProtocolClient({
    adapters: {
      storage: options.storage
    },
    hosted: {
      relayUrl: RELAY_URL,
      getIdentityAssertion: async (request) => {
        if (
          request.environment !== "sandbox" ||
          request.publishableKey !== RELAY_PUBLISHABLE_KEY
        ) {
          throw new Error("E2EE Relay environment or publishable key mismatch");
        }

        const currentUser =
          globalThis.yamAuth?.auth?.currentUser ??
          globalThis.yamFirebaseAuth?.currentUser;

        if (!currentUser || currentUser.uid !== expectedUid) {
          throw new Error("Firebase account changed during E2EE registration");
        }

        return currentUser.getIdToken();
      }
    }
  });
}

const e2ee = createCommunicationE2EE({
  createClient: createHostedClient,
  resolvePeerAccountAddress,
  createStore: indexedDbStore,
  createHistory: () => createPrivateHistory({
    cryptoProvider: globalThis.crypto,
    indexedDBProvider: globalThis.indexedDB
  }),
  environment: globalThis
});

if (typeof window !== "undefined") {
  Object.defineProperty(window, "YamGiftCommunicationE2EE", {
    value: e2ee,
    configurable: false,
    enumerable: false,
    writable: false
  });
}
