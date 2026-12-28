import { initializeApp, getApps } from 'firebase/app';
import { Auth, getAuth, initializeAuth, Persistence } from 'firebase/auth';
import * as FirebaseAuth from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { getDatabase } from 'firebase/database';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const firebaseConfig = {
  apiKey: "AIzaSyAFCIo9RsoVZI674gpySqvKo_OJJ1UWeWk",
  authDomain: "amira-22213.firebaseapp.com",
  databaseURL: "https://amira-22213-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "amira-22213",
  storageBucket: "amira-22213.firebasestorage.app",
  messagingSenderId: "927372700938",
  appId: "1:927372700938:web:14f7c237347082c9505ef3"
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];

function createFirebaseAuth(): Auth {
  if (Platform.OS === 'web') {
    return getAuth(app);
  }

  const getReactNativePersistence = (
    FirebaseAuth as typeof FirebaseAuth & {
      getReactNativePersistence?: (storage: typeof AsyncStorage) => Persistence;
    }
  ).getReactNativePersistence;

  if (!getReactNativePersistence) {
    return getAuth(app);
  }

  try {
    return initializeAuth(app, {
      persistence: getReactNativePersistence(AsyncStorage),
    });
  } catch {
    return getAuth(app);
  }
}

export const auth = createFirebaseAuth();
export const db = getFirestore(app);
export const storage = getStorage(app);
export const rtdb = getDatabase(app);
export default app;