import { View, Text } from 'react-native';

export default function MapWeb() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0f0f1f', padding: 24 }}>
      <Text style={{ fontSize: 40 }}>🗺️</Text>
      <Text style={{ color: '#fff', fontSize: 18, marginTop: 12, textAlign: 'center' }}>
        The map is only available in the mobile app.
      </Text>
    </View>
  );
}
