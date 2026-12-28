import AsyncStorage from '@react-native-async-storage/async-storage';

const GUARDIAN_KEY = 'offline_guardians';
const LOCATION_KEY = 'last_known_location';

export const saveGuardiansOffline = async (guardians: any[]) => {
  try {
    await AsyncStorage.setItem(GUARDIAN_KEY, JSON.stringify(guardians));
  } catch (e) {
    console.log('Save offline guardians error:', e);
  }
};

export const getGuardiansOffline = async () => {
  try {
    const data = await AsyncStorage.getItem(GUARDIAN_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
};

export const saveLastLocation = async (location: { lat: number; lng: number }) => {
  try {
    await AsyncStorage.setItem(LOCATION_KEY, JSON.stringify(location));
  } catch (e) {
    console.log('Save last location error:', e);
  }
};

export const getLastLocation = async () => {
  try {
    const data = await AsyncStorage.getItem(LOCATION_KEY);
    return data ? JSON.parse(data) : null;
  } catch {
    return null;
  }
};
