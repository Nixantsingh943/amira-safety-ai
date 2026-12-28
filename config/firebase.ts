import { initializeApp, getApps } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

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

export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);
export default app;
import { getDatabase } from 'firebase/database';
export const rtdb = getDatabase(app);