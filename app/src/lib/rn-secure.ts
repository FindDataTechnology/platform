// expo-secure-store / expo-crypto bound to the identity interfaces. The pure
// logic (device-identity.ts) stays injectable for node tests; this file is the
// RN binding only.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import * as ExpoCrypto from "expo-crypto";
import type { KeyStore, RandomProvider } from "./device-identity";

// E2E seam: the public CI runners have no Apple signing identity, so the iOS
// simulator lane builds with CODE_SIGNING_ALLOWED=NO. An unsigned simulator
// bundle has neither application-identifier nor keychain-access-groups, and
// Security rejects Keychain writes with errSecMissingEntitlement (-34018)
// (run 51842160779) before pairing can load the device identity. Claiming
// those restricted entitlements via ad-hoc codesign is rejected by xpcproxy
// at spawn (OS_REASON_CODESIGNING, runs 51851885031 / 51863037914).
//
// Only the iOS CI build sets EXPO_PUBLIC_E2E_INSECURE_KEYSTORE=1, and babel
// inlines the literal below at bundle time. Production/device builds never set
// it and keep expo-secure-store (Keychain / Keystore).
const E2E_INSECURE_KEYSTORE = process.env.EXPO_PUBLIC_E2E_INSECURE_KEYSTORE === "1";
const E2E_KEY_PREFIX = "e2e.insecure.";

const secureStoreKeyStore: KeyStore = {
  async get(key) {
    return SecureStore.getItemAsync(key);
  },
  async set(key, value) {
    await SecureStore.setItemAsync(key, value);
  },
  async remove(key) {
    await SecureStore.deleteItemAsync(key);
  },
};

const e2eInsecureKeyStore: KeyStore = {
  async get(key) {
    return AsyncStorage.getItem(E2E_KEY_PREFIX + key);
  },
  async set(key, value) {
    await AsyncStorage.setItem(E2E_KEY_PREFIX + key, value);
  },
  async remove(key) {
    await AsyncStorage.removeItem(E2E_KEY_PREFIX + key);
  },
};

export const secureKeyStore: KeyStore = E2E_INSECURE_KEYSTORE ? e2eInsecureKeyStore : secureStoreKeyStore;

export const expoRandom: RandomProvider = (n) => ExpoCrypto.getRandomBytes(n);
